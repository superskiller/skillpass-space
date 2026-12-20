use serde_json::Value;

const REDACTED_MARKER: &str = "[REDACTED]";

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("passwd")
        || lower.contains("api_key")
        || lower.contains("apikey")
        || lower.contains("authorization")
        || lower.contains("private_key")
        || lower.contains("credential")
        || lower.contains("pkcs8")
        || lower.contains("pkcs12")
        || lower.contains(".p12")
        || lower.contains(".pfx")
        || lower.contains("oauth")
        || lower.contains("bearer")
        || lower.contains("x-skillpass-auth")
        || lower.contains("x_skillpass_auth")
        || lower.contains("signer_key")
}

/// Redacts any secret-bearing JSON keys recursively before writing diagnostic snapshots.
pub fn redact_sensitive_json(val: &mut Value) {
    match val {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if is_sensitive_key(k) {
                    if !v.is_null() {
                        *v = Value::String(REDACTED_MARKER.to_string());
                    }
                } else {
                    redact_sensitive_json(v);
                }
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                redact_sensitive_json(item);
            }
        }
        _ => {}
    }
}

/// Masks a raw credential string while preserving only its short prefix length hint.
pub fn redact_secret_value(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let visible: String = raw.chars().take(4).collect();
    if raw.chars().count() <= 6 {
        REDACTED_MARKER.to_string()
    } else {
        format!("{visible}…{REDACTED_MARKER}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redacts_tokens_passwords_and_nested_secrets() {
        let mut payload = json!({
            "service": "filepass-daemon",
            "access_token": "ory_at_secret_value_12345",
            "nested": {
                "apiKey": "sk-live-secret-999",
                "userPassword": "hunter2",
                "safeField": "ok"
            },
            "items": [
                { "refresh_token": "rt_abc", "id": 1 }
            ]
        });

        redact_sensitive_json(&mut payload);

        assert_eq!(payload["service"], "filepass-daemon");
        assert_eq!(payload["access_token"], REDACTED_MARKER);
        assert_eq!(payload["nested"]["apiKey"], REDACTED_MARKER);
        assert_eq!(payload["nested"]["userPassword"], REDACTED_MARKER);
        assert_eq!(payload["nested"]["safeField"], "ok");
        assert_eq!(payload["items"][0]["refresh_token"], REDACTED_MARKER);
        assert_eq!(payload["items"][0]["id"], 1);
    }

    #[test]
    fn redacts_signpass_oauth_and_private_key_fields() {
        let mut payload = json!({
            "oauth_code": "secret_code",
            "pkcs8_pem": "PRIVATE",
            "signer_key_ref": "key123"
        });
        redact_sensitive_json(&mut payload);
        assert_eq!(payload["oauth_code"], REDACTED_MARKER);
        assert_eq!(payload["pkcs8_pem"], REDACTED_MARKER);
        assert_eq!(payload["signer_key_ref"], REDACTED_MARKER);
    }

    #[test]
    fn redact_secret_value_preserves_length_hint_only_when_long() {
        assert_eq!(redact_secret_value(""), "");
        assert_eq!(redact_secret_value("short"), REDACTED_MARKER);
        assert_eq!(redact_secret_value("ory_at_1234567890"), "ory_…[REDACTED]");
    }
}
