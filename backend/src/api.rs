use crate::auth::{self, UserClaims};
use crate::error::{Error, Result};
use crate::legacy;
use crate::mcp::{self, MCP_PROTOCOL_VERSION, McpHttpReply};
use crate::models::{
    CatalogListQuery, CreateCategoryRequest, CreateItemRequest, CreateModuleCategoryRequest,
    CreateModuleTagRequest, CreateTagRequest, UpdateCategoryRequest, UpdateItemRequest,
    UpdateModuleCategoryRequest, UpdateModuleMetaRequest, UpdateModuleTagRequest, UpdateTagRequest,
};
use crate::store::CatalogStore;
use crate::store_documents::Document;
use crate::store_query::Viewer;
use flate2::{Compression, write::GzEncoder};
use lambda_http::{
    Body, Request, RequestExt, Response,
    http::{HeaderMap, HeaderValue, StatusCode},
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::io::Write;

pub const MAX_REQUEST_BODY_BYTES: usize = 768 * 1024;

#[derive(Clone)]
pub struct ApiState {
    pub store: CatalogStore,
    pub allowed_origins: Vec<String>,
    pub allow_localhost: bool,
    pub api_base_url: String,
    pub app_base_url: String,
}

impl ApiState {
    pub fn new(store: CatalogStore, origins_csv: &str, allow_localhost: bool) -> Self {
        let allowed_origins: Vec<String> = origins_csv
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        let app_base_url = allowed_origins
            .first()
            .cloned()
            .unwrap_or_else(|| "https://voltaflora.ahara.io".to_owned());
        Self {
            store,
            allowed_origins,
            allow_localhost,
            api_base_url: "https://api.voltaflora.ahara.io".to_owned(),
            app_base_url,
        }
    }

    pub fn with_urls(
        mut self,
        api_base_url: impl Into<String>,
        app_base_url: impl Into<String>,
    ) -> Self {
        self.api_base_url = api_base_url.into().trim_end_matches('/').to_owned();
        self.app_base_url = app_base_url.into().trim_end_matches('/').to_owned();
        self
    }

    pub fn resolve_cors_origin(&self, headers: &HeaderMap) -> String {
        if let Some(matched) = self.match_allowed_origin(headers) {
            return matched;
        }
        self.allowed_origins
            .first()
            .cloned()
            .unwrap_or_else(|| "https://voltaflora.ahara.io".to_owned())
    }

    pub fn resolve_public_cors_origin(&self, headers: &HeaderMap) -> String {
        self.match_allowed_origin(headers)
            .unwrap_or_else(|| "*".to_owned())
    }

    fn match_allowed_origin(&self, headers: &HeaderMap) -> Option<String> {
        let req_origin = headers.get("origin").and_then(|v| v.to_str().ok())?;
        if self.allowed_origins.iter().any(|o| o == req_origin) {
            return Some(req_origin.to_owned());
        }
        (self.allow_localhost && is_localhost_origin(req_origin)).then(|| req_origin.to_owned())
    }
}

fn is_localhost_origin(origin: &str) -> bool {
    url::Url::parse(origin)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|h| matches!(h.as_str(), "localhost" | "127.0.0.1"))
}

fn cors_builder(status: StatusCode, origin: &str) -> lambda_http::http::response::Builder {
    Response::builder()
        .status(status)
        .header("access-control-allow-origin", origin)
        .header("access-control-allow-headers", "authorization,content-type")
        .header(
            "access-control-allow-methods",
            "GET,POST,PUT,DELETE,HEAD,OPTIONS",
        )
        .header("access-control-max-age", "86400")
        .header("vary", "Origin")
}

fn json_response<T: Serialize>(
    status: StatusCode,
    origin: &str,
    cache_control: &str,
    payload: &T,
    head_only: bool,
) -> Response<Body> {
    let body = if head_only {
        Body::Empty
    } else {
        Body::Text(serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_owned()))
    };
    cors_builder(status, origin)
        .header("content-type", "application/json; charset=utf-8")
        .header("cache-control", cache_control)
        .body(body)
        .expect("valid HTTP JSON response")
}

