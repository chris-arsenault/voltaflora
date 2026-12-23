use axum::{
    Router,
    body::Body as AxumBody,
    extract::State,
    http::{Request as HttpRequest, Response as HttpResponse},
};
use http_body_util::BodyExt;
use lambda_http::Body as LambdaBody;
use std::{
    env,
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};
use voltaflora::{
    api::{ApiState, MAX_REQUEST_BODY_BYTES, handle_request},
    db, delay_upgrade, legacy,
    store::CatalogStore,
};

async fn proxy_to_lambda_handler(
    State(state): State<Arc<ApiState>>,
    req: HttpRequest<AxumBody>,
) -> HttpResponse<AxumBody> {
    let (parts, body) = req.into_parts();
    let collected = match body.collect().await {
        Ok(c) => c.to_bytes(),
        Err(_) => {
            return HttpResponse::builder()
                .status(400)
                .body(AxumBody::from(r#"{"error":"failed to read request body"}"#))
                .expect("400 response");
        }
    };
    if collected.len() > MAX_REQUEST_BODY_BYTES {
        return HttpResponse::builder()
            .status(413)
            .body(AxumBody::from(r#"{"error":"request body too large"}"#))
            .expect("413 response");
    }
    let lambda_body = if collected.is_empty() {
        LambdaBody::Empty
    } else {
        LambdaBody::Binary(collected.to_vec())
    };
    let lambda_req = HttpRequest::from_parts(parts, lambda_body);
    let lambda_resp = handle_request(lambda_req, &state)
        .await
        .expect("infallible handler");
    let (resp_parts, resp_body) = lambda_resp.into_parts();
    let axum_body = match resp_body {
        LambdaBody::Empty => AxumBody::empty(),
        LambdaBody::Text(text) => AxumBody::from(text),
        LambdaBody::Binary(bytes) => AxumBody::from(bytes),
    };
    HttpResponse::from_parts(resp_parts, axum_body)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    db::install_rustls_provider();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let pool = db::connect_from_env().await?;
    if env::var("VOLTAFLORA_SKIP_AUTO_MIGRATE").is_err() {
        db::ensure_local_schema(&pool).await?;
    }

    legacy::copy_components_to_documents(&pool).await?;
    delay_upgrade::upgrade_stored_delays(&pool).await?;

    let port: u16 = env::var("VOLTAFLORA_PORT")
        .unwrap_or_else(|_| "8788".into())
        .parse()?;
    let origins = env::var("ALLOWED_ORIGINS").unwrap_or_else(|_| {
        "https://voltaflora.ahara.io,https://market.voltaflora.ahara.io".into()
    });
    let api_base = env::var("API_BASE_URL").unwrap_or_else(|_| format!("http://127.0.0.1:{port}"));
    let app_base = env::var("APP_BASE_URL").unwrap_or_else(|_| "http://localhost:8000".into());
    let state = Arc::new(
        ApiState::new(CatalogStore::new(pool), &origins, true).with_urls(api_base, app_base),
    );

    let app = Router::new()
        .fallback(proxy_to_lambda_handler)
        .with_state(state);

    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(%addr, "Voltaflora local catalog API listening (localhost only)");
    axum::serve(listener, app).await?;
    Ok(())
}
