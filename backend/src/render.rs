//! Offline rendering. The catalog is read with the caller's visibility before
//! running Studio in a child process. Keep MP3 data out of the text response.
use crate::api::ApiState;
use crate::auth::UserClaims;
use crate::error::{Error, Result};
use crate::mcp::{opt_str, tool_ok};
use crate::store_documents::Document;
use crate::store_query::Viewer;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

mod storage;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    text: String,
    audition_notes: String,
    mode: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Output {
    Failed { error: String },
    Ready { seconds: f64, audio: String },
}

fn internal(error: impl std::fmt::Display) -> Error {
    Error::Internal(format!("MP3 renderer: {error}"))
}

async fn run(request: &Request, lambda: bool) -> Result<Output> {
    let (node, script) = if lambda {
        ("/opt/node", "/opt/index.mjs")
    } else {
        (
            "node",
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../frontend/dist-render/index.mjs"
            ),
        )
    };
    let mut child = Command::new(node)
        .arg(script)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(internal)?;
    let data = serde_json::to_vec(request).map_err(internal)?;
    child
        .stdin
        .take()
        .expect("piped input")
        .write_all(&data)
        .await
        .map_err(internal)?;
    let output = child.wait_with_output().await.map_err(internal)?;
    if !output.status.success() {
        return Err(internal(output.status));
    }
    serde_json::from_slice(&output.stdout).map_err(internal)
}

async fn input(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Request> {
    let mode = opt_str(args, "mode")?.unwrap_or("preview");
    if !matches!(mode, "download" | "preview") {
        return Err(Error::BadRequest("Use mode preview or download".into()));
    }
    let (doc, audition_notes) = match (opt_str(args, "agent_text")?, opt_str(args, "id_or_slug")?) {
        (Some(text), None) => (Document::checked(text)?, String::new()),
        (None, Some(slug)) => {
            state
                .store
                .document_with_audition(slug, Some(Viewer::from_claims(claims)))
                .await?
        }
        _ => {
            return Err(Error::BadRequest(
                "Supply exactly one of agent_text or id_or_slug".into(),
            ));
        }
    };
    Ok(Request {
        text: doc.text(),
        audition_notes,
        mode: mode.to_owned(),
    })
}

pub(crate) async fn call(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    // Keep the entire call inside the API timeout, including catalog reads and S3.
    timeout(Duration::from_secs(27), async {
        let request = input(args, state, claims).await?;
        let lambda = std::env::var_os("AWS_LAMBDA_FUNCTION_NAME").is_some();
        let output = run(&request, lambda).await?;
        response(output, &request.mode, lambda).await
    })
    .await
    .map_err(|_| {
        Error::BadRequest(
            "Render exceeded the request time limit. Try a shorter loop or use Studio export."
                .into(),
        )
    })?
}

async fn response(output: Output, mode: &str, lambda: bool) -> Result<Value> {
    let (seconds, audio) = match output {
        Output::Failed { error } => return Err(Error::BadRequest(error)),
        Output::Ready { seconds, audio } => (seconds, audio),
    };
    let mut metadata = json!({"mode":mode, "seconds":seconds, "mimeType":"audio/mpeg"});
    let content = if mode == "preview" {
        if audio.len() > 400_000 {
            return Err(internal("oversized inline preview"));
        }
        json!({"type":"audio", "mimeType":"audio/mpeg", "data":audio})
    } else if lambda {
        let url = storage::upload(STANDARD.decode(audio).map_err(internal)?).await?;
        metadata["downloadUrl"] = json!(url.as_str());
        metadata["expiresInSeconds"] = json!(storage::LINK_SECONDS);
        return Ok(tool_ok(metadata));
    } else {
        // Local development has no S3 bucket or load balancer response limit.
        json!({"type":"resource","resource":{"uri":"voltaflora:///render.mp3","mimeType":"audio/mpeg","blob":audio}})
    };
    let mut result = tool_ok(metadata);
    result["content"]
        .as_array_mut()
        .expect("tool content")
        .push(content);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn preview_is_inline_audio_without_an_upload_or_base64_in_the_text() {
        let output = Output::Ready {
            seconds: 1.5,
            audio: "YWJj".into(),
        };
        let result = response(output, "preview", true).await.unwrap();
        assert_eq!(
            result["content"][1],
            json!({"type":"audio", "mimeType":"audio/mpeg", "data":"YWJj"})
        );
        assert!(
            !result["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("YWJj")
        );
        assert_eq!(result["structuredContent"]["result"]["seconds"], 1.5);
        assert!(
            result["structuredContent"]["result"]
                .get("downloadUrl")
                .is_none()
        );
    }
}