fn empty_response(status: StatusCode, origin: &str) -> Response<Body> {
    cors_builder(status, origin)
        .body(Body::Empty)
        .expect("valid empty HTTP response")
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get_all("accept-encoding")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(','))
        .any(|entry| {
            let mut parts = entry.split(';');
            let encoding = parts.next().unwrap_or_default().trim();
            encoding.eq_ignore_ascii_case("gzip")
                && parts.all(|param| {
                    param.split_once('=').is_some_and(|(key, value)| {
                        key.trim().eq_ignore_ascii_case("q")
                            && value.trim().parse::<f32>().is_ok_and(|q| q > 0.0)
                    })
                })
        })
}

pub fn gzip_text(text: &str) -> Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(text.as_bytes())
        .and_then(|()| encoder.finish())
        .map_err(|e| Error::Internal(format!("gzip failed: {e}")))
}

fn data_response(
    req: &Request,
    origin: &str,
    cache_control: &str,
    list: &impl Serialize,
    head_only: bool,
) -> Result<Response<Body>> {
    let mut response = json_response(StatusCode::OK, origin, cache_control, list, head_only);
    response
        .headers_mut()
        .insert("vary", HeaderValue::from_static("Origin, Accept-Encoding"));
    if let Body::Text(text) = response.body()
        && accepts_gzip(req.headers())
    {
        let bytes = gzip_text(text)?;
        *response.body_mut() = Body::Binary(bytes);
        response
            .headers_mut()
            .insert("content-encoding", HeaderValue::from_static("gzip"));
    }
    Ok(response)
}

fn error_response(err: &Error, origin: &str) -> Response<Body> {
    json_response(err.status(), origin, "no-store", &err.to_json(), false)
}

fn parse_body<T: DeserializeOwned>(body: &Body) -> Result<T> {
    let bytes = match body {
        Body::Empty => &[][..],
        Body::Text(t) => t.as_bytes(),
        Body::Binary(b) => b.as_slice(),
    };
    if bytes.len() > MAX_REQUEST_BODY_BYTES {
        return Err(Error::PayloadTooLarge(format!(
            "request body exceeds {MAX_REQUEST_BODY_BYTES} byte limit"
        )));
    }
    serde_json::from_slice(bytes).map_err(|e| Error::BadRequest(format!("invalid JSON body: {e}")))
}

fn require_claims(req: &Request) -> Result<UserClaims> {
    let header = req
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok());
    auth::authenticate_header(header)
}

