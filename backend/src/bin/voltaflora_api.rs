use lambda_http::{Error, Request, run, service_fn};
use std::{env, sync::Arc};
use voltaflora::{
    api::{ApiState, handle_request},
    db,
    store::CatalogStore,
};

#[tokio::main]
async fn main() -> Result<(), Error> {
    db::install_rustls_provider();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .json()
        .without_time()
        .init();

    let pool = db::connect_from_env().await?;
    let origins = env::var("ALLOWED_ORIGINS").unwrap_or_else(|_| {
        "https://voltaflora.ahara.io,https://market.voltaflora.ahara.io".into()
    });
    let state = Arc::new(ApiState::new(CatalogStore::new(pool), &origins, false));

    run(service_fn(move |request: Request| {
        let state = Arc::clone(&state);
        async move { handle_request(request, &state).await }
    }))
    .await
}
