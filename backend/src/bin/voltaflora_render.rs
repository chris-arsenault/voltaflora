//! Renders MP3 downloads. S3 starts it when the API stores a job.
use lambda_http::{
    Error,
    lambda_runtime::{LambdaEvent, run, service_fn},
};
use serde_json::Value;
use voltaflora::{db, render};

#[tokio::main]
async fn main() -> Result<(), Error> {
    db::install_rustls_provider();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .json()
        .without_time()
        .init();
    run(service_fn(async |event: LambdaEvent<Value>| {
        render::work(&event.payload).await.map_err(Error::from)
    }))
    .await
}