fn decode_percent(raw: &str) -> String {
    url::form_urlencoded::parse(format!("v={raw}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| raw.to_owned())
}

fn collect_query_pairs(req: &Request) -> Vec<(String, String)> {
    if let Some(raw_q) = req.uri().query()
        && !raw_q.is_empty()
    {
        return url::form_urlencoded::parse(raw_q.as_bytes())
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
    }
    let map = req.query_string_parameters();
    let mut pairs = Vec::new();
    for key in [
        "q",
        "kind",
        "category",
        "tag",
        "module",
        "generator",
        "control",
        "hasControl",
        "isTutorial",
        "includeTutorials",
        "moduleCategory",
        "moduleTag",
        "bank",
        "author",
        "scope",
        "sort",
        "limit",
        "offset",
        "reassignTo",
    ] {
        if let Some(values) = map.all(key) {
            for val in values {
                pairs.push((key.to_owned(), decode_percent(val)));
            }
        }
    }
    pairs
}

fn parse_list_query(req: &Request, default_scope: &str) -> CatalogListQuery {
    let mut q = CatalogListQuery {
        sort: "featured".to_owned(),
        limit: 48,
        offset: 0,
        scope: Some(default_scope.to_owned()),
        ..Default::default()
    };
    for (key, val) in collect_query_pairs(req) {
        apply_query_param(&mut q, &key, &val);
    }
    q
}

fn apply_query_param(q: &mut CatalogListQuery, key: &str, val: &str) {
    match key {
        "q" => q.q = Some(val.to_owned()),
        "kind" => q.kind = Some(val.to_owned()),
        "category" => q.category = Some(val.to_owned()),
        "tag" => q.tags.push(val.to_owned()),
        "module" => q.modules.push(val.to_owned()),
        "generator" => q.generators.push(val.to_owned()),
        "control" => q.controls.push(val.to_owned()),
        "hasControl" => q.has_control = parse_opt_bool(val),
        "isTutorial" => q.is_tutorial = parse_opt_bool(val),
        "includeTutorials" => q.include_tutorials = parse_opt_bool(val),
        "tutorialWorkspace" => q.tutorial_workspace = Some(val.to_owned()),
        "moduleCategory" => q.module_category = Some(val.to_owned()),
        "moduleTag" => q.module_tag = Some(val.to_owned()),
        "bank" => q.bank = Some(val.to_owned()),
        "author" => q.author = Some(val.to_owned()),
        "scope" if !val.trim().is_empty() => q.scope = Some(val.to_owned()),
        "sort" if !val.trim().is_empty() => q.sort = val.to_owned(),
        "limit" => {
            if let Ok(n) = val.parse::<i64>() {
                q.limit = n.clamp(1, 100);
            }
        }
        "offset" => {
            if let Ok(n) = val.parse::<i64>() {
                q.offset = n.max(0);
            }
        }
        _ => {}
    }
}

fn parse_opt_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

async fn route_public_api(
    req: &Request,
    state: &ApiState,
    origin: &str,
    head_only: bool,
) -> Result<Response<Body>> {
    let path = req.uri().path().trim_end_matches('/');
    if path == "/api/public/categories" {
        let kind = collect_query_pairs(req)
            .into_iter()
            .find(|(k, _)| k == "kind")
            .map(|(_, v)| v);
        let categories = state.store.list_categories(kind.as_deref()).await?;
        return Ok(json_response(
            StatusCode::OK,
            origin,
            "public, max-age=15",
            &json!({ "categories": categories }),
            head_only,
        ));
    }
    if path == "/api/public/tags" {
        let tags = state.store.list_tags().await?;
        return Ok(json_response(
            StatusCode::OK,
            origin,
            "public, max-age=15",
            &json!({ "tags": tags }),
            head_only,
        ));
    }
    if path == "/api/public/modules" {
        let catalog = state.store.list_modules_catalog().await?;
        return Ok(json_response(
            StatusCode::OK,
            origin,
            "public, max-age=15",
            &catalog,
            head_only,
        ));
    }
    if path == "/api/public/items" {
        let query = parse_list_query(req, "all");
        let list = state.store.list_items(&query, None).await?;
        return data_response(req, origin, "public, max-age=15", &list, head_only);
    }
    if let Some(rest) = path.strip_prefix("/api/public/items/") {
        if let Some(slug) = rest.strip_suffix("/document") {
            let text = state
                .store
                .get_document_text(
                    &decode_percent(slug),
                    query_param(req, "part").as_deref(),
                    None,
                )
                .await?;
            return data_response(req, origin, "public, max-age=15", &text, head_only);
        }
        if let Some(slug) = rest.strip_suffix("/bundle") {
            let doc = state
                .store
                .get_document(&decode_percent(slug), None)
                .await?;
            let bundle = legacy::bundle_of(&doc)?;
            return Ok(json_response(
                StatusCode::OK,
                origin,
                "public, max-age=60",
                &bundle,
                head_only,
            ));
        }
        if !rest.contains('/') {
            let detail = state
                .store
                .get_item_detail(&decode_percent(rest), None)
                .await?;
            return Ok(json_response(
                StatusCode::OK,
                origin,
                "public, max-age=15",
                &detail,
                head_only,
            ));
        }
    }
    if let Some(rest) = path.strip_prefix("/api/public/components/")
        && let Some(sha) = rest.strip_suffix("/bundle")
        && !sha.contains('/')
    {
        let bundle = legacy::pinned_bundle(&state.store.pool, sha).await?;
        return Ok(json_response(
            StatusCode::OK,
            origin,
            "public, max-age=31536000, immutable",
            &bundle,
            head_only,
        ));
    }
    Err(Error::NotFound(format!("unknown public route {path}")))
}

async fn route_authenticated_get(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    origin: &str,
    head_only: bool,
) -> Result<Response<Body>> {
    let path = req.uri().path().trim_end_matches('/');
    if path == "/api/me" {
        let user = state.store.upsert_user(claims).await?;
        return Ok(json_response(
            StatusCode::OK,
            origin,
            "private, no-store",
            &json!({ "user": user }),
            head_only,
        ));
    }
    if path == "/api/items" {
        let mut query = parse_list_query(req, "all_accessible");
        if query.scope.as_deref() == Some("all") {
            query.scope = Some("all_accessible".to_owned());
        }
        let list = state
            .store
            .list_items(&query, Some(Viewer::from_claims(claims)))
            .await?;
        return data_response(req, origin, "private, no-store", &list, head_only);
    }
    if let Some(rest) = path.strip_prefix("/api/items/") {
        if let Some(slug) = rest.strip_suffix("/document") {
            let text = state
                .store
                .get_document_text(
                    &decode_percent(slug),
                    query_param(req, "part").as_deref(),
                    Some(Viewer::from_claims(claims)),
                )
                .await?;
            return data_response(req, origin, "private, no-store", &text, head_only);
        }
        if !rest.contains('/') {
            let detail = state
                .store
                .get_item_detail(&decode_percent(rest), Some(Viewer::from_claims(claims)))
                .await?;
            return Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &detail,
                head_only,
            ));
        }
    }
    Err(Error::NotFound(format!("unknown route GET {path}")))
}

