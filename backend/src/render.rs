//! Offline rendering. The catalog is read with the caller's visibility before
//! running Studio in a child process. Keep MP3 data out of the text response.
//!
//! A preview renders inside the request. A download can take longer than the
//! song itself, so it is a job for the render Lambda, and the request waits for
//! it only briefly.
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
use storage::{Jobs, Outcome};
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    time::{Instant, sleep, timeout},
};
use uuid::Uuid;

mod storage;

/// Time for one request, within the 30 seconds of the API Lambda.
const REQUEST_TIME: Duration = Duration::from_secs(27);
/// How long a request waits for a job before handing back its id.
const JOB_WAIT: Duration = Duration::from_secs(20);
/// Time for one job, within the 15 minutes of the render Lambda.
const JOB_TIME: Duration = Duration::from_secs(14 * 60);
/// S3 starts a failed job up to three times, minutes apart.
const JOB_ABANDONED: chrono::TimeDelta = chrono::TimeDelta::minutes(50);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    text: String,
    audition_notes: String,
    mode: String,
    normalize: bool,
}

/// What the renderer reports besides the audio.
#[derive(Serialize, Deserialize)]
struct Facts {
    seconds: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    loudness: Option<Value>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Output {
    Failed {
        error: String,
    },
    Ready {
        #[serde(flatten)]
        facts: Facts,
        audio: String,
    },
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
    let normalize = match args.get("normalize") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(normalize)) => *normalize,
        Some(_) => return Err(Error::BadRequest("normalize must be true or false".into())),
    };
    if normalize && mode == "preview" {
        return Err(Error::BadRequest(
            "Only a download can be normalized, because the gain depends on the whole piece".into(),
        ));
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
        normalize,
    })
}

fn job_id(args: &Map<String, Value>) -> Result<Option<Uuid>> {
    let Some(text) = opt_str(args, "render_id")? else {
        return Ok(None);
    };
    if args.len() > 1 {
        return Err(Error::BadRequest("Supply render_id on its own".into()));
    }
    let id = Uuid::parse_str(text).ok();
    id.filter(|id| started(*id).is_some())
        .map(Some)
        .ok_or_else(|| Error::BadRequest("Unknown render_id".into()))
}

fn started(id: Uuid) -> Option<chrono::DateTime<chrono::Utc>> {
    let (seconds, nanos) = id.get_timestamp()?.to_unix();
    chrono::DateTime::from_timestamp(seconds.try_into().ok()?, nanos)
}

pub(crate) async fn call(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    // Keep the entire call inside the API timeout, including catalog reads and S3.
    timeout(REQUEST_TIME, async {
        let lambda = std::env::var_os("AWS_LAMBDA_FUNCTION_NAME").is_some();
        let wait = Instant::now() + JOB_WAIT;
        if let Some(id) = job_id(args)? {
            return wait_for(&Jobs::from_env()?, id, wait).await;
        }
        let request = input(args, state, claims).await?;
        if lambda && request.mode == "download" {
            let jobs = Jobs::from_env()?;
            let id = jobs.submit(&request).await?;
            return wait_for(&jobs, id, wait).await;
        }
        response(run(&request, lambda).await?, &request.mode)
    })
    .await
    .map_err(|_| Error::BadRequest("Render exceeded the request time limit".into()))?
}

async fn wait_for(jobs: &Jobs, id: Uuid, until: Instant) -> Result<Value> {
    loop {
        match jobs.outcome(id).await? {
            Some(Outcome::Failed(error)) => return Err(Error::BadRequest(error)),
            Some(Outcome::Ready(facts)) => {
                let mut metadata = described(&facts, "download");
                metadata["status"] = json!("ready");
                metadata["downloadUrl"] = json!(jobs.link(id).as_str());
                metadata["expiresInSeconds"] = json!(storage::LINK_SECONDS);
                metadata["renderId"] = json!(id);
                return Ok(tool_ok(metadata));
            }
            None => {}
        }
        if started(id).is_some_and(|at| chrono::Utc::now() - at > JOB_ABANDONED) {
            return Err(Error::BadRequest(
                "This render did not finish or has been deleted. Start it again.".into(),
            ));
        }
        if Instant::now() >= until {
            return Ok(tool_ok(json!({
                "mode": "download",
                "status": "rendering",
                "renderId": id,
                "next": "Call render_mp3 again with only this render_id. It waits up to 20 seconds each time.",
            })));
        }
        sleep(Duration::from_secs(1)).await;
    }
}

fn described(facts: &Facts, mode: &str) -> Value {
    let mut metadata = json!({"mode":mode, "seconds":facts.seconds, "mimeType":"audio/mpeg"});
    if let Some(loudness) = &facts.loudness {
        metadata["loudness"] = loudness.clone();
    }
    metadata
}

