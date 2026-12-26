use anyhow::{Context, Result, bail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::signature::{self, RsaPublicKeyComponents, UnparsedPublicKey};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct JwkSet {
    pub keys: Vec<Jwk>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Jwk {
    pub kty: String,
    #[serde(default)]
    pub kid: Option<String>,
    #[serde(default)]
    pub alg: Option<String>,
    #[serde(default)]
    pub crv: Option<String>,
    #[serde(default)]
    pub n: Option<String>,
    #[serde(default)]
    pub e: Option<String>,
    #[serde(default)]
    pub x: Option<String>,
    #[serde(default)]
    pub y: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct JwtHeader {
    alg: String,
    #[serde(default)]
    kid: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum AudClaim {
    Single(String),
    Multiple(Vec<String>),
}

impl AudClaim {
    pub fn contains(&self, expected: &str) -> bool {
        match self {
            AudClaim::Single(s) => s == expected,
            AudClaim::Multiple(list) => list.iter().any(|s| s == expected),
        }
    }

    pub fn is_multiple(&self) -> bool {
        matches!(self, AudClaim::Multiple(list) if list.len() > 1)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct IdTokenClaims {
    pub iss: String,
    pub sub: String,
    pub aud: AudClaim,
    #[serde(default)]
    pub azp: Option<String>,
    pub exp: u64,
    #[serde(default)]
    pub nbf: Option<u64>,
    #[serde(default)]
    pub nonce: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub email_verified: Option<bool>,
    #[serde(default)]
    pub preferred_username: Option<String>,
    #[serde(default)]
    pub picture: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub image: Option<String>,
    #[serde(default)]
    pub photo_url: Option<String>,
    #[serde(default)]
    pub membership_tier: Option<String>,
    #[serde(default)]
    pub entitlements: Vec<String>,
    #[serde(default)]
    pub is_superadmin: bool,
}

/// Cryptographically safe SuperAdmin check.
/// Returns `true` ONLY when `email_verified == Some(true)` AND either the signed token/userinfo
/// sets `is_superadmin: true` OR the verified email case-insensitively matches `istvan.kerek@gmail.com`.
pub fn compute_verified_superadmin(
    email: Option<&str>,
    email_verified: Option<bool>,
    claim_flag: bool,
) -> bool {
    if email_verified != Some(true) {
        return false;
    }
    if claim_flag {
        return true;
    }
    email
        .map(|e| e.trim().eq_ignore_ascii_case("istvan.kerek@gmail.com"))
        .unwrap_or(false)
}

pub fn normalize_issuer(iss: &str) -> &str {
    iss.trim().trim_end_matches('/')
}

fn pad_be(bytes: &[u8], target_len: usize) -> Result<Vec<u8>> {
    if bytes.len() > target_len {
        bail!("EC JWK coordinate exceeds {target_len} bytes");
    }
    let mut out = vec![0u8; target_len];
    let offset = target_len - bytes.len();
    out[offset..].copy_from_slice(bytes);
    Ok(out)
}

fn verify_with_jwk(alg: &str, jwk: &Jwk, signing_input: &[u8], sig: &[u8]) -> Result<()> {
    match alg {
        "RS256" | "RS384" | "RS512" | "PS256" | "PS384" | "PS512" => {
            if jwk.kty != "RSA" {
                bail!("Key type mismatch for RSA algorithm");
            }
            let n = URL_SAFE_NO_PAD
                .decode(jwk.n.as_deref().context("Missing RSA JWK modulus 'n'")?)?;
            let e = URL_SAFE_NO_PAD
                .decode(jwk.e.as_deref().context("Missing RSA JWK exponent 'e'")?)?;
            let rsa_alg: &'static signature::RsaParameters = match alg {
                "RS256" => &signature::RSA_PKCS1_2048_8192_SHA256,
                "RS384" => &signature::RSA_PKCS1_2048_8192_SHA384,
                "RS512" => &signature::RSA_PKCS1_2048_8192_SHA512,
                "PS256" => &signature::RSA_PSS_2048_8192_SHA256,
                "PS384" => &signature::RSA_PSS_2048_8192_SHA384,
                "PS512" => &signature::RSA_PSS_2048_8192_SHA512,
                _ => unreachable!(),
            };
            let components = RsaPublicKeyComponents { n: &n, e: &e };
            components
                .verify(rsa_alg, signing_input, sig)
                .map_err(|_| anyhow::anyhow!("Invalid RSA signature"))
        }
        "ES256" | "ES384" => {
            if jwk.kty != "EC" {
                bail!("Key type mismatch for ECDSA algorithm");
            }
            let coord_len = if alg == "ES256" { 32 } else { 48 };
            let x_raw = URL_SAFE_NO_PAD
                .decode(jwk.x.as_deref().context("Missing EC JWK 'x'")?)?;
            let y_raw = URL_SAFE_NO_PAD
                .decode(jwk.y.as_deref().context("Missing EC JWK 'y'")?)?;
            let x = pad_be(&x_raw, coord_len)?;
            let y = pad_be(&y_raw, coord_len)?;
            let mut uncompressed = Vec::with_capacity(1 + coord_len * 2);
            uncompressed.push(0x04);
            uncompressed.extend_from_slice(&x);
            uncompressed.extend_from_slice(&y);
            let ec_alg = if alg == "ES256" {
                &signature::ECDSA_P256_SHA256_FIXED
            } else {
                &signature::ECDSA_P384_SHA384_FIXED
            };
            UnparsedPublicKey::new(ec_alg, &uncompressed)
                .verify(signing_input, sig)
                .map_err(|_| anyhow::anyhow!("Invalid ECDSA signature"))
        }
        "EdDSA" => {
            if jwk.kty != "OKP" || jwk.crv.as_deref() != Some("Ed25519") {
                bail!("Unsupported EdDSA JWK curve/type");
            }
            let x = URL_SAFE_NO_PAD
                .decode(jwk.x.as_deref().context("Missing OKP JWK 'x'")?)?;
            UnparsedPublicKey::new(&signature::ED25519, &x)
                .verify(signing_input, sig)
                .map_err(|_| anyhow::anyhow!("Invalid Ed25519 signature"))
        }
        other => bail!("Unsupported JWT signing algorithm: {other}"),
    }
}

pub enum JwtVerificationError {
    MissingKeyId(String),
    Other(anyhow::Error),
}

impl From<anyhow::Error> for JwtVerificationError {
    fn from(value: anyhow::Error) -> Self {
        Self::Other(value)
    }
}

pub fn verify_id_token(
    id_token: &str,
    jwks: &JwkSet,
    expected_issuer: &str,
    expected_client_id: &str,
    expected_nonce: Option<&str>,
    now_secs: u64,
) -> std::result::Result<IdTokenClaims, JwtVerificationError> {
    let mut parts = id_token.split('.');
    let header_b64 = parts
        .next()
        .context("Invalid JWT: missing header segment")?;
    let payload_b64 = parts
        .next()
        .context("Invalid JWT: missing payload segment")?;
    let sig_b64 = parts
        .next()
        .context("Invalid JWT: missing signature segment")?;
    if parts.next().is_some() {
        return Err(anyhow::anyhow!("Invalid JWT: extra segments").into());
    }

    let header_bytes = URL_SAFE_NO_PAD
        .decode(header_b64)
        .context("Invalid JWT header base64url")?;
    let header: JwtHeader =
        serde_json::from_slice(&header_bytes).context("Invalid JWT header JSON")?;

    if header.alg.eq_ignore_ascii_case("none") || header.alg.starts_with("HS") {
        return Err(
            anyhow::anyhow!("Disallowed JWT algorithm '{}'", header.alg).into(),
        );
    }

    let sig = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .context("Invalid JWT signature base64url")?;
    let signing_input = format!("{header_b64}.{payload_b64}");

    let candidates: Vec<&Jwk> = if let Some(ref kid) = header.kid {
        let matched: Vec<&Jwk> = jwks
            .keys
            .iter()
            .filter(|k| k.kid.as_deref() == Some(kid.as_str()))
            .collect();
        if matched.is_empty() {
            return Err(JwtVerificationError::MissingKeyId(kid.clone()));
        }
        matched
    } else {
        if jwks.keys.is_empty() {
            return Err(JwtVerificationError::MissingKeyId(String::new()));
        }
        jwks.keys
            .iter()
            .filter(|k| {
                k.alg
                    .as_deref()
                    .map(|a| a == header.alg)
                    .unwrap_or(true)
            })
            .collect()
    };

    let mut verified = false;
    let mut last_err = None;
    for jwk in candidates {
        match verify_with_jwk(&header.alg, jwk, signing_input.as_bytes(), &sig) {
            Ok(()) => {
                verified = true;
                break;
            }
            Err(e) => last_err = Some(e),
        }
    }

    if !verified {
        return Err(last_err
            .unwrap_or_else(|| anyhow::anyhow!("No matching JWK verified ID token signature"))
            .into());
    }

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .context("Invalid JWT payload base64url")?;
    let claims: IdTokenClaims =
        serde_json::from_slice(&payload_bytes).context("Invalid ID token claims JSON")?;

    if normalize_issuer(&claims.iss) != normalize_issuer(expected_issuer) {
        return Err(anyhow::anyhow!(
            "ID token issuer mismatch: got '{}', expected '{}'",
            claims.iss,
            expected_issuer
        )
        .into());
    }

    if !claims.aud.contains(expected_client_id) {
        return Err(anyhow::anyhow!(
            "ID token audience does not include client_id '{}'",
            expected_client_id
        )
        .into());
    }

    if claims.aud.is_multiple() && claims.azp.as_deref() != Some(expected_client_id) {
        return Err(anyhow::anyhow!(
            "ID token has multiple audiences and azp does not match '{}'",
            expected_client_id
        )
        .into());
    }

    if let Some(expected_n) = expected_nonce
        && claims.nonce.as_deref() != Some(expected_n)
    {
        return Err(anyhow::anyhow!("ID token nonce mismatch").into());
    }

    const CLOCK_SKEW_SECS: u64 = 60;
    if claims.exp.saturating_add(CLOCK_SKEW_SECS) < now_secs {
        return Err(anyhow::anyhow!("ID token is expired").into());
    }
    if let Some(nbf) = claims.nbf
        && nbf > now_secs.saturating_add(CLOCK_SKEW_SECS)
    {
        return Err(anyhow::anyhow!("ID token is not active yet (nbf)").into());
    }

    Ok(claims)
}