async fn route_authenticated_mutation(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    origin: &str,
) -> Result<Response<Body>> {
    let method = req.method().as_str();
    let path = req.uri().path().trim_end_matches('/');

    if method == "POST" && path == "/api/items" {
        let body: CreateItemRequest = parse_body(req.body())?;
        let doc = Document::from_studio(&body.agent_text)?;
        let created = state.store.create_item(claims, body, doc).await?;
        return Ok(json_response(
            StatusCode::CREATED,
            origin,
            "private, no-store",
            &created,
            false,
        ));
    }
    if path.starts_with("/api/admin/") {
        return route_admin_mutation(req, state, claims, origin).await;
    }
    if let Some(rest) = path.strip_prefix("/api/items/") {
        if let Some(id) = rest.strip_suffix("/star")
            && !id.contains('/')
        {
            return handle_star_mutation(method, state, claims, &decode_percent(id), origin).await;
        }
        if !rest.contains('/') {
            let id = decode_percent(rest);
            if method == "PUT" {
                let body: UpdateItemRequest = parse_body(req.body())?;
                let doc = body
                    .agent_text
                    .as_deref()
                    .map(Document::from_studio)
                    .transpose()?;
                let updated = state.store.update_item(claims, &id, body, doc).await?;
                return Ok(json_response(
                    StatusCode::OK,
                    origin,
                    "private, no-store",
                    &updated,
                    false,
                ));
            }
            if method == "DELETE" {
                state.store.delete_item(claims, &id).await?;
                return Ok(empty_response(StatusCode::NO_CONTENT, origin));
            }
        }
    }
    Err(Error::NotFound(format!("unknown route {method} {path}")))
}

fn query_param(req: &Request, name: &str) -> Option<String> {
    collect_query_pairs(req)
        .into_iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v)
}

async fn route_admin_mutation(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    origin: &str,
) -> Result<Response<Body>> {
    let method = req.method().as_str();
    let path = req.uri().path().trim_end_matches('/');
    if path == "/api/admin/categories" && method == "POST" {
        let body: CreateCategoryRequest = parse_body(req.body())?;
        let created = state.store.create_category(claims, body).await?;
        return Ok(json_response(
            StatusCode::CREATED,
            origin,
            "private, no-store",
            &created,
            false,
        ));
    }
    if let Some(id) = path
        .strip_prefix("/api/admin/categories/")
        .filter(|s| !s.contains('/'))
    {
        return route_admin_category_mutation(req, state, claims, &decode_percent(id), origin)
            .await;
    }
    if path == "/api/admin/tags" && method == "POST" {
        let body: CreateTagRequest = parse_body(req.body())?;
        let created = state.store.create_tag(claims, body).await?;
        return Ok(json_response(
            StatusCode::CREATED,
            origin,
            "private, no-store",
            &created,
            false,
        ));
    }
    if let Some(id) = path
        .strip_prefix("/api/admin/tags/")
        .filter(|s| !s.contains('/'))
    {
        return route_admin_tag_mutation(req, state, claims, &decode_percent(id), origin).await;
    }
    route_admin_module_mutation(req, state, claims, origin).await
}