fn response(output: Output, mode: &str) -> Result<Value> {
    let (facts, audio) = match output {
        Output::Failed { error } => return Err(Error::BadRequest(error)),
        Output::Ready { facts, audio } => (facts, audio),
    };
    let content = if mode == "preview" {
        if audio.len() > 400_000 {
            return Err(internal("oversized inline preview"));
        }
        json!({"type":"audio", "mimeType":"audio/mpeg", "data":audio})
    } else {
        // Local development has no S3 bucket or load balancer response limit.
        json!({"type":"resource","resource":{"uri":"voltaflora:///render.mp3","mimeType":"audio/mpeg","blob":audio}})
    };
    let mut result = tool_ok(described(&facts, mode));
    result["content"]
        .as_array_mut()
        .expect("tool content")
        .push(content);
    Ok(result)
}

/// Runs the jobs that an S3 notification names.
pub async fn work(event: &Value) -> Result<()> {
    let jobs = Jobs::from_env()?;
    for id in jobs_in(event) {
        let request = jobs.request(id).await?;
        let output = timeout(JOB_TIME, run(&request, true)).await;
        store(
            &jobs,
            id,
            output.unwrap_or_else(|_| Err(internal("out of time"))),
        )
        .await?;
    }
    Ok(())
}

fn jobs_in(event: &Value) -> Vec<Uuid> {
    let records = event["Records"].as_array().into_iter().flatten();
    records
        .filter_map(|record| record["s3"]["object"]["key"].as_str())
        .filter_map(|key| key.strip_prefix("jobs/")?.strip_suffix(".json"))
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect()
}

async fn store(jobs: &Jobs, id: Uuid, output: Result<Output>) -> Result<()> {
    match output {
        Ok(Output::Ready { facts, audio }) => {
            let audio = STANDARD.decode(audio).map_err(internal)?;
            jobs.finish(id, facts, audio).await
        }
        Ok(Output::Failed { error }) => jobs.fail(id, error).await,
        Err(err) => {
            tracing::error!(%id, %err, "render failed");
            let message = "The render failed. Try a shorter loop or use Studio export.";
            jobs.fail(id, message.into()).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> Facts {
        Facts {
            seconds: 1.5,
            loudness: None,
        }
    }

    #[test]
    fn preview_is_inline_audio_without_an_upload_or_base64_in_the_text() {
        let output = Output::Ready {
            facts: facts(),
            audio: "YWJj".into(),
        };
        let result = response(output, "preview").unwrap();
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

    #[tokio::test]
    async fn a_download_is_a_job_that_can_be_picked_up_later() {
        let jobs = storage::tests::local_jobs().await;
        let request = Request {
            text: "Voltaflora".into(),
            audition_notes: String::new(),
            mode: "download".into(),
            normalize: true,
        };
        let id = jobs.submit(&request).await.unwrap();
        let waiting = wait_for(&jobs, id, Instant::now()).await.unwrap();
        let waiting = &waiting["structuredContent"]["result"];
        assert_eq!(waiting["status"], "rendering");
        assert_eq!(waiting["renderId"], json!(id));

        let event = json!({"Records":[{"s3":{"object":{"key":format!("jobs/{id}.json")}}}]});
        assert_eq!(jobs_in(&event), [id]);
        assert!(jobs.request(id).await.unwrap().normalize);
        let mut facts = facts();
        facts.loudness = Some(json!({"lufs":-14.0}));
        let output = Output::Ready {
            facts,
            audio: "YWJj".into(),
        };
        store(&jobs, id, Ok(output)).await.unwrap();

        let ready = wait_for(&jobs, id, Instant::now()).await.unwrap();
        let ready = &ready["structuredContent"]["result"];
        assert_eq!(ready["status"], "ready");
        assert_eq!(ready["loudness"]["lufs"], -14.0);
        let link = ready["downloadUrl"].as_str().unwrap();
        let audio = reqwest::get(link).await.unwrap().bytes().await.unwrap();
        assert_eq!(audio.as_ref(), b"abc");

        let broken = jobs.submit(&request).await.unwrap();
        store(&jobs, broken, Err(internal("out of time")))
            .await
            .unwrap();
        let error = wait_for(&jobs, broken, Instant::now()).await.unwrap_err();
        assert!(error.to_string().contains("shorter loop"), "{error}");
    }

    #[test]
    fn a_render_id_stands_alone_and_carries_its_time() {
        let args = |value: Value| value.as_object().unwrap().clone();
        let id = Uuid::now_v7();
        assert_eq!(job_id(&args(json!({"render_id":id}))).unwrap(), Some(id));
        assert!(job_id(&args(json!({"render_id":id, "mode":"download"}))).is_err());
        assert!(job_id(&args(json!({"render_id":Uuid::new_v4()}))).is_err());
        assert_eq!(job_id(&args(json!({}))).unwrap(), None);
    }
}
