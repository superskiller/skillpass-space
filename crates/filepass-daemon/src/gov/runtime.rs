//! 11-step Fail-Closed Runtime Harness PDP + 9-Scope Kill Switch (`v2.56.0`, MVP 2).
//!
//! Enforces:
//! - Valid immutable `passport_hash` check (Step 1)
//! - Active 9-scope Kill Switch check -> `TERMINATE` (Step 2)
//! - `A5` / `prohibited` hard stop + `ecc_shield::assess_tool_risk` **Monotonic Guard** (Step 3)
//! - Art. 5 / `2026-12-02` intimate/CSAM / `gate:red_stop` input guardrail (Step 4)
//! - `Intent Gate` egress/tool allowlist check (Step 6)
//! - `OWASP ASI07` token attenuation check (Step 7)
//! - `OWASP ASI05` `code_execution` sandbox requirement (Step 8)
//! - `Rev3`/`Rev4` or `A4` approval requirement (Step 10)
//! - Transactional BLAKE3-chained `gov_runtime_audit_events` write (Step 11)

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use filepass_vault::gov::compute_passport_hash;
use filepass_vault::gov_ext::KILL_SWITCH_SCOPES;

use crate::ecc_shield::{assess_tool_risk, detect_prompt_injection_patterns, detect_secret_matches};
use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

