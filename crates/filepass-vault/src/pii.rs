//! Local PII & Secret Redaction Engine (`filepass-vault::pii`).
//!
//! Runs 100% locally in-memory without any outbound cloud call:
//! - Secrets (PEM private keys, API tokens, JWTs, AWS AKIA keys, Bearer headers)
//!   are irreversibly stripped to `[[SP:SECRET:REDACTED]]`.
//! - Reversible PII (Email, IBAN, Luhn-checked payment cards, EU VAT / HU tax IDs,
//!   and international/HU phone numbers) are replaced with deterministic salted
//!   BLAKE3 tokens (`[[SP:<KIND>:<8HEX>]]`), allowing safe prompt anonymization
//!   before external AI calls and exact local rehydration via `TokenVault`.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PiiRedactionPolicy {
    pub redact_secrets: bool,
    pub redact_emails: bool,
    pub redact_phones: bool,
    pub redact_ibans: bool,
    pub redact_tax_ids: bool,
    pub redact_cards: bool,
}

impl Default for PiiRedactionPolicy {
    fn default() -> Self {
        Self {
            redact_secrets: true,
            redact_emails: true,
            redact_phones: true,
            redact_ibans: true,
            redact_tax_ids: true,
            redact_cards: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PiiRedactionEntry {
    pub token: String,
    pub kind: String,
    pub original: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiiRedactionResult {
    pub redacted_text: String,
    pub token_map: Vec<PiiRedactionEntry>,
    pub secrets_redacted_count: usize,
    pub pii_tokens_count: usize,
    pub summary_by_kind: BTreeMap<String, usize>,
}

const SECRET_TOKEN: &str = "[[SP:SECRET:REDACTED]]";

#[derive(Debug, Clone)]
struct SpanMatch {
    start: usize,
    end: usize,
    kind: &'static str,
    irreversible: bool,
}

fn is_word_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
}

fn is_email_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'%' | b'+' | b'-')
}

fn make_deterministic_token(kind: &str, original: &str, salt: &[u8; 32]) -> String {
    let mut hasher = blake3::Hasher::new_keyed(salt);
    hasher.update(b"skillpass-pii-v1|");
    hasher.update(kind.as_bytes());
    hasher.update(b"|");
    hasher.update(original.as_bytes());
    let hex = hasher.finalize().to_hex();
    let short = hex[..8].to_ascii_uppercase();
    format!("[[SP:{kind}:{short}]]")
}

fn luhn_valid(digits: &[u8]) -> bool {
    if digits.len() < 13 || digits.len() > 19 {
        return false;
    }
    if digits.iter().all(|&d| d == 0) {
        return false;
    }
    let mut sum = 0u32;
    let mut double_it = false;
    for &d in digits.iter().rev() {
        let mut v = d as u32;
        if double_it {
            v *= 2;
            if v > 9 {
                v -= 9;
            }
        }
        sum += v;
        double_it = !double_it;
    }
    sum % 10 == 0
}

fn find_pem_blocks(text: &str, out: &mut Vec<SpanMatch>) {
    let mut offset = 0usize;
    while let Some(rel) = text[offset..].find("-----BEGIN ") {
        let start = offset + rel;
        let rest = &text[start..];
        if let Some(hdr_end) = rest.find("-----") {
            let after_hdr = &rest[hdr_end + 5..];
            if let Some(label_end) = after_hdr.find("-----") {
                let header = &rest[..hdr_end + 5 + label_end + 5];
                if header.contains("PRIVATE KEY") || header.contains("RSA ") || header.contains("EC ")
                {
                    if let Some(end_rel) = rest.find("-----END ") {
                        let tail = &rest[end_rel + 9..];
                        if let Some(close_rel) = tail.find("-----") {
                            let end = start + end_rel + 9 + close_rel + 5;
                            out.push(SpanMatch {
                                start,
                                end,
                                kind: "SECRET",
                                irreversible: true,
                            });
                            offset = end;
                            continue;
                        }
                    }
                }
            }
        }
        offset = start + 11;
    }
}

fn find_prefix_secrets(text: &str, out: &mut Vec<SpanMatch>) {
    let bytes = text.as_bytes();
    let prefixes: &[(&str, usize)] = &[
        ("github_pat_", 24),
        ("sk-proj-", 20),
        ("sk-ant-", 20),
        ("sk_live_", 18),
        ("sk_test_", 18),
        ("sk-", 20),
        ("ghp_", 20),
        ("gho_", 20),
        ("xoxb-", 20),
        ("xoxp-", 20),
        ("AIza", 30),
        ("AKIA", 20),
    ];

    let mut i = 0usize;
    while i < bytes.len() {
        // Avoid cutting inside existing [[SP:...]] placeholders or words.
        if bytes[i..].starts_with(b"[[SP:") {
            if let Some(close) = bytes[i..].windows(2).position(|w| w == b"]]") {
                i += close + 2;
                continue;
            }
        }
        let mut matched = false;
        for &(prefix, min_len) in prefixes {
            if bytes[i..].starts_with(prefix.as_bytes())
                && (i == 0 || !is_word_char(bytes[i - 1]))
            {
                let mut end = i + prefix.len();
                while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_' || bytes[end] == b'-')
                {
                    end += 1;
                }
                if prefix == "AKIA" {
                    let tail = &bytes[i + 4..end];
                    if tail.len() == 16 && tail.iter().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
                        out.push(SpanMatch {
                            start: i,
                            end,
                            kind: "SECRET",
                            irreversible: true,
                        });
                        i = end;
                        matched = true;
                        break;
                    }
                } else if end - i >= min_len {
                    out.push(SpanMatch {
                        start: i,
                        end,
                        kind: "SECRET",
                        irreversible: true,
                    });
                    i = end;
                    matched = true;
                    break;
                }
            }
        }
        if matched {
            continue;
        }

        // JWT: eyJ... . eyJ... . sig...
        if bytes[i..].starts_with(b"eyJ") && (i == 0 || !is_word_char(bytes[i - 1])) {
            let mut end = i;
            while end < bytes.len() && is_token_char(bytes[end]) {
                end += 1;
            }
            let cand = &text[i..end];
            let parts: Vec<&str> = cand.split('.').collect();
            if parts.len() == 3
                && parts[0].len() >= 10
                && parts[1].starts_with("eyJ")
                && parts[1].len() >= 10
                && parts[2].len() >= 8
            {
                out.push(SpanMatch {
                    start: i,
                    end,
                    kind: "SECRET",
                    irreversible: true,
                });
                i = end;
                continue;
            }
        }

        // Bearer <secret-token>
        if (bytes[i..].starts_with(b"Bearer ") || bytes[i..].starts_with(b"bearer "))
            && (i == 0 || !is_word_char(bytes[i - 1]))
        {
            let tok_start = i + 7;
            let mut tok_end = tok_start;
            while tok_end < bytes.len()
                && (bytes[tok_end].is_ascii_alphanumeric()
                    || matches!(bytes[tok_end], b'_' | b'-' | b'.' | b'+' | b'/' | b'='))
            {
                tok_end += 1;
            }
            if tok_end - tok_start >= 16 {
                out.push(SpanMatch {
                    start: i,
                    end: tok_end,
                    kind: "SECRET",
                    irreversible: true,
                });
                i = tok_end;
                continue;
            }
        }

        i += 1;
    }
}

