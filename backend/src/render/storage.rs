//! Render jobs in the private bucket.
//!
//! The API writes `jobs/<id>.json`, and S3 starts the render Lambda with that
//! key. The Lambda writes `mp3/<id>.mp3` and then `mp3/<id>.json`, so a result
//! that can be read always has its audio. A lifecycle rule deletes all three.
use super::{Facts, Request, internal};
use crate::error::Result;
use reqwest::StatusCode;
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;
use uuid::Uuid;

pub(super) const LINK_SECONDS: u64 = 900;
const REQUEST: Duration = Duration::from_secs(60);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Outcome {
    Failed(String),
    Ready(Facts),
}

pub(super) struct Jobs {
    bucket: Bucket,
    credentials: Credentials,
    client: reqwest::Client,
}

fn job_key(id: Uuid) -> String {
    format!("jobs/{id}.json")
}

fn result_key(id: Uuid) -> String {
    format!("mp3/{id}.json")
}

fn audio_key(id: Uuid) -> String {
    format!("mp3/{id}.mp3")
}

impl Jobs {
    fn new(bucket: Bucket, credentials: Credentials) -> Self {
        Self {
            bucket,
            credentials,
            client: reqwest::Client::new(),
        }
    }

    pub(super) fn from_env() -> Result<Self> {
        let name = std::env::var("RENDER_BUCKET").map_err(internal)?;
        let region = std::env::var("AWS_REGION").map_err(internal)?;
        let endpoint =
            Url::parse(&format!("https://s3.{region}.amazonaws.com")).map_err(internal)?;
        let bucket =
            Bucket::new(endpoint, UrlStyle::VirtualHost, name, region).map_err(internal)?;
        let credentials =
            Credentials::from_env().ok_or_else(|| internal("missing execution role"))?;
        Ok(Self::new(bucket, credentials))
    }

    async fn put(&self, key: &str, mime: &str, bytes: Vec<u8>) -> Result<()> {
        let url = self
            .bucket
            .put_object(Some(&self.credentials), key)
            .sign(REQUEST);
        self.client
            .put(url)
            .header("content-type", mime)
            .header(
                "content-disposition",
                "attachment; filename=\"voltaflora.mp3\"",
            )
            .header("cache-control", "private, no-store")
            .body(bytes)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| internal(err.without_url()))?;
        Ok(())
    }

    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        let url = self
            .bucket
            .get_object(Some(&self.credentials), key)
            .sign(REQUEST);
        let sent = self.client.get(url).send().await;
        let response = sent.map_err(|err| internal(err.without_url()))?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let response = response
            .error_for_status()
            .map_err(|err| internal(err.without_url()))?;
        let bytes = response.bytes().await;
        Ok(Some(
            bytes.map_err(|err| internal(err.without_url()))?.to_vec(),
        ))
    }

    async fn put_json(&self, key: &str, value: &impl Serialize) -> Result<()> {
        let bytes = serde_json::to_vec(value).map_err(internal)?;
        self.put(key, "application/json", bytes).await
    }

    /// The id carries the time, so a job that never finishes can be recognized.
    pub(super) async fn submit(&self, request: &Request) -> Result<Uuid> {
        let id = Uuid::now_v7();
        self.put_json(&job_key(id), request).await?;
        Ok(id)
    }

    pub(super) async fn request(&self, id: Uuid) -> Result<Request> {
        let job = self.get(&job_key(id)).await?;
        serde_json::from_slice(&job.ok_or_else(|| internal("missing job"))?).map_err(internal)
    }

    pub(super) async fn finish(&self, id: Uuid, facts: Facts, audio: Vec<u8>) -> Result<()> {
        self.put(&audio_key(id), "audio/mpeg", audio).await?;
        self.put_json(&result_key(id), &Outcome::Ready(facts)).await
    }

    pub(super) async fn fail(&self, id: Uuid, error: String) -> Result<()> {
        self.put_json(&result_key(id), &Outcome::Failed(error))
            .await
    }

    pub(super) async fn outcome(&self, id: Uuid) -> Result<Option<Outcome>> {
        let result = self.get(&result_key(id)).await?;
        result
            .map(|bytes| serde_json::from_slice(&bytes).map_err(internal))
            .transpose()
    }

    pub(super) fn link(&self, id: Uuid) -> Url {
        self.bucket
            .get_object(Some(&self.credentials), &audio_key(id))
            .sign(Duration::from_secs(LINK_SECONDS))
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use axum::{Router, body::Bytes, extract::State, http::Uri, routing::get};
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    type Objects = Arc<Mutex<HashMap<String, Bytes>>>;

    async fn write(State(objects): State<Objects>, uri: Uri, body: Bytes) {
        objects.lock().unwrap().insert(uri.path().into(), body);
    }

    async fn read(
        State(objects): State<Objects>,
        uri: Uri,
    ) -> std::result::Result<Bytes, StatusCode> {
        let found = objects.lock().unwrap().get(uri.path()).cloned();
        found.ok_or(StatusCode::NOT_FOUND)
    }

    /// Jobs in a store that keeps objects in memory.
    pub(in crate::render) async fn local_jobs() -> Jobs {
        crate::db::install_rustls_provider();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route("/{*key}", get(read).put(write))
            .with_state(Objects::default());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let endpoint = Url::parse(&endpoint).unwrap();
        let bucket = Bucket::new(endpoint, UrlStyle::Path, "renders", "us-east-1").unwrap();
        Jobs::new(bucket, Credentials::new("key", "secret"))
    }
}
