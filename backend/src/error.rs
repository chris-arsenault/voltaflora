use lambda_http::http::StatusCode;
use serde_json::{Value, json};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    BadRequest(String),
    #[error("{0}")]
    Unauthorized(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    PayloadTooLarge(String),
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("{0}")]
    Internal(String),
}

fn log_internal_failure(context: &'static str, detail: &dyn std::fmt::Display) {
    tracing::error!(error = %detail, "{context}");
}

impl Error {
    pub fn status(&self) -> StatusCode {
        match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            Self::Forbidden(_) => StatusCode::FORBIDDEN,
            Self::NotFound(_) => StatusCode::NOT_FOUND,
            Self::Conflict(_) => StatusCode::CONFLICT,
            Self::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::Database(_) | Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    pub fn to_json(&self) -> Value {
        let message = self.public_message();
        json!({ "error": message })
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::BadRequest(_) => "invalid_input",
            Self::Unauthorized(_) => "unauthorized",
            Self::Forbidden(_) => "forbidden",
            Self::NotFound(_) => "not_found",
            Self::Conflict(_) => "conflict",
            Self::PayloadTooLarge(_) => "payload_too_large",
            Self::Database(_) | Self::Internal(_) => "internal_error",
        }
    }

    pub fn next_action(&self) -> &'static str {
        match self {
            Self::BadRequest(_) => {
                "Fix the input parameters or Voltaflora agent text (call validate_document, get_guide, or get_module_reference) and retry."
            }
            Self::Unauthorized(_) => "Authenticate with a valid Ahara bearer token and retry.",
            Self::Forbidden(_) => {
                "Only the owner of a non-official item can update or delete it. Use create_item to publish your own copy."
            }
            Self::NotFound(_) => {
                "Verify the item slug, ID, or component SHA-256 with list_items or get_item."
            }
            Self::Conflict(_) => "Retry with a distinct title or inspect existing items.",
            Self::PayloadTooLarge(_) => "Reduce the request body size below 768 KiB.",
            Self::Database(_) | Self::Internal(_) => "Retry the request.",
        }
    }

    pub fn recovery_payload(&self) -> Value {
        json!({
            "code": self.code(),
            "error": self.public_message(),
            "next_action": self.next_action(),
        })
    }

    fn public_message(&self) -> String {
        match self {
            Self::Database(err) => {
                log_internal_failure("database operation failed", err);
                "internal database error".to_string()
            }
            Self::Internal(err) => {
                log_internal_failure("internal error", err);
                "internal server error".to_string()
            }
            other => other.to_string(),
        }
    }
}