fn find_emails(text: &str, out: &mut Vec<SpanMatch>) {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'@' && i > 0 {
            let mut start = i;
            while start > 0 && is_email_char(bytes[start - 1]) {
                start -= 1;
            }
            let mut end = i + 1;
            let mut has_dot = false;
            while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'.' | b'-')) {
                if bytes[end] == b'.' {
                    has_dot = true;
                }
                end += 1;
            }
            while end > i + 1 && bytes[end - 1] == b'.' {
                end -= 1;
            }
            let local_ok = i > start;
            let domain = &text[i + 1..end];
            let tld_ok = domain
                .rsplit('.')
                .next()
                .map(|t| t.len() >= 2 && t.chars().all(|c| c.is_ascii_alphabetic()))
                .unwrap_or(false);
            if local_ok && has_dot && tld_ok && domain.len() >= 4 {
                out.push(SpanMatch {
                    start,
                    end,
                    kind: "EMAIL",
                    irreversible: false,
                });
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn is_eu_vat_country(cc: &str) -> bool {
    matches!(
        cc,
        "AT" | "BE"
            | "BG"
            | "CY"
            | "CZ"
            | "DE"
            | "DK"
            | "EE"
            | "EL"
            | "ES"
            | "FI"
            | "FR"
            | "HR"
            | "HU"
            | "IE"
            | "IT"
            | "LT"
            | "LU"
            | "LV"
            | "MT"
            | "NL"
            | "PL"
            | "PT"
            | "RO"
            | "SE"
            | "SI"
            | "SK"
    )
}

fn find_ibans_and_tax(
    text: &str,
    redact_ibans: bool,
    redact_tax_ids: bool,
    out: &mut Vec<SpanMatch>,
) {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i + 4 < bytes.len() {
        if bytes[i].is_ascii_uppercase()
            && bytes[i + 1].is_ascii_uppercase()
            && bytes[i + 2].is_ascii_digit()
            && bytes[i + 3].is_ascii_digit()
            && (i == 0 || !is_word_char(bytes[i - 1]))
        {
            // Check IBAN first (compact or space-grouped every 4 chars)
            if redact_ibans {
                let mut end = i + 4;
                let mut alnum_count = 4usize;
                while end < bytes.len() {
                    if bytes[end].is_ascii_uppercase() || bytes[end].is_ascii_digit() {
                        alnum_count += 1;
                        end += 1;
                    } else if bytes[end] == b' '
                        && end + 1 < bytes.len()
                        && (bytes[end + 1].is_ascii_uppercase() || bytes[end + 1].is_ascii_digit())
                    {
                        end += 1;
                    } else {
                        break;
                    }
                }
                while end > i && bytes[end - 1] == b' ' {
                    end -= 1;
                }
                if alnum_count >= 15 && alnum_count <= 34 && (end == bytes.len() || !is_word_char(bytes[end])) {
                    out.push(SpanMatch {
                        start: i,
                        end,
                        kind: "IBAN",
                        irreversible: false,
                    });
                    i = end;
                    continue;
                }
            }

            // EU VAT: 2 uppercase EU letters + 8..12 alphanumeric with >=6 digits
            if redact_tax_ids && is_eu_vat_country(&text[i..i + 2]) {
                let mut end = i + 2;
                let mut digits = 0usize;
                while end < bytes.len() && (bytes[end].is_ascii_uppercase() || bytes[end].is_ascii_digit()) {
                    if bytes[end].is_ascii_digit() {
                        digits += 1;
                    }
                    end += 1;
                }
                let len = end - (i + 2);
                if (8..=12).contains(&len)
                    && digits >= 6
                    && (end == bytes.len() || !is_word_char(bytes[end]))
                {
                    out.push(SpanMatch {
                        start: i,
                        end,
                        kind: "TAX",
                        irreversible: false,
                    });
                    i = end;
                    continue;
                }
            }
        }

        // Hungarian Adószám: DDDDDDDD-D-DD
        if redact_tax_ids
            && i + 13 <= bytes.len()
            && bytes[i].is_ascii_digit()
            && (i == 0 || !is_word_char(bytes[i - 1]))
            && bytes[i..i + 8].iter().all(|b| b.is_ascii_digit())
            && bytes[i + 8] == b'-'
            && bytes[i + 9].is_ascii_digit()
            && bytes[i + 10] == b'-'
            && bytes[i + 11].is_ascii_digit()
            && bytes[i + 12].is_ascii_digit()
            && (i + 13 == bytes.len() || !is_word_char(bytes[i + 13]))
        {
            out.push(SpanMatch {
                start: i,
                end: i + 13,
                kind: "TAX",
                irreversible: false,
            });
            i += 13;
            continue;
        }

        // Hungarian TAJ number when labeled or DDD-DDD-DDD
        if redact_tax_ids
            && i + 11 <= bytes.len()
            && bytes[i..i + 3].iter().all(|b| b.is_ascii_digit())
            && bytes[i + 3] == b'-'
            && bytes[i + 4..i + 7].iter().all(|b| b.is_ascii_digit())
            && bytes[i + 7] == b'-'
            && bytes[i + 8..i + 11].iter().all(|b| b.is_ascii_digit())
            && (i == 0 || !is_word_char(bytes[i - 1]))
            && (i + 11 == bytes.len() || !is_word_char(bytes[i + 11]))
        {
            out.push(SpanMatch {
                start: i,
                end: i + 11,
                kind: "TAJ",
                irreversible: false,
            });
            i += 11;
            continue;
        }

        i += 1;
    }
}

fn find_cards(text: &str, out: &mut Vec<SpanMatch>) {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() && (i == 0 || (!bytes[i - 1].is_ascii_digit() && bytes[i - 1] != b'.' && bytes[i - 1] != b'+')) {
            let mut end = i;
            let mut digits = Vec::new();
            while end < bytes.len() {
                if bytes[end].is_ascii_digit() {
                    digits.push(bytes[end] - b'0');
                    end += 1;
                } else if (bytes[end] == b' ' || bytes[end] == b'-')
                    && end + 1 < bytes.len()
                    && bytes[end + 1].is_ascii_digit()
                {
                    end += 1;
                } else {
                    break;
                }
            }
            if (end == bytes.len() || (!bytes[end].is_ascii_digit() && !bytes[end].is_ascii_alphabetic()))
                && luhn_valid(&digits)
            {
                out.push(SpanMatch {
                    start: i,
                    end,
                    kind: "CARD",
                    irreversible: false,
                });
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn find_phones(text: &str, out: &mut Vec<SpanMatch>) {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let starts_intl = bytes[i] == b'+'
            && i + 1 < bytes.len()
            && bytes[i + 1].is_ascii_digit()
            && (i == 0 || (!bytes[i - 1].is_ascii_alphanumeric()));
        let starts_hu = i + 3 < bytes.len()
            && &bytes[i..i + 2] == b"06"
            && (bytes[i + 2] == b' ' || bytes[i + 2] == b'-' || bytes[i + 2] == b'/')
            && bytes[i + 3].is_ascii_digit()
            && (i == 0 || !is_word_char(bytes[i - 1]));

        if starts_intl || starts_hu {
            let mut end = if starts_intl { i + 1 } else { i + 2 };
            let mut digits = if starts_intl { 0usize } else { 2usize };
            while end < bytes.len() {
                if bytes[end].is_ascii_digit() {
                    digits += 1;
                    end += 1;
                } else if matches!(bytes[end], b' ' | b'-' | b'/' | b'(' | b')')
                    && end + 1 < bytes.len()
                    && (bytes[end + 1].is_ascii_digit() || bytes[end + 1] == b' ')
                {
                    end += 1;
                } else {
                    break;
                }
            }
            while end > i && matches!(bytes[end - 1], b' ' | b'-' | b'/' | b'(') {
                end -= 1;
            }
            if (8..=15).contains(&digits) {
                out.push(SpanMatch {
                    start: i,
                    end,
                    kind: "PHONE",
                    irreversible: false,
                });
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

pub fn redact_text_locally(
    input: &str,
    policy: &PiiRedactionPolicy,
    salt: &[u8; 32],
) -> PiiRedactionResult {
    let mut candidates = Vec::new();
    if policy.redact_secrets {
        find_pem_blocks(input, &mut candidates);
        find_prefix_secrets(input, &mut candidates);
    }
    if policy.redact_emails {
        find_emails(input, &mut candidates);
    }
    if policy.redact_ibans || policy.redact_tax_ids {
        find_ibans_and_tax(input, policy.redact_ibans, policy.redact_tax_ids, &mut candidates);
    }
    if policy.redact_cards {
        find_cards(input, &mut candidates);
    }
    if policy.redact_phones {
        find_phones(input, &mut candidates);
    }

    // Priority order: longer & earlier spans win; secrets precede PII on ties.
    candidates.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then_with(|| (b.end - b.start).cmp(&(a.end - a.start)))
            .then_with(|| b.irreversible.cmp(&a.irreversible))
    });

    let mut chosen: Vec<SpanMatch> = Vec::new();
    let mut cursor = 0usize;
    for m in candidates {
        if m.start >= cursor && m.end > m.start && input.is_char_boundary(m.start) && input.is_char_boundary(m.end) {
            cursor = m.end;
            chosen.push(m);
        }
    }

    let mut out = String::with_capacity(input.len());
    let mut last = 0usize;
    let mut token_map: Vec<PiiRedactionEntry> = Vec::new();
    let mut seen_tokens: HashMap<String, String> = HashMap::new();
    let mut summary_by_kind: BTreeMap<String, usize> = BTreeMap::new();
    let mut secrets_redacted_count = 0usize;
    let mut pii_tokens_count = 0usize;

    for m in chosen {
        out.push_str(&input[last..m.start]);
        let original = &input[m.start..m.end];
        *summary_by_kind.entry(m.kind.to_string()).or_insert(0) += 1;
        if m.irreversible {
            secrets_redacted_count += 1;
            out.push_str(SECRET_TOKEN);
        } else {
            pii_tokens_count += 1;
            let token = make_deterministic_token(m.kind, original, salt);
            if !seen_tokens.contains_key(&token) {
                seen_tokens.insert(token.clone(), original.to_string());
                token_map.push(PiiRedactionEntry {
                    token: token.clone(),
                    kind: m.kind.to_string(),
                    original: original.to_string(),
                });
            }
            out.push_str(&token);
        }
        last = m.end;
    }
    out.push_str(&input[last..]);

    PiiRedactionResult {
        redacted_text: out,
        token_map,
        secrets_redacted_count,
        pii_tokens_count,
        summary_by_kind,
    }
}

pub fn rehydrate_text_locally(text: &str, entries: &[PiiRedactionEntry]) -> String {
    let mut out = text.to_string();
    for entry in entries {
        if entry.token != SECRET_TOKEN && !entry.token.is_empty() {
            out = out.replace(&entry.token, &entry.original);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_secrets_irreversibly_and_rehydrates_pii_deterministically() {
        let salt = [42u8; 32];
        let sample = "\
Ügyfél: teszt.user@superskiller.hu, másodszor is teszt.user@superskiller.hu
IBAN: HU42 1177 3016 1111 1018 0000 0000
Adószám: 12345678-2-42 és EU VAT DE123456789
Tel: +36 30 555 1234
OpenAI: sk-proj-abcdefghijklmnopqrstuvwxyz123456
GitHub: ghp_1234567890abcdefghijklmnopqrstuvwx
Privát: -----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n-----END PRIVATE KEY-----";

        let res = redact_text_locally(sample, &PiiRedactionPolicy::default(), &salt);

        assert!(!res.redacted_text.contains("teszt.user@superskiller.hu"));
        assert!(!res.redacted_text.contains("HU42 1177"));
        assert!(!res.redacted_text.contains("12345678-2-42"));
        assert!(!res.redacted_text.contains("DE123456789"));
        assert!(!res.redacted_text.contains("+36 30 555 1234"));
        assert!(!res.redacted_text.contains("sk-proj-"));
        assert!(!res.redacted_text.contains("ghp_1234"));
        assert!(!res.redacted_text.contains("MIIEvQIBADANBgkqhkiG"));

        // Deterministic email token reused twice
        let email_entry = res
            .token_map
            .iter()
            .find(|e| e.kind == "EMAIL")
            .expect("email token");
        assert_eq!(res.redacted_text.matches(&email_entry.token).count(), 2);
        assert_eq!(res.secrets_redacted_count, 3);
        assert!(res.pii_tokens_count >= 5);

        // Rehydration restores PII, NEVER restores secrets
        let rehydrated = rehydrate_text_locally(&res.redacted_text, &res.token_map);
        assert!(rehydrated.contains("teszt.user@superskiller.hu"));
        assert!(rehydrated.contains("HU42 1177 3016 1111 1018 0000 0000"));
        assert!(rehydrated.contains("12345678-2-42"));
        assert!(!rehydrated.contains("sk-proj-"));
        assert!(!rehydrated.contains("MIIEvQIBADANBgkqhkiG"));
        assert!(rehydrated.contains("[[SP:SECRET:REDACTED]]"));
    }
}