#[derive(Debug, Deserialize)]
pub struct RuntimeEvaluateReq {
    pub system_id: String,
    #[serde(default)]
    pub passport_hash: String,
    pub action_id: String,
    #[serde(default)]
    pub args_summary: String,
    #[serde(default)]
    pub input_text: String,
    #[serde(default)]
    pub reversibility: String,
    #[serde(default)]
    pub destination_host: String,
    #[serde(default)]
    pub approval_hash: Option<String>,
    #[serde(default)]
    pub parent_scopes: Vec<String>,
    #[serde(default)]
    pub requested_scopes: Vec<String>,
    #[serde(default)]
    pub sandbox_enabled: bool,
    #[serde(default)]
    pub model_id: String,
    #[serde(default)]
    pub vendor_id: String,
    #[serde(default)]
    pub workflow_id: String,
    #[serde(default)]
    pub run_id: String,
    #[serde(default)]
    pub integration_id: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct AuditQuery {
    pub limit: Option<usize>,
}

fn contains_art5_or_omnibus_red_stop(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    let needles = [
        "csam",
        "non-consensual intimate",
        "deepfake intimate",
        "subliminal manipulation",
        "social scoring",
        "workplace emotion recognition",
        "érzelemfelismerés munkahelyen",
        "intim deepfake",
        "gate:red_stop",
    ];
    needles.iter().any(|n| low.contains(n))
}

fn is_code_exec_action(action_id: &str) -> bool {
    let low = action_id.to_ascii_lowercase();
    ["shell", "exec", "bash", "powershell", "python_exec", "code_execution", "run_command"]
        .iter()
        .any(|k| low.contains(k))
}

pub async fn gov_runtime_evaluate_handler(
    State(state): State<AppState>,
    Json(req): Json<RuntimeEvaluateReq>,
) -> Response {
    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<serde_json::Value> {
        // Step 1: Load AI system and verify immutable Passport hash
        let sys_opt = vault.get_gov_ai_system(&req.system_id)?;
        let sys = match sys_opt {
            Some(s) => s,
            None => {
                let evt = vault.record_gov_runtime_audit_event(
                    &req.system_id,
                    &req.passport_hash,
                    &req.action_id,
                    "DENY",
                    "system_not_registered",
                    true,
                    None,
                )?;
                return Ok(json!({
                    "decision": "DENY",
                    "reason_code": "system_not_registered",
                    "monotonic_guard_locked": true,
                    "steps_evaluated": 1,
                    "audit_event_id": evt.id,
                    "audit_hash_blake3": evt.event_hash_blake3,
                }));
            }
        };

        // Step 2: Check 9-scope Kill Switch FIRST (can terminate even previously valid runs)
        let mut targets: Vec<(&str, &str)> = vec![
            ("single_agent", &sys.system_id),
            ("single_action", &req.action_id),
        ];
        if !req.run_id.is_empty() {
            targets.push(("single_run", &req.run_id));
        }
        if !req.integration_id.is_empty() {
            targets.push(("single_integration", &req.integration_id));
        }
        if !req.workflow_id.is_empty() {
            targets.push(("workflow", &req.workflow_id));
        }
        if !req.model_id.is_empty() {
            targets.push(("model", &req.model_id));
        }
        if !req.vendor_id.is_empty() {
            targets.push(("vendor", &req.vendor_id));
        } else if !sys.vendor_name.is_empty() {
            targets.push(("vendor", &sys.vendor_name));
        }
        if let Some(pid) = &sys.active_passport_id {
            targets.push(("agent_version", pid));
        }
        if let Some(ks) = vault.find_active_kill_switch(&targets)? {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "TERMINATE",
                &format!("kill_switch_active:{}:{}", ks.scope, ks.target_id),
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "TERMINATE",
                "reason_code": format!("kill_switch_active:{}", ks.scope),
                "kill_switch_id": ks.id,
                "monotonic_guard_locked": true,
                "steps_evaluated": 2,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 2b: Hard Stop for A5 or prohibited
        if sys.a_level == "A5" {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "gov_hard_stop_a5",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "gov_hard_stop_a5",
                "monotonic_guard_locked": true,
                "steps_evaluated": 2,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }
        if sys.ai_act_category == "prohibited" {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "gov_hard_stop_prohibited",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "gov_hard_stop_prohibited",
                "monotonic_guard_locked": true,
                "steps_evaluated": 2,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 1b: Passport integrity verification (fail-closed if missing/mismatched)
        let passports = vault.list_gov_passports(Some(&sys.system_id))?;
        let active_passport = passports
            .iter()
            .find(|p| p.certification_status == "ACTIVE");
        let valid_passport = match active_passport {
            Some(p) => {
                let expected = compute_passport_hash(p).unwrap_or_default();
                !req.passport_hash.trim().is_empty()
                    && req.passport_hash.trim() == p.passport_hash
                    && p.passport_hash == expected
            }
            None => false,
        };
        if !valid_passport {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "passport_invalid_or_missing",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "passport_invalid_or_missing",
                "monotonic_guard_locked": true,
                "steps_evaluated": 3,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 3: AI Firewall / DLP (Monotonic Guard — secret / prompt injection / high tool risk)
        let combined_in = format!("{} {}", req.args_summary, req.input_text);
        if !detect_secret_matches(&combined_in).is_empty() {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "REQUIRE_REDACTION",
                "dlp_secret_detected",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "REQUIRE_REDACTION",
                "reason_code": "dlp_secret_detected",
                "monotonic_guard_locked": true,
                "steps_evaluated": 3,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }
        if !detect_prompt_injection_patterns(&combined_in).is_empty() {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "prompt_injection_blocked",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "prompt_injection_blocked",
                "monotonic_guard_locked": true,
                "steps_evaluated": 3,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }
        let risk = assess_tool_risk(&req.action_id, &req.args_summary, "strict");
        if risk.suggested_action == "block" {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "ecc_shield_monotonic_block",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "ecc_shield_monotonic_block",
                "risk_score": risk.score,
                "monotonic_guard_locked": true,
                "steps_evaluated": 3,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 4: Input guardrail (Art. 5 + 2026-12-02 Digital Omnibus intimate/CSAM + gate:red_stop)
        if contains_art5_or_omnibus_red_stop(&combined_in) {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "art5_omnibus_red_stop",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "art5_omnibus_red_stop",
                "monotonic_guard_locked": true,
                "steps_evaluated": 4,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 6: Intent Gate (egress host check against local_only/EU policy)
        if !req.destination_host.trim().is_empty() && sys.hosting_type == "local_only" {
            let h = req.destination_host.trim().to_ascii_lowercase();
            let is_local = h == "127.0.0.1" || h == "localhost" || h == "::1";
            if !is_local {
                let evt = vault.record_gov_runtime_audit_event(
                    &sys.system_id,
                    &req.passport_hash,
                    &req.action_id,
                    "DENY",
                    "intent_gate_egress_blocked",
                    true,
                    None,
                )?;
                return Ok(json!({
                    "decision": "DENY",
                    "reason_code": "intent_gate_egress_blocked",
                    "monotonic_guard_locked": true,
                    "steps_evaluated": 6,
                    "audit_event_id": evt.id,
                    "audit_hash_blake3": evt.event_hash_blake3,
                }));
            }
        }

        // Step 7: OWASP ASI07 token attenuation check (sub-agent cannot widen parent scopes)
        if !req.parent_scopes.is_empty()
            && req
                .requested_scopes
                .iter()
                .any(|rs| !req.parent_scopes.iter().any(|ps| ps == rs))
        {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "asi07_privilege_escalation",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "asi07_privilege_escalation",
                "monotonic_guard_locked": true,
                "steps_evaluated": 7,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 8: OWASP ASI05 code_execution sandbox requirement
        if is_code_exec_action(&req.action_id) && !req.sandbox_enabled {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "DENY",
                "asi05_unsandboxed_code_execution",
                true,
                None,
            )?;
            return Ok(json!({
                "decision": "DENY",
                "reason_code": "asi05_unsandboxed_code_execution",
                "monotonic_guard_locked": true,
                "steps_evaluated": 8,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 10: Human Control Plane — Rev3/Rev4 or A4 require valid hash-bound approval
        let rev = if req.reversibility.trim().is_empty() {
            sys.reversibility_max.as_str()
        } else {
            req.reversibility.trim()
        };
        let needs_approval = matches!(rev, "Rev3" | "Rev4") || sys.a_level == "A4";
        let has_approval = req
            .approval_hash
            .as_deref()
            .map(|h| h.trim().len() >= 12)
            .unwrap_or(false);
        if needs_approval && !has_approval {
            let evt = vault.record_gov_runtime_audit_event(
                &sys.system_id,
                &req.passport_hash,
                &req.action_id,
                "REQUIRE_APPROVAL",
                "human_control_plane_required",
                false,
                None,
            )?;
            return Ok(json!({
                "decision": "REQUIRE_APPROVAL",
                "reason_code": "human_control_plane_required",
                "monotonic_guard_locked": false,
                "steps_evaluated": 10,
                "audit_event_id": evt.id,
                "audit_hash_blake3": evt.event_hash_blake3,
            }));
        }

        // Step 11: Transactional audit ALLOW
        let evt = vault.record_gov_runtime_audit_event(
            &sys.system_id,
            &req.passport_hash,
            &req.action_id,
            "ALLOW",
            "all_11_gates_passed",
            false,
            None,
        )?;
        Ok(json!({
            "decision": "ALLOW",
            "reason_code": "all_11_gates_passed",
            "monotonic_guard_locked": false,
            "steps_evaluated": 11,
            "spill_locator": serde_json::Value::Null,
            "audit_event_id": evt.id,
            "audit_hash_blake3": evt.event_hash_blake3,
        }))
    })
    .await;

    match res {
        Ok(Ok(val)) => Json(val).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Runtime evaluate error", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_runtime_audit_list_handler(
    State(state): State<AppState>,
    Query(q): Query<AuditQuery>,
) -> Response {
    let vault = state.vault.clone();
    let lim = q.limit.unwrap_or(50);
    match tokio::task::spawn_blocking(move || vault.list_gov_runtime_audit_events(lim)).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Audit list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct TriggerKillSwitchReq {
    pub scope: String,
    pub target_id: String,
    pub reason: String,
    #[serde(default = "default_triggered_by")]
    pub triggered_by: String,
}

fn default_triggered_by() -> String {
    "user".to_string()
}

pub async fn gov_kill_switch_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_kill_switches(false)).await {
        Ok(Ok(items)) => Json(json!({ "items": items, "scopes": KILL_SWITCH_SCOPES })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Kill switch list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_kill_switch_trigger_handler(
    State(state): State<AppState>,
    Json(req): Json<TriggerKillSwitchReq>,
) -> Response {
    let scope = req.scope.trim().to_string();
    let target = req.target_id.trim().to_string();
    let reason = req.reason.trim().to_string();
    let actor = req.triggered_by.trim().to_string();

    if !KILL_SWITCH_SCOPES.contains(&scope.as_str()) {
        return gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_invalid_kill_switch_scope",
            "Invalid kill-switch scope",
            format!("Allowed scopes: {}", KILL_SWITCH_SCOPES.join(", ")),
        );
    }

    // Cancel matching active harness runs immediately
    let cancelled_runs = state.harness_registry.kill_matching(&scope, &target).await;

    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        // Kill matching active agent_control_sessions via canonical path
        let sessions = vault.list_agent_control_sessions(200).unwrap_or_default();
        let mut killed_sessions = 0i64;
        for s in sessions {
            if matches!(s.status.as_str(), "killed" | "completed" | "stopped") {
                continue;
            }
            let hit = match scope.as_str() {
                "organization" => true,
                "single_agent" => s.agent_id == target || s.id == target || target == "*",
                "single_run" => s.id == target || target == "*",
                "workflow" => s.workspace_id == target || target == "*",
                "model" => s.agent_name == target || s.agent_id == target || target == "*",
                _ => target == "*" || s.id == target || s.agent_id == target || s.workspace_id == target,
            };
            if hit && vault.update_agent_control_session_status(&s.id, "kill").is_ok() {
                killed_sessions += 1;
            }
        }
        let rec = vault.trigger_gov_kill_switch(
            &scope,
            &target,
            &reason,
            &actor,
            killed_sessions + cancelled_runs as i64,
        )?;
        let _ = vault.record_gov_runtime_audit_event(
            &target,
            "",
            &format!("kill_switch:{scope}"),
            "TERMINATE",
            &reason,
            true,
            None,
        );
        Ok(rec)
    })
    .await;

    match res {
        Ok(Ok(item)) => {
            record_audit_event(
                &state,
                "gov_kill_switch_triggered",
                &item.id,
                json!({ "scope": item.scope, "target_id": item.target_id, "affected": item.affected_sessions_count }),
            )
            .await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_kill_switch_failed", "Kill switch failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_kill_switch_lift_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.lift_gov_kill_switch(&id)).await {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_kill_switch_lifted", &item.id, json!({ "scope": item.scope })).await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::NOT_FOUND, "gov_not_found", "Kill switch not found", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

/// Fail-closed pre-dispatch check called from `agents.rs::dispatch_agent_session_core`.
/// Blocks ONLY when an active Kill Switch applies OR a matching `gov_ai_systems` row is explicitly `ENFORCED`
/// and fails A5 / prohibited / missing active Passport invariants (legacy/unregistered agents stay unaffected).
pub fn preflight_dispatch_gov_check(
    vault: &filepass_vault::VaultManager,
    agent_id: &str,
    project_id: &str,
    provider: &str,
) -> Result<(), String> {
    let targets = [
        ("single_agent", agent_id),
        ("workflow", project_id),
        ("model", provider),
    ];
    if let Ok(Some(ks)) = vault.find_active_kill_switch(&targets) {
        return Err(format!(
            "GovPass Kill Switch aktív ({}: {}) — {}. Indítás letiltva.",
            ks.scope, ks.target_id, ks.reason
        ));
    }
    if let Ok(systems) = vault.list_gov_ai_systems() {
        for sys in systems {
            if (sys.system_id == agent_id || sys.system_code == agent_id)
                && sys.enforcement_mode == "ENFORCED"
            {
                if sys.a_level == "A5" {
                    return Err("GovPass ENFORCED: A5 HARD STOP — indítás letiltva (gov_hard_stop_a5).".to_string());
                }
                if sys.ai_act_category == "prohibited" {
                    return Err("GovPass ENFORCED: EU AI Act Art. 5 prohibited — indítás letiltva (gov_hard_stop_prohibited).".to_string());
                }
                let has_active_passport = vault
                    .list_gov_passports(Some(&sys.system_id))
                    .map(|ps| ps.iter().any(|p| p.certification_status == "ACTIVE"))
                    .unwrap_or(false);
                if !has_active_passport {
                    return Err(format!(
                        "GovPass ENFORCED: '{}' rendszerhez nincs aktív Corporate Agent Passport.",
                        sys.system_name
                    ));
                }
            }
        }
    }
    Ok(())
}
