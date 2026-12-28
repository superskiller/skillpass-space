//! `QueuePass` VRAM-Aware Local Compute Scheduler (`S1`, `SPEC-SKILLPASS-MODULAR-V1` `v1.1-approved`).
//!
//! Enforces:
//! - Explicit `num_ctx > 0` admission control (`Safety_Margin >= 2048 MB`)
//! - 4-tier priority queue: `P0_RESUMED_ESCALATION > P1_INTERACTIVE_TALKPASS > P2_ACTIVE_AGENT_TASK > P3_RACE_PIPELINE_BATCH`
//! - `Model Switch Cooldown` + starvation aging (`MAX_MODEL_SWITCH_AGING_SKIPS = 3`)
//! - 0-GPU Pause release on `awaiting_human`
//! - **`L-MOD-6`:** `P3/P4`, `local_only`, `sector:*`, `D3/NDA` strictly restricted to `own_machines` (`trust_tier <= 1`)!

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::swarm_s1::{estimate_vram_footprint_mb, is_sensitive_routing_label};
use serde::Deserialize;
use serde_json::json;

use crate::{AppState, api_err, record_audit_event};

pub const THERMAL_THROTTLE_CELSIUS: f32 = 85.0;

#[derive(Debug, Deserialize)]
pub struct EnqueueLocalSlotReq {
    pub job_id: String,
    #[serde(default)]
    pub thread_id: String,
    #[serde(default = "default_local")]
    pub node_id: String,
    #[serde(default = "default_tier")]
    pub priority_tier: i64,
    pub model_id: String,
    pub num_ctx: i64,
    #[serde(default = "default_weights_mb")]
    pub model_weights_mb: i64,
    #[serde(default = "default_batch")]
    pub batch_size: i64,
    #[serde(default = "default_sens")]
    pub sensitivity_class: String,
    #[serde(default)]
    pub target_trust_tier: i64,
}

fn default_local() -> String { "local".to_string() }
fn default_tier() -> i64 { 2 }
fn default_weights_mb() -> i64 { 4096 }
fn default_batch() -> i64 { 1 }
fn default_sens() -> String { "D1/P0".to_string() }

pub async fn local_scheduler_state_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    let slots = match tokio::task::spawn_blocking(move || vault.list_local_compute_slots()).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    };
    let mut sys = sysinfo::System::new_all();
    sys.refresh_memory();
    let ram_total_mb = (sys.total_memory() / (1024 * 1024)) as i64;
    let ram_avail_mb = (sys.available_memory() / (1024 * 1024)) as i64;
    let active_slot = slots
        .iter()
        .find(|s| s.state == "running" || s.state == "admitted");
    Json(json!({
        "ram_total_mb": ram_total_mb,
        "ram_available_mb": ram_avail_mb,
        "safety_margin_mb": filepass_vault::swarm_s1::MIN_VRAM_SAFETY_MARGIN_MB,
        "thermal_throttle_celsius": THERMAL_THROTTLE_CELSIUS,
        "thermal_throttled": false,
        "active_model_id": active_slot.map(|s| s.model_id.clone()).unwrap_or_default(),
        "lmod6_policy": "P3/P4, D3/NDA, local_only & sector:* strictly restricted to own_machines (trust_tier <= 1).",
        "priority_tiers": [
            { "tier": 0, "code": "P0_RESUMED_ESCALATION" },
            { "tier": 1, "code": "P1_INTERACTIVE_TALKPASS" },
            { "tier": 2, "code": "P2_ACTIVE_AGENT_TASK" },
            { "tier": 3, "code": "P3_RACE_PIPELINE_BATCH" }
        ],
        "slots": slots,
    }))
    .into_response()
}

pub async fn local_scheduler_enqueue_handler(
    State(state): State<AppState>,
    Json(req): Json<EnqueueLocalSlotReq>,
) -> Response {
    if req.num_ctx <= 0 {
        return api_err(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Explicit num_ctx > 0 is required for QueuePass VRAM admission control.",
        );
    }
    if is_sensitive_routing_label(&req.sensitivity_class) && req.target_trust_tier > 1 {
        return api_err(
            StatusCode::UNPROCESSABLE_ENTITY,
            "L-MOD-6: P3/P4, D3/NDA, local_only & sector:* tasks may ONLY run on own_machines (trust_tier <= 1).",
        );
    }
    let est_mb = estimate_vram_footprint_mb(req.model_weights_mb, req.num_ctx, req.batch_size);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.enqueue_local_compute_slot(
            &req.job_id,
            &req.thread_id,
            &req.node_id,
            req.priority_tier,
            &req.model_id,
            req.num_ctx,
            est_mb,
            &req.sensitivity_class,
        )
    })
    .await
    {
        Ok(Ok(slot)) => {
            record_audit_event(
                &state,
                "queue_local_slot_enqueued",
                &slot.id,
                json!({ "priority_tier": slot.priority_tier, "num_ctx": slot.num_ctx, "est_vram_mb": slot.est_vram_mb }),
            )
            .await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "slot": slot }))).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn local_scheduler_boost_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.boost_local_slot_priority(&id)).await {
        Ok(Ok(slot)) => {
            record_audit_event(&state, "queue_local_slot_boosted", &slot.id, json!({ "priority_tier": 0 })).await;
            Json(json!({ "ok": true, "slot": slot })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct RerouteSlotReq {
    pub target_node_id: String,
    #[serde(default)]
    pub target_trust_tier: i64,
}

pub async fn local_scheduler_reroute_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<RerouteSlotReq>,
) -> Response {
    let target = req.target_node_id.trim().to_string();
    let tier = req.target_trust_tier;
    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let existing = vault
            .get_local_compute_slot(&id)?
            .ok_or_else(|| anyhow::anyhow!("not_found: slot not found"))?;
        if is_sensitive_routing_label(&existing.sensitivity_class) && tier > 1 {
            anyhow::bail!(
                "L-MOD-6: érzékeny ({}) feladat nem irányítható át külső (trust_tier={}) Q-Node-ra!",
                existing.sensitivity_class,
                tier
            );
        }
        vault.reroute_local_slot(&id, &target)
    })
    .await;
    match res {
        Ok(Ok(slot)) => {
            record_audit_event(&state, "queue_local_slot_rerouted", &slot.id, json!({ "node_id": slot.node_id })).await;
            Json(json!({ "ok": true, "slot": slot })).into_response()
        }
        Ok(Err(e)) => {
            let msg = format!("{e:#}");
            let st = if msg.contains("not_found") { StatusCode::NOT_FOUND } else { StatusCode::UNPROCESSABLE_ENTITY };
            api_err(st, msg)
        }
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn local_scheduler_release_pause_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.release_local_slot_pause(&id)).await {
        Ok(Ok(())) => Json(json!({ "ok": true, "state": "released_pause" })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}
