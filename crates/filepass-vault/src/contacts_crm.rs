use std::collections::{BTreeSet, HashMap, HashSet};

use anyhow::{Result, bail};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    CompanyDto, PersonDirectoryDto, UpsertCompanyReq, UpsertPersonDirectoryReq, VaultManager,
    now_unix_ms,
};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct CompanySignatoryDto {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub signing_mode: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct CompanyUboDto {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub ownership_pct: f64,
    #[serde(default)]
    pub tax_or_id: String,
    #[serde(default)]
    pub role_note: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct CompanyBankAccountDto {
    #[serde(default)]
    pub bank_name: String,
    #[serde(default)]
    pub iban: String,
    #[serde(default)]
    pub swift_bic: String,
    #[serde(default)]
    pub currency: String,
    #[serde(default)]
    pub is_primary: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct MergedContactSummaryDto {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub company: String,
    #[serde(default)]
    pub role_tag: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub merged_into_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactCustomFieldDefDto {
    pub id: String,
    pub entity_scope: String, // "person" | "company" | "both"
    pub key: String,
    pub label: String,
    pub field_type: String, // "text" | "number" | "date" | "select" | "checkbox" | "url" | "email" | "secret"
    pub options: Vec<String>,
    pub required: bool,
    pub sort_order: i64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertContactCustomFieldDefReq {
    pub id: Option<String>,
    #[serde(default = "default_field_scope")]
    pub entity_scope: String,
    #[serde(default)]
    pub key: String,
    pub label: String,
    #[serde(default = "default_field_type")]
    pub field_type: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub sort_order: i64,
}

fn default_field_scope() -> String {
    "both".to_string()
}

fn default_field_type() -> String {
    "text".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactGroupCatalogDto {
    pub id: String,
    pub name: String,
    pub color: String,
    pub icon: String,
    pub description: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertContactGroupCatalogReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_group_color")]
    pub color: String,
    #[serde(default = "default_group_icon")]
    pub icon: String,
    #[serde(default)]
    pub description: String,
}

fn default_group_color() -> String {
    "#2563eb".to_string()
}

fn default_group_icon() -> String {
    "users".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactInteractionDto {
    pub id: String,
    pub entity_kind: String, // "person" | "company"
    pub entity_id: String,
    pub kind: String,      // "call" | "meeting" | "email" | "note" | "task" | "contract"
    pub direction: String, // "inbound" | "outbound" | "internal"
    pub subject: String,
    pub body: String,
    pub occurred_at_ms: u64,
    pub next_followup_ms: u64,
    pub created_by: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateContactInteractionReq {
    #[serde(default = "default_person_entity_kind")]
    pub entity_kind: String,
    pub entity_id: String,
    #[serde(default = "default_interaction_kind")]
    pub kind: String,
    #[serde(default = "default_interaction_dir")]
    pub direction: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub occurred_at_ms: u64,
    #[serde(default)]
    pub next_followup_ms: u64,
    #[serde(default)]
    pub created_by: String,
}

fn default_person_entity_kind() -> String {
    "person".to_string()
}

fn default_interaction_kind() -> String {
    "note".to_string()
}

fn default_interaction_dir() -> String {
    "outbound".to_string()
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MergeContactsReq {
    #[serde(default = "default_person_entity_kind")]
    pub entity_kind: String,
    pub target_id: String,
    pub source_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UnmergeContactReq {
    #[serde(default = "default_person_entity_kind")]
    pub entity_kind: String,
    pub child_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DuplicateContactClusterDto {
    pub entity_kind: String,
    pub match_reason: String,
    pub match_value: String,
    pub items: Vec<MergedContactSummaryDto>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BulkUpdateContactsReq {
    #[serde(default = "default_person_entity_kind")]
    pub entity_kind: String,
    pub ids: Vec<String>,
    #[serde(default)]
    pub add_tags: Vec<String>,
    #[serde(default)]
    pub remove_tags: Vec<String>,
    #[serde(default)]
    pub add_groups: Vec<String>,
    #[serde(default)]
    pub remove_groups: Vec<String>,
    #[serde(default)]
    pub company_id: Option<String>,
    #[serde(default)]
    pub crm_stage: Option<String>,
    #[serde(default)]
    pub owner_contact_id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ImportContactsBatchReq {
    #[serde(default)]
    pub people: Vec<UpsertPersonDirectoryReq>,
    #[serde(default)]
    pub companies: Vec<UpsertCompanyReq>,
    #[serde(default = "default_true_flag")]
    pub deduplicate: bool,
}

fn default_true_flag() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ImportContactsBatchRes {
    pub people_created: usize,
    pub people_updated: usize,
    pub companies_created: usize,
    pub companies_updated: usize,
    pub skipped: usize,
}

pub(crate) fn json_parse_or<T: serde::de::DeserializeOwned + Default>(raw: &str) -> T {
    if raw.trim().is_empty() {
        T::default()
    } else {
        serde_json::from_str(raw).unwrap_or_default()
    }
}

fn sanitize_custom_key(raw: &str, fallback_label: &str) -> String {
    let seed = if raw.trim().is_empty() { fallback_label } else { raw };
    let mut out = String::new();
    let mut prev_underscore = false;
    for ch in seed.trim().chars() {
        let lc = ch.to_ascii_lowercase();
        if lc.is_ascii_alphanumeric() {
            out.push(lc);
            prev_underscore = false;
        } else if !prev_underscore && !out.is_empty() {
            out.push('_');
            prev_underscore = true;
        }
    }
    let clean = out.trim_matches('_').to_string();
    if clean.is_empty() {
        format!("field_{}", Uuid::new_v4().simple().to_string()[..6].to_string())
    } else {
        clean
    }
}

fn push_unique_str(list: &mut Vec<String>, val: &str) {
    let t = val.trim();
    if t.is_empty() {
        return;
    }
    if !list.iter().any(|x| x.eq_ignore_ascii_case(t)) {
        list.push(t.to_string());
    }
}

fn normalize_phone_digits(raw: &str) -> String {
    raw.chars().filter(|c| c.is_ascii_digit()).collect()
}

fn normalize_name_key(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

impl VaultManager {
    pub fn list_custom_field_defs(&self) -> Result<Vec<ContactCustomFieldDefDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, entity_scope, key, label, field_type, options_json, required, sort_order, created_at_ms, updated_at_ms
             FROM contact_custom_field_defs
             ORDER BY sort_order ASC, label ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ContactCustomFieldDefDto {
                id: r.get(0)?,
                entity_scope: r.get(1)?,
                key: r.get(2)?,
                label: r.get(3)?,
                field_type: r.get(4)?,
                options: json_parse_or(&r.get::<_, String>(5)?),
                required: r.get::<_, i64>(6).unwrap_or(0) != 0,
                sort_order: r.get(7)?,
                created_at_ms: r.get::<_, i64>(8)? as u64,
                updated_at_ms: r.get::<_, i64>(9)? as u64,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_custom_field_def(
        &self,
        req: UpsertContactCustomFieldDefReq,
    ) -> Result<ContactCustomFieldDefDto> {
        let label = req.label.trim().to_string();
        if label.is_empty() {
            bail!("Custom field label cannot be empty");
        }
        let scope = match req.entity_scope.trim().to_ascii_lowercase().as_str() {
            "person" => "person",
            "company" => "company",
            _ => "both",
        };
        let ftype = match req.field_type.trim().to_ascii_lowercase().as_str() {
            "number" | "date" | "select" | "checkbox" | "url" | "email" | "secret" => {
                req.field_type.trim().to_ascii_lowercase()
            }
            _ => "text".to_string(),
        };
        let key = sanitize_custom_key(&req.key, &label);
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("cf_{}", Uuid::new_v4().simple()));
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let created_ms: u64 = conn
            .query_row(
                "SELECT created_at_ms FROM contact_custom_field_defs WHERE id=?1",
                params![&id],
                |r| r.get::<_, i64>(0).map(|v| v as u64),
            )
            .optional()?
            .unwrap_or(now);
        conn.execute(
            "INSERT OR REPLACE INTO contact_custom_field_defs
             (id, entity_scope, key, label, field_type, options_json, required, sort_order, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                &id,
                scope,
                &key,
                &label,
                &ftype,
                serde_json::to_string(&req.options)?,
                if req.required { 1_i64 } else { 0_i64 },
                req.sort_order,
                created_ms as i64,
                now as i64,
            ],
        )?;
        Ok(ContactCustomFieldDefDto {
            id,
            entity_scope: scope.to_string(),
            key,
            label,
            field_type: ftype,
            options: req.options,
            required: req.required,
            sort_order: req.sort_order,
            created_at_ms: created_ms,
            updated_at_ms: now,
        })
    }

    pub fn delete_custom_field_def(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute(
            "DELETE FROM contact_custom_field_defs WHERE id=?1",
            params![id],
        )? > 0)
    }

    pub fn list_contact_groups(&self) -> Result<Vec<ContactGroupCatalogDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, color, icon, description, created_at_ms, updated_at_ms
             FROM contact_groups_catalog
             ORDER BY name COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ContactGroupCatalogDto {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                icon: r.get(3)?,
                description: r.get(4)?,
                created_at_ms: r.get::<_, i64>(5)? as u64,
                updated_at_ms: r.get::<_, i64>(6)? as u64,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_contact_group(
        &self,
        req: UpsertContactGroupCatalogReq,
    ) -> Result<ContactGroupCatalogDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Group name cannot be empty");
        }
        let color = if req.color.trim().is_empty() {
            default_group_color()
        } else {
            req.color.trim().to_string()
        };
        let icon = if req.icon.trim().is_empty() {
            default_group_icon()
        } else {
            req.icon.trim().to_string()
        };
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM contact_groups_catalog WHERE lower(name)=lower(?1)",
                params![&name],
                |r| r.get(0),
            )
            .optional()?;
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .or(existing_id)
            .unwrap_or_else(|| format!("cgrp_{}", Uuid::new_v4().simple()));
        let created_ms: u64 = conn
            .query_row(
                "SELECT created_at_ms FROM contact_groups_catalog WHERE id=?1",
                params![&id],
                |r| r.get::<_, i64>(0).map(|v| v as u64),
            )
            .optional()?
            .unwrap_or(now);
        conn.execute(
            "INSERT OR REPLACE INTO contact_groups_catalog
             (id, name, color, icon, description, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                &id,
                &name,
                &color,
                &icon,
                req.description.trim(),
                created_ms as i64,
                now as i64,
            ],
        )?;
        Ok(ContactGroupCatalogDto {
            id,
            name,
            color,
            icon,
            description: req.description.trim().to_string(),
            created_at_ms: created_ms,
            updated_at_ms: now,
        })
    }

    pub fn delete_contact_group(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM contact_groups_catalog WHERE id=?1", params![id])? > 0)
    }

    pub fn list_contact_interactions(
        &self,
        entity_kind: &str,
        entity_id: &str,
    ) -> Result<Vec<ContactInteractionDto>> {
        let norm_kind = if entity_kind.eq_ignore_ascii_case("company") {
            "company"
        } else {
            "person"
        };
        let target = entity_id.trim();
        if target.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut ids: Vec<String> = vec![target.to_string()];
        let child_sql = if norm_kind == "company" {
            "SELECT id FROM companies WHERE merged_into_id=?1"
        } else {
            "SELECT id FROM contacts WHERE merged_into_id=?1"
        };
        if let Ok(mut stmt) = conn.prepare(child_sql)
            && let Ok(rows) = stmt.query_map(params![target], |r| r.get::<_, String>(0))
        {
            for cid in rows.flatten() {
                ids.push(cid);
            }
        }
        let id_set: HashSet<String> = ids.into_iter().collect();
        let mut stmt = conn.prepare(
            "SELECT id, entity_kind, entity_id, kind, direction, subject, body, occurred_at_ms, next_followup_ms, created_by, created_at_ms
             FROM contact_interactions
             WHERE entity_kind=?1
             ORDER BY occurred_at_ms DESC, created_at_ms DESC
             LIMIT 300",
        )?;
        let rows = stmt.query_map(params![norm_kind], |r| {
            Ok(ContactInteractionDto {
                id: r.get(0)?,
                entity_kind: r.get(1)?,
                entity_id: r.get(2)?,
                kind: r.get(3)?,
                direction: r.get(4)?,
                subject: r.get(5)?,
                body: r.get(6)?,
                occurred_at_ms: r.get::<_, i64>(7)? as u64,
                next_followup_ms: r.get::<_, i64>(8)? as u64,
                created_by: r.get(9)?,
                created_at_ms: r.get::<_, i64>(10)? as u64,
            })
        })?;
        Ok(rows
            .filter_map(Result::ok)
            .filter(|i| id_set.contains(&i.entity_id))
            .collect())
    }

    pub fn add_contact_interaction(
        &self,
        req: CreateContactInteractionReq,
    ) -> Result<ContactInteractionDto> {
        let entity_id = req.entity_id.trim().to_string();
        if entity_id.is_empty() {
            bail!("Entity ID is required");
        }
        let entity_kind = if req.entity_kind.eq_ignore_ascii_case("company") {
            "company".to_string()
        } else {
            "person".to_string()
        };
        let now = now_unix_ms();
        let occurred = if req.occurred_at_ms > 0 {
            req.occurred_at_ms
        } else {
            now
        };
        let id = format!("cint_{}", Uuid::new_v4().simple());
        let kind = if req.kind.trim().is_empty() {
            "note".to_string()
        } else {
            req.kind.trim().to_ascii_lowercase()
        };
        let direction = if req.direction.trim().is_empty() {
            "outbound".to_string()
        } else {
            req.direction.trim().to_ascii_lowercase()
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO contact_interactions
             (id, entity_kind, entity_id, kind, direction, subject, body, occurred_at_ms, next_followup_ms, created_by, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                &id,
                &entity_kind,
                &entity_id,
                &kind,
                &direction,
                req.subject.trim(),
                req.body.trim(),
                occurred as i64,
                req.next_followup_ms as i64,
                req.created_by.trim(),
                now as i64,
            ],
        )?;
        if req.next_followup_ms > 0 {
            if entity_kind == "company" {
                let _ = conn.execute(
                    "UPDATE companies SET next_followup_ms=?1, updated_at_ms=?2 WHERE id=?3",
                    params![req.next_followup_ms as i64, now as i64, &entity_id],
                );
            } else {
                let _ = conn.execute(
                    "UPDATE contacts SET next_followup_ms=?1 WHERE id=?2",
                    params![req.next_followup_ms as i64, &entity_id],
                );
            }
        }
        Ok(ContactInteractionDto {
            id,
            entity_kind,
            entity_id,
            kind,
            direction,
            subject: req.subject.trim().to_string(),
            body: req.body.trim().to_string(),
            occurred_at_ms: occurred,
            next_followup_ms: req.next_followup_ms,
            created_by: req.created_by.trim().to_string(),
            created_at_ms: now,
        })
    }

    pub fn delete_contact_interaction(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM contact_interactions WHERE id=?1", params![id])? > 0)
    }

    fn materialize_person_if_synthetic(&self, person: &PersonDirectoryDto) -> Result<PersonDirectoryDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM contacts WHERE id=?1",
                params![&person.id],
                |r| r.get(0),
            )
            .optional()?;
        drop(conn);
        if exists.is_some() {
            return Ok(person.clone());
        }
        let saved = self.upsert_person_directory(UpsertPersonDirectoryReq {
            id: Some(person.id.clone()),
            name: person.name.clone(),
            email: person.email.clone(),
            phone: person.phone.clone(),
            company: person.company.clone(),
            role_tag: person.role_tag.clone(),
            skillpass_id: person.skillpass_id.clone(),
            notes: person.notes.clone(),
            title: person.title.clone(),
            company_id: person.company_id.clone(),
            organization_ids: person.organization_ids.clone(),
            tags: person.tags.clone(),
            groups: person.groups.clone(),
            department: person.department.clone(),
            manager_contact_id: person.manager_contact_id.clone(),
            org_position: person.org_position.clone(),
            salutation: person.salutation.clone(),
            first_name: person.first_name.clone(),
            last_name: person.last_name.clone(),
            extra_emails: person.extra_emails.clone(),
            extra_phones: person.extra_phones.clone(),
            whatsapp: person.whatsapp.clone(),
            telegram: person.telegram.clone(),
            signal_handle: person.signal_handle.clone(),
            preferred_language: person.preferred_language.clone(),
            timezone: person.timezone.clone(),
            birthday: person.birthday.clone(),
            nameday: person.nameday.clone(),
            linkedin_url: person.linkedin_url.clone(),
            website: person.website.clone(),
            address: person.address.clone(),
            tax_id: person.tax_id.clone(),
            gdpr_consent_status: person.gdpr_consent_status.clone(),
            gdpr_legal_basis: person.gdpr_legal_basis.clone(),
            gdpr_consent_date: person.gdpr_consent_date.clone(),
            crm_stage: person.crm_stage.clone(),
            deal_value: person.deal_value,
            deal_currency: person.deal_currency.clone(),
            owner_contact_id: person.owner_contact_id.clone(),
            next_followup_ms: person.next_followup_ms,
            custom_fields: person.custom_fields.clone(),
            merged_into_id: person.merged_into_id.clone(),
        })?;
        // Preserve original synthetic source marker so user still sees where it originated
        if !person.source.is_empty() && person.source != "manual" {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let _ = conn.execute(
                "UPDATE contacts SET source=?1 WHERE id=?2",
                params![&person.source, &saved.id],
            );
        }
        Ok(saved)
    }

    pub fn merge_contacts(&self, req: MergeContactsReq) -> Result<serde_json::Value> {
        let entity_kind = if req.entity_kind.eq_ignore_ascii_case("company") {
            "company"
        } else {
            "person"
        };
        let target_id = req.target_id.trim().to_string();
        if target_id.is_empty() {
            bail!("Target ID is required for merge");
        }
        let source_ids: Vec<String> = req
            .source_ids
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != &target_id)
            .collect();
        if source_ids.is_empty() {
            bail!("At least one distinct source ID is required for merge");
        }

        if entity_kind == "company" {
            let all = self.list_companies()?;
            let mut target = all
                .iter()
                .find(|c| c.id == target_id)
                .cloned()
                .ok_or_else(|| anyhow::anyhow!("Target company not found: {target_id}"))?;
            if !target.merged_into_id.trim().is_empty() {
                bail!("Cannot merge into an already-merged secondary company");
            }
            let sources: Vec<CompanyDto> = source_ids
                .iter()
                .filter_map(|sid| all.iter().find(|c| &c.id == sid).cloned())
                .collect();
            if sources.is_empty() {
                bail!("No matching source companies found");
            }
            for s in &sources {
                if s.merged_into_id == target.id {
                    continue;
                }
                if s.merged_children.iter().any(|ch| ch.id == target.id) {
                    bail!("Circular merge detected");
                }
                if target.short_name.is_empty() { target.short_name = s.short_name.clone(); }
                if target.legal_form.is_empty() { target.legal_form = s.legal_form.clone(); }
                if target.tax_number.is_empty() { target.tax_number = s.tax_number.clone(); }
                if target.eu_vat_number.is_empty() { target.eu_vat_number = s.eu_vat_number.clone(); }
                if target.registration_number.is_empty() { target.registration_number = s.registration_number.clone(); }
                if target.ksh_stat_code.is_empty() { target.ksh_stat_code = s.ksh_stat_code.clone(); }
                if target.industry.is_empty() { target.industry = s.industry.clone(); }
                if target.website.is_empty() { target.website = s.website.clone(); }
                if target.email.is_empty() { target.email = s.email.clone(); }
                if target.phone.is_empty() { target.phone = s.phone.clone(); }
                if target.address.is_empty() { target.address = s.address.clone(); }
                if target.billing_address.is_empty() { target.billing_address = s.billing_address.clone(); }
                if target.bank_iban.is_empty() { target.bank_iban = s.bank_iban.clone(); }
                if target.billing_email.is_empty() { target.billing_email = s.billing_email.clone(); }
                if target.linkedin_url.is_empty() { target.linkedin_url = s.linkedin_url.clone(); }
                for t in &s.tags { push_unique_str(&mut target.tags, t); }
                for g in &s.groups { push_unique_str(&mut target.groups, g); }
                for t in &s.teaor_secondary { push_unique_str(&mut target.teaor_secondary, t); }
                for b in &s.sites_branches { push_unique_str(&mut target.sites_branches, b); }
                for sig in &s.authorized_signatories {
                    if !target.authorized_signatories.iter().any(|x| x.name.eq_ignore_ascii_case(&sig.name)) {
                        target.authorized_signatories.push(sig.clone());
                    }
                }
                for ubo in &s.owners_ubo {
                    if !target.owners_ubo.iter().any(|x| x.name.eq_ignore_ascii_case(&ubo.name)) {
                        target.owners_ubo.push(ubo.clone());
                    }
                }
                for ba in &s.bank_accounts {
                    if !target.bank_accounts.iter().any(|x| x.iban.eq_ignore_ascii_case(&ba.iban)) {
                        target.bank_accounts.push(ba.clone());
                    }
                }
                for (k, v) in &s.custom_fields {
                    target.custom_fields.entry(k.clone()).or_insert_with(|| v.clone());
                }
                if !s.notes.trim().is_empty() && !target.notes.contains(s.notes.trim()) {
                    if !target.notes.is_empty() { target.notes.push_str("\n---\n"); }
                    target.notes.push_str(&format!("[{}]: {}", s.name, s.notes.trim()));
                }
            }
            let saved = self.upsert_company(UpsertCompanyReq {
                id: Some(target.id.clone()),
                name: target.name,
                company_type: target.company_type,
                parent_company_id: target.parent_company_id,
                tax_number: target.tax_number,
                registration_number: target.registration_number,
                industry: target.industry,
                website: target.website,
                email: target.email,
                phone: target.phone,
                address: target.address,
                billing_address: target.billing_address,
                bank_iban: target.bank_iban,
                skillpass_org_id: target.skillpass_org_id,
                skillpass_org_name: target.skillpass_org_name,
                org_department: target.org_department,
                tags: target.tags,
                groups: target.groups,
                notes: target.notes,
                short_name: target.short_name,
                legal_form: target.legal_form,
                company_status: target.company_status,
                eu_vat_number: target.eu_vat_number,
                ksh_stat_code: target.ksh_stat_code,
                founding_date: target.founding_date,
                teaor_primary: target.teaor_primary,
                teaor_secondary: target.teaor_secondary,
                registered_capital: target.registered_capital,
                currency: target.currency,
                authorized_signatories: target.authorized_signatories,
                owners_ubo: target.owners_ubo,
                headcount_tier: target.headcount_tier,
                annual_revenue_tier: target.annual_revenue_tier,
                sites_branches: target.sites_branches,
                bank_accounts: target.bank_accounts,
                payment_terms_days: target.payment_terms_days,
                billing_email: target.billing_email,
                sla_level: target.sla_level,
                linkedin_url: target.linkedin_url,
                crm_stage: target.crm_stage,
                deal_value: target.deal_value,
                deal_currency: target.deal_currency,
                owner_contact_id: target.owner_contact_id,
                next_followup_ms: target.next_followup_ms,
                custom_fields: target.custom_fields,
                merged_into_id: String::new(),
            })?;
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let now = now_unix_ms() as i64;
            for s in &sources {
                conn.execute(
                    "UPDATE companies SET merged_into_id=?1, updated_at_ms=?2 WHERE id=?3",
                    params![&saved.id, now, &s.id],
                )?;
                conn.execute(
                    "UPDATE contacts SET company_id=?1 WHERE company_id=?2",
                    params![&saved.id, &s.id],
                )?;
            }
            drop(conn);
            let _ = self.append_audit_chain_entry(
                "local",
                "contacts_merge_company",
                &saved.id,
                serde_json::json!({ "target_id": saved.id, "source_ids": source_ids }),
            );
            let refreshed = self
                .list_companies()?
                .into_iter()
                .find(|c| c.id == saved.id)
                .unwrap_or(saved);
            return Ok(serde_json::to_value(refreshed)?);
        }

        // Person merge
        let all = self.list_people_directory()?;
        let target_found = all
            .iter()
            .find(|p| p.id == target_id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Target person not found: {target_id}"))?;
        if !target_found.merged_into_id.trim().is_empty() {
            bail!("Cannot merge into an already-merged secondary profile");
        }
        let mut target = self.materialize_person_if_synthetic(&target_found)?;

        let mut materialized_sources: Vec<PersonDirectoryDto> = Vec::new();
        for sid in &source_ids {
            if let Some(src) = all.iter().find(|p| &p.id == sid) {
                if src.merged_children.iter().any(|ch| ch.id == target.id) {
                    bail!("Circular merge detected");
                }
                materialized_sources.push(self.materialize_person_if_synthetic(src)?);
            }
        }
        if materialized_sources.is_empty() {
            bail!("No matching source people found");
        }

        for s in &materialized_sources {
            if !s.email.trim().is_empty() {
                if target.email.trim().is_empty() {
                    target.email = s.email.clone();
                } else if !s.email.eq_ignore_ascii_case(&target.email) {
                    push_unique_str(&mut target.extra_emails, &s.email);
                }
            }
            for ee in &s.extra_emails {
                if !ee.eq_ignore_ascii_case(&target.email) {
                    push_unique_str(&mut target.extra_emails, ee);
                }
            }
            if !s.phone.trim().is_empty() {
                if target.phone.trim().is_empty() {
                    target.phone = s.phone.clone();
                } else if normalize_phone_digits(&s.phone) != normalize_phone_digits(&target.phone) {
                    push_unique_str(&mut target.extra_phones, &s.phone);
                }
            }
            for ep in &s.extra_phones {
                push_unique_str(&mut target.extra_phones, ep);
            }
            if target.company.trim().is_empty() { target.company = s.company.clone(); }
            if target.company_id.trim().is_empty() { target.company_id = s.company_id.clone(); }
            if target.skillpass_id.trim().is_empty() { target.skillpass_id = s.skillpass_id.clone(); }
            if target.title.trim().is_empty() { target.title = s.title.clone(); }
            if target.department.trim().is_empty() { target.department = s.department.clone(); }
            if target.org_position.trim().is_empty() { target.org_position = s.org_position.clone(); }
            if target.whatsapp.trim().is_empty() { target.whatsapp = s.whatsapp.clone(); }
            if target.telegram.trim().is_empty() { target.telegram = s.telegram.clone(); }
            if target.signal_handle.trim().is_empty() { target.signal_handle = s.signal_handle.clone(); }
            if target.linkedin_url.trim().is_empty() { target.linkedin_url = s.linkedin_url.clone(); }
            if target.website.trim().is_empty() { target.website = s.website.clone(); }
            if target.address.trim().is_empty() { target.address = s.address.clone(); }
            if target.tax_id.trim().is_empty() { target.tax_id = s.tax_id.clone(); }
            for oid in &s.organization_ids { push_unique_str(&mut target.organization_ids, oid); }
            for t in &s.tags { push_unique_str(&mut target.tags, t); }
            for g in &s.groups { push_unique_str(&mut target.groups, g); }
            for (k, v) in &s.custom_fields {
                target.custom_fields.entry(k.clone()).or_insert_with(|| v.clone());
            }
            if !s.notes.trim().is_empty() && !target.notes.contains(s.notes.trim()) {
                if !target.notes.is_empty() { target.notes.push_str("\n---\n"); }
                target.notes.push_str(&format!("[{}]: {}", s.name, s.notes.trim()));
            }
        }

        let saved = self.upsert_person_directory(UpsertPersonDirectoryReq {
            id: Some(target.id.clone()),
            name: target.name,
            email: target.email,
            phone: target.phone,
            company: target.company,
            role_tag: target.role_tag,
            skillpass_id: target.skillpass_id,
            notes: target.notes,
            title: target.title,
            company_id: target.company_id,
            organization_ids: target.organization_ids,
            tags: target.tags,
            groups: target.groups,
            department: target.department,
            manager_contact_id: target.manager_contact_id,
            org_position: target.org_position,
            salutation: target.salutation,
            first_name: target.first_name,
            last_name: target.last_name,
            extra_emails: target.extra_emails,
            extra_phones: target.extra_phones,
            whatsapp: target.whatsapp,
            telegram: target.telegram,
            signal_handle: target.signal_handle,
            preferred_language: target.preferred_language,
            timezone: target.timezone,
            birthday: target.birthday,
            nameday: target.nameday,
            linkedin_url: target.linkedin_url,
            website: target.website,
            address: target.address,
            tax_id: target.tax_id,
            gdpr_consent_status: target.gdpr_consent_status,
            gdpr_legal_basis: target.gdpr_legal_basis,
            gdpr_consent_date: target.gdpr_consent_date,
            crm_stage: target.crm_stage,
            deal_value: target.deal_value,
            deal_currency: target.deal_currency,
            owner_contact_id: target.owner_contact_id,
            next_followup_ms: target.next_followup_ms,
            custom_fields: target.custom_fields,
            merged_into_id: String::new(),
        })?;

        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        for s in &materialized_sources {
            conn.execute(
                "UPDATE contacts SET merged_into_id=?1 WHERE id=?2",
                params![&saved.id, &s.id],
            )?;
            conn.execute(
                "UPDATE contacts SET merged_into_id=?1 WHERE merged_into_id=?2",
                params![&saved.id, &s.id],
            )?;
        }
        drop(conn);
        let _ = self.append_audit_chain_entry(
            "local",
            "contacts_merge_person",
            &saved.id,
            serde_json::json!({ "target_id": saved.id, "source_ids": source_ids }),
        );
        let refreshed = self
            .list_people_directory()?
            .into_iter()
            .find(|p| p.id == saved.id)
            .unwrap_or(saved);
        Ok(serde_json::to_value(refreshed)?)
    }

    pub fn unmerge_contact(&self, req: UnmergeContactReq) -> Result<bool> {
        let child_id = req.child_id.trim();
        if child_id.is_empty() {
            return Ok(false);
        }
        let is_company = req.entity_kind.eq_ignore_ascii_case("company");
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let changed = if is_company {
            conn.execute(
                "UPDATE companies SET merged_into_id='' WHERE id=?1",
                params![child_id],
            )? > 0
        } else {
            conn.execute(
                "UPDATE contacts SET merged_into_id='' WHERE id=?1",
                params![child_id],
            )? > 0
        };
        drop(conn);
        if changed {
            let _ = self.append_audit_chain_entry(
                "local",
                if is_company { "contacts_unmerge_company" } else { "contacts_unmerge_person" },
                child_id,
                serde_json::json!({}),
            );
        }
        Ok(changed)
    }

    pub fn detect_contact_duplicates(
        &self,
        entity_kind: Option<&str>,
    ) -> Result<Vec<DuplicateContactClusterDto>> {
        let want = entity_kind.unwrap_or("all").trim().to_ascii_lowercase();
        let mut clusters: Vec<DuplicateContactClusterDto> = Vec::new();
        let mut seen_pair_sigs: HashSet<String> = HashSet::new();

        if want == "all" || want == "person" {
            let people: Vec<PersonDirectoryDto> = self
                .list_people_directory()?
                .into_iter()
                .filter(|p| p.merged_into_id.trim().is_empty())
                .collect();

            let mut by_email: HashMap<String, Vec<&PersonDirectoryDto>> = HashMap::new();
            let mut by_phone: HashMap<String, Vec<&PersonDirectoryDto>> = HashMap::new();
            let mut by_name: HashMap<String, Vec<&PersonDirectoryDto>> = HashMap::new();
            for p in &people {
                let mut emails: BTreeSet<String> = BTreeSet::new();
                if !p.email.trim().is_empty() { emails.insert(p.email.trim().to_ascii_lowercase()); }
                for e in &p.extra_emails {
                    if !e.trim().is_empty() { emails.insert(e.trim().to_ascii_lowercase()); }
                }
                for e in emails {
                    by_email.entry(e).or_default().push(p);
                }

                let d = normalize_phone_digits(&p.phone);
                if d.len() >= 7 {
                    by_phone.entry(d).or_default().push(p);
                }
                let nk = normalize_name_key(&p.name);
                if nk.len() >= 4 {
                    by_name.entry(nk).or_default().push(p);
                }
            }

            let mut collect_groups = |reason: &str, map: HashMap<String, Vec<&PersonDirectoryDto>>| {
                for (val, group) in map {
                    if group.len() < 2 { continue; }
                    let mut ids: Vec<String> = group.iter().map(|p| p.id.clone()).collect();
                    ids.sort();
                    let sig = format!("p:{}", ids.join("|"));
                    if !seen_pair_sigs.insert(sig) { continue; }
                    clusters.push(DuplicateContactClusterDto {
                        entity_kind: "person".to_string(),
                        match_reason: reason.to_string(),
                        match_value: val,
                        items: group
                            .into_iter()
                            .map(|p| MergedContactSummaryDto {
                                id: p.id.clone(),
                                name: p.name.clone(),
                                email: p.email.clone(),
                                phone: p.phone.clone(),
                                company: p.company.clone(),
                                role_tag: p.role_tag.clone(),
                                source: p.source.clone(),
                                merged_into_id: p.merged_into_id.clone(),
                            })
                            .collect(),
                    });
                }
            };
            collect_groups("email", by_email);
            collect_groups("phone", by_phone);
            collect_groups("name", by_name);
        }

        if want == "all" || want == "company" {
            let companies: Vec<CompanyDto> = self
                .list_companies()?
                .into_iter()
                .filter(|c| c.merged_into_id.trim().is_empty())
                .collect();
            let mut by_tax: HashMap<String, Vec<&CompanyDto>> = HashMap::new();
            let mut by_reg: HashMap<String, Vec<&CompanyDto>> = HashMap::new();
            let mut by_name: HashMap<String, Vec<&CompanyDto>> = HashMap::new();
            for c in &companies {
                let tn = c.tax_number.trim().to_ascii_lowercase();
                if tn.len() >= 6 { by_tax.entry(tn).or_default().push(c); }
                let rn = c.registration_number.trim().to_ascii_lowercase();
                if rn.len() >= 5 { by_reg.entry(rn).or_default().push(c); }
                let nk = normalize_name_key(&c.name);
                if nk.len() >= 3 { by_name.entry(nk).or_default().push(c); }
            }
            let mut collect_co = |reason: &str, map: HashMap<String, Vec<&CompanyDto>>| {
                for (val, group) in map {
                    if group.len() < 2 { continue; }
                    let mut ids: Vec<String> = group.iter().map(|c| c.id.clone()).collect();
                    ids.sort();
                    let sig = format!("c:{}", ids.join("|"));
                    if !seen_pair_sigs.insert(sig) { continue; }
                    clusters.push(DuplicateContactClusterDto {
                        entity_kind: "company".to_string(),
                        match_reason: reason.to_string(),
                        match_value: val,
                        items: group
                            .into_iter()
                            .map(|c| MergedContactSummaryDto {
                                id: c.id.clone(),
                                name: c.name.clone(),
                                email: c.email.clone(),
                                phone: c.phone.clone(),
                                company: c.legal_form.clone(),
                                role_tag: c.company_type.clone(),
                                source: "company".to_string(),
                                merged_into_id: c.merged_into_id.clone(),
                            })
                            .collect(),
                    });
                }
            };
            collect_co("tax_number", by_tax);
            collect_co("registration_number", by_reg);
            collect_co("name", by_name);
        }

        Ok(clusters)
    }

    pub fn bulk_update_contacts(&self, req: BulkUpdateContactsReq) -> Result<usize> {
        let is_company = req.entity_kind.eq_ignore_ascii_case("company");
        let id_set: HashSet<String> = req.ids.iter().map(|s| s.trim().to_string()).collect();
        if id_set.is_empty() {
            return Ok(0);
        }
        let mut updated = 0usize;

        if is_company {
            let all = self.list_companies()?;
            for mut c in all.into_iter().filter(|x| id_set.contains(&x.id)) {
                for t in &req.add_tags { push_unique_str(&mut c.tags, t); }
                c.tags.retain(|t| !req.remove_tags.iter().any(|r| r.eq_ignore_ascii_case(t)));
                for g in &req.add_groups { push_unique_str(&mut c.groups, g); }
                c.groups.retain(|g| !req.remove_groups.iter().any(|r| r.eq_ignore_ascii_case(g)));
                if let Some(st) = &req.crm_stage && !st.trim().is_empty() {
                    c.crm_stage = st.trim().to_string();
                }
                if let Some(ow) = &req.owner_contact_id {
                    c.owner_contact_id = ow.trim().to_string();
                }
                self.upsert_company(UpsertCompanyReq {
                    id: Some(c.id),
                    name: c.name,
                    company_type: c.company_type,
                    parent_company_id: c.parent_company_id,
                    tax_number: c.tax_number,
                    registration_number: c.registration_number,
                    industry: c.industry,
                    website: c.website,
                    email: c.email,
                    phone: c.phone,
                    address: c.address,
                    billing_address: c.billing_address,
                    bank_iban: c.bank_iban,
                    skillpass_org_id: c.skillpass_org_id,
                    skillpass_org_name: c.skillpass_org_name,
                    org_department: c.org_department,
                    tags: c.tags,
                    groups: c.groups,
                    notes: c.notes,
                    short_name: c.short_name,
                    legal_form: c.legal_form,
                    company_status: c.company_status,
                    eu_vat_number: c.eu_vat_number,
                    ksh_stat_code: c.ksh_stat_code,
                    founding_date: c.founding_date,
                    teaor_primary: c.teaor_primary,
                    teaor_secondary: c.teaor_secondary,
                    registered_capital: c.registered_capital,
                    currency: c.currency,
                    authorized_signatories: c.authorized_signatories,
                    owners_ubo: c.owners_ubo,
                    headcount_tier: c.headcount_tier,
                    annual_revenue_tier: c.annual_revenue_tier,
                    sites_branches: c.sites_branches,
                    bank_accounts: c.bank_accounts,
                    payment_terms_days: c.payment_terms_days,
                    billing_email: c.billing_email,
                    sla_level: c.sla_level,
                    linkedin_url: c.linkedin_url,
                    crm_stage: c.crm_stage,
                    deal_value: c.deal_value,
                    deal_currency: c.deal_currency,
                    owner_contact_id: c.owner_contact_id,
                    next_followup_ms: c.next_followup_ms,
                    custom_fields: c.custom_fields,
                    merged_into_id: c.merged_into_id,
                })?;
                updated += 1;
            }
            return Ok(updated);
        }

        let all = self.list_people_directory()?;
        for p_raw in all.into_iter().filter(|x| id_set.contains(&x.id)) {
            let mut p = self.materialize_person_if_synthetic(&p_raw)?;
            for t in &req.add_tags { push_unique_str(&mut p.tags, t); }
            p.tags.retain(|t| !req.remove_tags.iter().any(|r| r.eq_ignore_ascii_case(t)));
            for g in &req.add_groups { push_unique_str(&mut p.groups, g); }
            p.groups.retain(|g| !req.remove_groups.iter().any(|r| r.eq_ignore_ascii_case(g)));
            if let Some(cid) = &req.company_id {
                p.company_id = cid.trim().to_string();
            }
            if let Some(st) = &req.crm_stage && !st.trim().is_empty() {
                p.crm_stage = st.trim().to_string();
            }
            if let Some(ow) = &req.owner_contact_id {
                p.owner_contact_id = ow.trim().to_string();
            }
            self.upsert_person_directory(UpsertPersonDirectoryReq {
                id: Some(p.id),
                name: p.name,
                email: p.email,
                phone: p.phone,
                company: p.company,
                role_tag: p.role_tag,
                skillpass_id: p.skillpass_id,
                notes: p.notes,
                title: p.title,
                company_id: p.company_id,
                organization_ids: p.organization_ids,
                tags: p.tags,
                groups: p.groups,
                department: p.department,
                manager_contact_id: p.manager_contact_id,
                org_position: p.org_position,
                salutation: p.salutation,
                first_name: p.first_name,
                last_name: p.last_name,
                extra_emails: p.extra_emails,
                extra_phones: p.extra_phones,
                whatsapp: p.whatsapp,
                telegram: p.telegram,
                signal_handle: p.signal_handle,
                preferred_language: p.preferred_language,
                timezone: p.timezone,
                birthday: p.birthday,
                nameday: p.nameday,
                linkedin_url: p.linkedin_url,
                website: p.website,
                address: p.address,
                tax_id: p.tax_id,
                gdpr_consent_status: p.gdpr_consent_status,
                gdpr_legal_basis: p.gdpr_legal_basis,
                gdpr_consent_date: p.gdpr_consent_date,
                crm_stage: p.crm_stage,
                deal_value: p.deal_value,
                deal_currency: p.deal_currency,
                owner_contact_id: p.owner_contact_id,
                next_followup_ms: p.next_followup_ms,
                custom_fields: p.custom_fields,
                merged_into_id: p.merged_into_id,
            })?;
            updated += 1;
        }
        Ok(updated)
    }

    pub fn import_contacts_batch(&self, req: ImportContactsBatchReq) -> Result<ImportContactsBatchRes> {
        let mut res = ImportContactsBatchRes::default();
        let mut existing_companies = self.list_companies().unwrap_or_default();
        let mut existing_people = self.list_people_directory().unwrap_or_default();

        for mut c_req in req.companies {
            if c_req.name.trim().is_empty() {
                res.skipped += 1;
                continue;
            }
            if req.deduplicate && c_req.id.is_none() {
                if let Some(found) = existing_companies.iter().find(|c| {
                    c.merged_into_id.is_empty()
                        && ((!c_req.tax_number.trim().is_empty()
                            && c.tax_number.eq_ignore_ascii_case(c_req.tax_number.trim()))
                            || c.name.eq_ignore_ascii_case(c_req.name.trim()))
                }) {
                    c_req.id = Some(found.id.clone());
                    res.companies_updated += 1;
                } else {
                    res.companies_created += 1;
                }
            } else if c_req.id.is_some() {
                res.companies_updated += 1;
            } else {
                res.companies_created += 1;
            }
            if let Ok(saved) = self.upsert_company(c_req) {
                if let Some(slot) = existing_companies.iter_mut().find(|c| c.id == saved.id) {
                    *slot = saved;
                } else {
                    existing_companies.push(saved);
                }
            }
        }

        for mut p_req in req.people {
            if p_req.name.trim().is_empty() {
                res.skipped += 1;
                continue;
            }
            if p_req.company_id.trim().is_empty() && !p_req.company.trim().is_empty() {
                if let Some(co) = existing_companies
                    .iter()
                    .find(|c| c.merged_into_id.is_empty() && c.name.eq_ignore_ascii_case(p_req.company.trim()))
                {
                    p_req.company_id = co.id.clone();
                }
            }
            if req.deduplicate && p_req.id.is_none() {
                if let Some(found) = existing_people.iter().find(|p| {
                    p.merged_into_id.is_empty()
                        && ((!p_req.email.trim().is_empty()
                            && p.email.eq_ignore_ascii_case(p_req.email.trim()))
                            || p.name.eq_ignore_ascii_case(p_req.name.trim()))
                }) {
                    p_req.id = Some(found.id.clone());
                    res.people_updated += 1;
                } else {
                    res.people_created += 1;
                }
            } else if p_req.id.is_some() {
                res.people_updated += 1;
            } else {
                res.people_created += 1;
            }
            if let Ok(saved) = self.upsert_person_directory(p_req) {
                if let Some(slot) = existing_people.iter_mut().find(|p| p.id == saved.id) {
                    *slot = saved;
                } else {
                    existing_people.push(saved);
                }
            }
        }

        Ok(res)
    }

    pub fn mutate_contact_from_automation(
        &self,
        entity_kind: &str,
        entity_id: &str,
        op: &str,
        value: &str,
    ) -> Result<String> {
        let val = value.trim();
        if val.is_empty() || entity_id.trim().is_empty() {
            return Ok("Üres cél vagy érték — kihagyva.".to_string());
        }
        let mut req = BulkUpdateContactsReq {
            entity_kind: entity_kind.to_string(),
            ids: vec![entity_id.to_string()],
            ..Default::default()
        };
        match op {
            "contact_add_tag" => req.add_tags.push(val.to_string()),
            "contact_remove_tag" => req.remove_tags.push(val.to_string()),
            "contact_assign_group" => {
                req.add_groups.push(val.to_string());
                let _ = self.upsert_contact_group(UpsertContactGroupCatalogReq {
                    id: None,
                    name: val.to_string(),
                    ..Default::default()
                });
            }
            "contact_assign_company" => {
                let target_co = self
                    .list_companies()
                    .unwrap_or_default()
                    .into_iter()
                    .find(|c| c.id == val || c.name.eq_ignore_ascii_case(val))
                    .map(|c| c.id)
                    .unwrap_or_else(|| val.to_string());
                req.company_id = Some(target_co);
            }
            "contact_set_crm_stage" => req.crm_stage = Some(val.to_string()),
            _ => {}
        }
        let cnt = self.bulk_update_contacts(req)?;
        Ok(format!("Kontakt frissítve ({op}: {val}, {cnt} rekord)."))
    }
}