async fn route_admin_module_mutation(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    origin: &str,
) -> Result<Response<Body>> {
    let method = req.method().as_str();
    let path = req.uri().path().trim_end_matches('/');
    if path == "/api/admin/module-categories" && method == "POST" {
        let body: CreateModuleCategoryRequest = parse_body(req.body())?;
        let created = state.store.create_module_category(claims, body).await?;
        return Ok(json_response(
            StatusCode::CREATED,
            origin,
            "private, no-store",
            &created,
            false,
        ));
    }
    if let Some(id) = path
        .strip_prefix("/api/admin/module-categories/")
        .filter(|s| !s.contains('/'))
    {
        return route_admin_module_category_item(req, state, claims, &decode_percent(id), origin)
            .await;
    }
    if path == "/api/admin/module-tags" && method == "POST" {
        let body: CreateModuleTagRequest = parse_body(req.body())?;
        let created = state.store.create_module_tag(claims, body).await?;
        return Ok(json_response(
            StatusCode::CREATED,
            origin,
            "private, no-store",
            &created,
            false,
        ));
    }
    if let Some(id) = path
        .strip_prefix("/api/admin/module-tags/")
        .filter(|s| !s.contains('/'))
    {
        return route_admin_module_tag_item(req, state, claims, &decode_percent(id), origin).await;
    }
    if let Some(slug) = path
        .strip_prefix("/api/admin/modules/")
        .filter(|s| !s.contains('/'))
        && method == "PUT"
    {
        let body: UpdateModuleMetaRequest = parse_body(req.body())?;
        let updated = state
            .store
            .update_module_meta(claims, &decode_percent(slug), body)
            .await?;
        return Ok(json_response(
            StatusCode::OK,
            origin,
            "private, no-store",
            &updated,
            false,
        ));
    }
    Err(Error::NotFound(format!("unknown route {method} {path}")))
}

async fn route_admin_tag_mutation(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    id: &str,
    origin: &str,
) -> Result<Response<Body>> {
    match req.method().as_str() {
        "PUT" => {
            let body: UpdateTagRequest = parse_body(req.body())?;
            let updated = state.store.update_tag(claims, id, body).await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &updated,
                false,
            ))
        }
        "DELETE" => {
            let moved = state
                .store
                .delete_tag(claims, id, query_param(req, "reassignTo").as_deref())
                .await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &json!({ "deleted": true, "reassignedCount": moved }),
                false,
            ))
        }
        other => Err(Error::NotFound(format!(
            "unknown route {other} /api/admin/tags/{id}"
        ))),
    }
}

async fn route_admin_module_category_item(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    id: &str,
    origin: &str,
) -> Result<Response<Body>> {
    match req.method().as_str() {
        "PUT" => {
            let body: UpdateModuleCategoryRequest = parse_body(req.body())?;
            let updated = state.store.update_module_category(claims, id, body).await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &updated,
                false,
            ))
        }
        "DELETE" => {
            let moved = state
                .store
                .delete_module_category(claims, id, query_param(req, "reassignTo").as_deref())
                .await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &json!({ "deleted": true, "reassignedCount": moved }),
                false,
            ))
        }
        other => Err(Error::NotFound(format!(
            "unknown route {other} /api/admin/module-categories/{id}"
        ))),
    }
}

async fn route_admin_module_tag_item(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    id: &str,
    origin: &str,
) -> Result<Response<Body>> {
    match req.method().as_str() {
        "PUT" => {
            let body: UpdateModuleTagRequest = parse_body(req.body())?;
            let updated = state.store.update_module_tag(claims, id, body).await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &updated,
                false,
            ))
        }
        "DELETE" => {
            let moved = state
                .store
                .delete_module_tag(claims, id, query_param(req, "reassignTo").as_deref())
                .await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &json!({ "deleted": true, "reassignedCount": moved }),
                false,
            ))
        }
        other => Err(Error::NotFound(format!(
            "unknown route {other} /api/admin/module-tags/{id}"
        ))),
    }
}

async fn route_admin_category_mutation(
    req: &Request,
    state: &ApiState,
    claims: &UserClaims,
    id: &str,
    origin: &str,
) -> Result<Response<Body>> {
    match req.method().as_str() {
        "PUT" => {
            let body: UpdateCategoryRequest = parse_body(req.body())?;
            let updated = state.store.update_category(claims, id, body).await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &updated,
                false,
            ))
        }
        "DELETE" => {
            let reassign_to = collect_query_pairs(req)
                .into_iter()
                .find(|(k, _)| k == "reassignTo")
                .map(|(_, v)| v);
            let moved = state
                .store
                .delete_category(claims, id, reassign_to.as_deref())
                .await?;
            Ok(json_response(
                StatusCode::OK,
                origin,
                "private, no-store",
                &json!({ "deleted": true, "reassignedCount": moved }),
                false,
            ))
        }
        other => Err(Error::NotFound(format!(
            "unknown route {other} /api/admin/categories/{id}"
        ))),
    }
}

