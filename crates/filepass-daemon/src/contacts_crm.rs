use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::{
    BulkUpdateContactsReq, CreateContactInteractionReq, ImportContactsBatchReq, MergeContactsReq,
    UnmergeContactReq, UpsertContactCustomFieldDefReq, UpsertContactGroupCatalogReq,
};
use serde::Deserialize;

use crate::{AppState, api_err};

#[derive(Debug, Deserialize)]
pub struct InteractionQuery {
    #[serde(default = "default_person_kind")]
    pub kind: String,
    pub id: String,
}

fn default_person_kind() -> String {
    "person".to_string()
}

#[derive(Debug, Deserialize)]
pub struct DuplicatesQuery {
    pub kind: Option<String>,
}

pub async fn custom_fields_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_custom_field_defs()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn custom_fields_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertContactCustomFieldDefReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_custom_field_def(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn custom_fields_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertContactCustomFieldDefReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_custom_field_def(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn custom_fields_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_custom_field_def(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contact_groups_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_contact_groups()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contact_groups_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertContactGroupCatalogReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_contact_group(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contact_groups_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertContactGroupCatalogReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_contact_group(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contact_groups_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_contact_group(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contact_interactions_list_handler(
    State(state): State<AppState>,
    Query(q): Query<InteractionQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_contact_interactions(&q.kind, &q.id)).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contact_interactions_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateContactInteractionReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.add_contact_interaction(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contact_interactions_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_contact_interaction(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_merge_handler(
    State(state): State<AppState>,
    Json(req): Json<MergeContactsReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.merge_contacts(req)).await {
        Ok(Ok(val)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(val).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_unmerge_handler(
    State(state): State<AppState>,
    Json(req): Json<UnmergeContactReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.unmerge_contact(req)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_duplicates_handler(
    State(state): State<AppState>,
    Query(q): Query<DuplicatesQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.detect_contact_duplicates(q.kind.as_deref()))
        .await
    {
        Ok(Ok(clusters)) => Json(clusters).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_bulk_handler(
    State(state): State<AppState>,
    Json(req): Json<BulkUpdateContactsReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.bulk_update_contacts(req)).await {
        Ok(Ok(updated)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(serde_json::json!({ "updated": updated })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_import_handler(
    State(state): State<AppState>,
    Json(req): Json<ImportContactsBatchReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.import_contacts_batch(req)).await {
        Ok(Ok(res)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(res).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn dispatch_contact_automations(
    state: AppState,
    event_name: &'static str,
    entity_kind: &str,
    entity_id: &str,
    ctx_seed: HashMap<String, String>,
) {
    let vault = state.vault.clone();
    let autos = match tokio::task::spawn_blocking(move || {
        vault.list_enabled_automations_by_trigger("event")
    })
    .await
    {
        Ok(Ok(list)) => list,
        _ => return,
    };

    let matching: Vec<_> = autos
        .into_iter()
        .filter(|a| {
            let et = a.event_type.as_str();
            let has_contact_cond = a.conditions.iter().any(|c| {
                matches!(
                    c.kind.as_str(),
                    "contact_created"
                        | "contact_updated"
                        | "company_created"
                        | "company_updated"
                        | "contact_has_tag"
                        | "contact_in_group"
                        | "company_type_is"
                        | "contact_crm_stage_is"
                        | "contact_custom_field_matches"
                )
            });
            et == event_name
                || et == "contact_event"
                || ((et.is_empty() || et.starts_with("contact_") || et.starts_with("company_"))
                    && has_contact_cond)
        })
        .collect();

    if matching.is_empty() {
        return;
    }

    let mut base_ctx = ctx_seed;
    base_ctx.insert("event_name".to_string(), event_name.to_string());
    base_ctx.insert("entity_kind".to_string(), entity_kind.to_string());
    base_ctx.insert("contact_id".to_string(), entity_id.to_string());

    for auto in matching {
        let (matched, vars) = crate::suite::evaluate_automation_conditions(&auto, &base_ctx).await;
        if matched {
            crate::suite::try_spawn_independent_automation(
                state.clone(),
                auto,
                "event:contact",
                vars,
            )
            .await;
        }
    }
}
