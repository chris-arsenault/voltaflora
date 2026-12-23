use crate::error::{Error, Result};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use std::time::Duration;
use url::Url;
use uuid::Uuid;

pub(super) const LINK_SECONDS: u64 = 900;

fn storage_error(error: impl std::fmt::Display) -> Error {
    Error::Internal(format!("MP3 storage: {error}"))
}

pub(super) async fn upload(bytes: Vec<u8>) -> Result<Url> {
    let name = std::env::var("RENDER_BUCKET").map_err(storage_error)?;
    let region = std::env::var("AWS_REGION").map_err(storage_error)?;
    let endpoint =
        Url::parse(&format!("https://s3.{region}.amazonaws.com")).map_err(storage_error)?;
    let bucket =
        Bucket::new(endpoint, UrlStyle::VirtualHost, name, region).map_err(storage_error)?;
    let credentials =
        Credentials::from_env().ok_or_else(|| storage_error("missing execution role"))?;
    let key = format!("mp3/{}.mp3", Uuid::new_v4());
    let put = bucket
        .put_object(Some(&credentials), &key)
        .sign(Duration::from_secs(60));
    reqwest::Client::new()
        .put(put)
        .header("content-type", "audio/mpeg")
        .header(
            "content-disposition",
            "attachment; filename=\"voltaflora.mp3\"",
        )
        .header("cache-control", "private, no-store")
        .body(bytes)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| storage_error(err.without_url()))?;
    Ok(bucket
        .get_object(Some(&credentials), &key)
        .sign(Duration::from_secs(LINK_SECONDS)))
}