async fn handle_star_mutation(
    method: &str,
    state: &ApiState,
    claims: &UserClaims,
    id: &str,
    origin: &str,
) -> Result<Response<Body>> {
    let starred = match method {
        "PUT" | "POST" => true,
        "DELETE" => false,
        _ => {
            return Err(Error::BadRequest(format!(
                "unsupported method {method} on star"
            )));
        }
    };
    let res = state.store.set_star(claims, id, starred).await?;
    Ok(json_response(
        StatusCode::OK,
        origin,
        "private, no-store",
        &res,
        false,
    ))
}

fn mcp_unauthorized(err: &Error, api_base_url: &str, origin: &str) -> Response<Body> {
    let challenge = format!(
        "Bearer resource_metadata=\"{}/.well-known/oauth-protected-resource\"",
        api_base_url.trim_end_matches('/')
    );
    let body = serde_json::to_string(&err.recovery_payload()).unwrap_or_else(|_| "{}".to_owned());
    cors_builder(StatusCode::UNAUTHORIZED, origin)
        .header("content-type", "application/json; charset=utf-8")
        .header("cache-control", "no-store")
        .header("www-authenticate", challenge)
        .body(Body::Text(body))
        .expect("valid MCP 401 response")
}

async fn handle_mcp(req: &Request, state: &ApiState, origin: &str) -> Response<Body> {
    match req.method().as_str() {
        "HEAD" => cors_builder(StatusCode::OK, origin)
            .header("mcp-protocol-version", MCP_PROTOCOL_VERSION)
            .body(Body::Empty)
            .expect("valid HEAD /mcp response"),
        "POST" => handle_mcp_post(req, state, origin).await,
        _ => cors_builder(StatusCode::METHOD_NOT_ALLOWED, origin)
            .header("allow", "POST, HEAD, OPTIONS")
            .body(Body::Empty)
            .expect("valid 405 /mcp response"),
    }
}

async fn handle_mcp_post(req: &Request, state: &ApiState, origin: &str) -> Response<Body> {
    let claims = match require_claims(req) {
        Ok(c) => c,
        Err(err) => return mcp_unauthorized(&err, &state.api_base_url, origin),
    };
    let payload: Value = match parse_body(req.body()) {
        Ok(v) => v,
        Err(err) => {
            return json_response(
                err.status(),
                origin,
                "no-store",
                &err.recovery_payload(),
                false,
            );
        }
    };
    match mcp::handle_request(payload, state, &claims).await {
        McpHttpReply::Accepted => cors_builder(StatusCode::ACCEPTED, origin)
            .header("mcp-protocol-version", MCP_PROTOCOL_VERSION)
            .header("cache-control", "private, no-store")
            .body(Body::Empty)
            .expect("valid 202 /mcp response"),
        McpHttpReply::Json {
            body,
            protocol_version,
        } => {
            let text = serde_json::to_string(&body).unwrap_or_else(|_| "{}".to_owned());
            cors_builder(StatusCode::OK, origin)
                .header("content-type", "application/json; charset=utf-8")
                .header("cache-control", "private, no-store")
                .header("mcp-protocol-version", protocol_version)
                .body(Body::Text(text))
                .expect("valid 200 /mcp response")
        }
    }
}

