use crate::error::{Error, Result};
use base64::Engine;
use serde::Deserialize;

pub const VOLTAFLORA_ADMIN_ROLE: &str = "voltaflora:admin";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserClaims {
    pub sub: String,
    pub username: Option<String>,
    pub email: Option<String>,
    pub roles: Vec<String>,
}

impl UserClaims {
    pub fn is_admin(&self) -> bool {
        self.roles
            .iter()
            .any(|role| role.eq_ignore_ascii_case(VOLTAFLORA_ADMIN_ROLE))
    }

    pub fn role(&self) -> &'static str {
        if self.is_admin() { "admin" } else { "user" }
    }
}

#[derive(Debug, Deserialize)]
struct RawTokenClaims {
    sub: String,
    username: Option<String>,
    #[serde(rename = "cognito:username")]
    cognito_username: Option<String>,
    preferred_username: Option<String>,
    email: Option<String>,
    #[serde(default)]
    ahara_roles: Vec<String>,
}

pub fn extract_bearer(auth_header: Option<&str>) -> Result<&str> {
    let header =
        auth_header.ok_or_else(|| Error::Unauthorized("missing Authorization header".into()))?;
    header
        .strip_prefix("Bearer ")
        .or_else(|| header.strip_prefix("bearer "))
        .filter(|token| !token.is_empty())
        .ok_or_else(|| Error::Unauthorized("missing Bearer token".into()))
}

/// Decode user identity from an ALB-validated Cognito access token.
/// Cryptographic signature, issuer, expiry, and `ahara_apps` checks run in ALB `jwt-validation`.
pub fn authenticate_header(auth_header: Option<&str>) -> Result<UserClaims> {
    let token = extract_bearer(auth_header)?;
    let payload_b64 = token
        .split('.')
        .nth(1)
        .ok_or_else(|| Error::Unauthorized("malformed JWT".into()))?;
    let payload_bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_b64)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(payload_b64))
        .map_err(|_| Error::Unauthorized("invalid JWT base64 payload".into()))?;
    let raw: RawTokenClaims = serde_json::from_slice(&payload_bytes)
        .map_err(|_| Error::Unauthorized("invalid JWT claims JSON".into()))?;

    let sub = raw.sub.trim().to_owned();
    if sub.is_empty() || sub.len() > 128 {
        return Err(Error::Unauthorized("invalid JWT subject claim".into()));
    }

    let username = raw
        .preferred_username
        .or(raw.username)
        .or(raw.cognito_username)
        .filter(|s| !s.trim().is_empty());

    Ok(UserClaims {
        sub,
        username,
        email: raw.email.filter(|s| !s.trim().is_empty()),
        roles: raw.ahara_roles,
    })
}

fn sanitize_handle_candidate(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '_' {
            out.push(lower);
            prev_dash = false;
        } else if !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 32 {
            break;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

pub fn derive_base_handle(claims: &UserClaims) -> String {
    if let Some(uname) = &claims.username {
        // Avoid using raw UUID usernames as public handles when email prefix is friendlier
        let looks_uuid = uname.len() == 36 && uname.chars().filter(|&c| c == '-').count() == 4;
        if !looks_uuid {
            let clean = sanitize_handle_candidate(uname);
            if clean.len() >= 2 {
                return clean;
            }
        }
    }
    if let Some(email) = &claims.email
        && let Some((prefix, _)) = email.split_once('@')
    {
        let clean = sanitize_handle_candidate(prefix);
        if clean.len() >= 2 {
            return clean;
        }
    }
    if let Some(uname) = &claims.username {
        let clean = sanitize_handle_candidate(uname);
        if clean.len() >= 2 {
            return clean;
        }
    }
    let short: String = claims
        .sub
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(8)
        .collect();
    format!("synth-{}", short.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bearer_with_claims(claims: serde_json::Value) -> String {
        let header = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256"}"#);
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(claims.to_string());
        format!("Bearer {header}.{payload}.sig")
    }

    #[test]
    fn parses_ahara_roles_for_user_and_admin() {
        let user_tok = bearer_with_claims(json!({
            "sub": "sub-user",
            "username": "alice",
            "ahara_roles": ["sulion:admin", "voltaflora:member"]
        }));
        let user = authenticate_header(Some(&user_tok)).expect("user claims");
        assert!(!user.is_admin());
        assert_eq!(user.role(), "user");

        let admin_tok = bearer_with_claims(json!({
            "sub": "sub-admin",
            "username": "chris",
            "ahara_roles": ["sulion:admin", "voltaflora:admin"]
        }));
        let admin = authenticate_header(Some(&admin_tok)).expect("admin claims");
        assert!(admin.is_admin());
        assert_eq!(admin.role(), "admin");

        let no_roles_tok = bearer_with_claims(json!({
            "sub": "sub-plain",
            "username": "bob"
        }));
        let plain = authenticate_header(Some(&no_roles_tok)).expect("plain claims");
        assert!(!plain.is_admin());
        assert_eq!(plain.role(), "user");
    }
}