async fn dispatch(req: &Request, state: &ApiState, origin: &str) -> Result<Response<Body>> {
    let method = req.method().as_str();
    let path = req.uri().path();
    let head_only = method == "HEAD";

    if method == "OPTIONS" {
        return Ok(empty_response(StatusCode::NO_CONTENT, origin));
    }
    if path == "/mcp" || path == "/mcp/" {
        return Ok(handle_mcp(req, state, origin).await);
    }
    if (method == "GET" || head_only) && path == "/health" {
        let payload: Value = json!({ "status": "ok" });
        return Ok(json_response(
            StatusCode::OK,
            origin,
            "no-store",
            &payload,
            head_only,
        ));
    }
    if path.starts_with("/api/public/") {
        if method != "GET" && !head_only {
            return Err(Error::BadRequest(
                "public catalog routes only accept GET and HEAD".into(),
            ));
        }
        return route_public_api(req, state, origin, head_only).await;
    }
    if path.starts_with("/api/") {
        let claims = require_claims(req)?;
        if method == "GET" || head_only {
            return route_authenticated_get(req, state, &claims, origin, head_only).await;
        }
        return route_authenticated_mutation(req, state, &claims, origin).await;
    }
    Err(Error::NotFound(format!("unknown path {path}")))
}

pub async fn handle_request(
    req: Request,
    state: &ApiState,
) -> std::result::Result<Response<Body>, lambda_http::Error> {
    let origin = if req.uri().path().starts_with("/api/public/") {
        state.resolve_public_cors_origin(req.headers())
    } else {
        state.resolve_cors_origin(req.headers())
    };
    match dispatch(&req, state, &origin).await {
        Ok(resp) => Ok(resp),
        Err(err) => Ok(error_response(&err, &origin)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lambda_http::http::Request as HttpRequest;
    use sqlx::PgPool;

    #[test]
    fn catalog_lists_negotiate_gzip_and_keep_viewer_cache_policy() {
        let list = json!({"items": ["One", "Two"], "total": 2});
        let request = |encoding: &str| {
            HttpRequest::builder()
                .header("accept-encoding", encoding)
                .body(Body::Empty)
                .unwrap()
        };
        let resp = data_response(
            &request("br, gzip;q=0.8"),
            "*",
            "private, no-store",
            &list,
            false,
        )
        .unwrap();
        assert_eq!(resp.headers()["content-encoding"], "gzip");
        assert_eq!(resp.headers()["cache-control"], "private, no-store");
        assert_eq!(resp.headers()["vary"], "Origin, Accept-Encoding");
        let Body::Binary(bytes) = resp.body() else {
            panic!("expected compressed list")
        };
        let decoded = flate2::read::GzDecoder::new(bytes.as_slice());
        assert_eq!(serde_json::from_reader::<_, Value>(decoded).unwrap(), list);

        let plain = data_response(
            &request("br, gzip;q=0"),
            "*",
            "public, max-age=15",
            &list,
            false,
        )
        .unwrap();
        assert!(!plain.headers().contains_key("content-encoding"));
        assert_eq!(plain.headers()["cache-control"], "public, max-age=15");
        assert!(matches!(plain.body(), Body::Text(_)));
    }

    fn test_state() -> ApiState {
        let pool = PgPool::connect_lazy("postgres://localhost/voltaflora_test").expect("lazy pool");
        ApiState::new(
            CatalogStore::new(pool),
            "https://voltaflora.ahara.io,https://pathiel.ahara.io",
            false,
        )
    }

    #[tokio::test]
    async fn public_routes_allow_cross_origin_reads_while_private_routes_stay_restricted() {
        let state = test_state();

        let preflight_pathiel = HttpRequest::builder()
            .method("OPTIONS")
            .uri("/api/public/items/subtractive-intro/document")
            .header("origin", "https://pathiel.ahara.io")
            .body(Body::Empty)
            .expect("preflight request");
        let resp_pathiel = handle_request(preflight_pathiel, &state).await.expect("ok");
        assert_eq!(resp_pathiel.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            resp_pathiel
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("https://pathiel.ahara.io")
        );

        let preflight_other = HttpRequest::builder()
            .method("OPTIONS")
            .uri("/api/public/components/abc/bundle")
            .header("origin", "https://preview.example.edu")
            .body(Body::Empty)
            .expect("external public preflight");
        let resp_other = handle_request(preflight_other, &state).await.expect("ok");
        assert_eq!(resp_other.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            resp_other
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );

        let private_req = HttpRequest::builder()
            .method("GET")
            .uri("/api/me")
            .header("origin", "https://preview.example.edu")
            .body(Body::Empty)
            .expect("private request");
        let resp_private = handle_request(private_req, &state).await.expect("ok");
        assert_eq!(resp_private.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            resp_private
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("https://voltaflora.ahara.io")
        );
    }
}
