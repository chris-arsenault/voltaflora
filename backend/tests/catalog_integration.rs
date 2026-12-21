use base64::Engine;
use lambda_http::{
    Body,
    http::{Method, Request, StatusCode},
};
use serde_json::{Value, json};
use sqlx::{PgPool, Row, postgres::PgPoolOptions};
use testcontainers_modules::{
    postgres::Postgres,
    testcontainers::{ImageExt, runners::AsyncRunner},
};
use voltaflora::{
    agent_text::inspect_and_validate_bundle,
    api::{ApiState, handle_request},
    db,
    models::{CatalogItemDetail, CatalogListResponse, ComponentBundle},
    store::CatalogStore,
};

const MIG_001: &str = include_str!("../../db/migrations/001_catalog.sql");
const MIG_002: &str = include_str!("../../db/migrations/002_official_catalog.sql");
const MIG_003: &str = include_str!("../../db/migrations/003_gzip_agent_text.sql");
const MIG_004: &str = include_str!("../../db/migrations/004_official_og_author.sql");
const MIG_005: &str = include_str!("../../db/migrations/005_catalog_categories.sql");
const MIG_006: &str = include_str!("../../db/migrations/006_tags_audition_modules.sql");
const MIG_007: &str = include_str!("../../db/migrations/007_item_is_tutorial.sql");
const MIG_008: &str = include_str!("../../db/migrations/008_tutorial_workspace.sql");
const MIG_009: &str = include_str!("../../db/migrations/009_link_sharing.sql");
const ROLL_001: &str = include_str!("../../db/migrations/rollback/001_catalog.sql");
const ROLL_002: &str = include_str!("../../db/migrations/rollback/002_official_catalog.sql");
const ROLL_003: &str = include_str!("../../db/migrations/rollback/003_gzip_agent_text.sql");
const ROLL_004: &str = include_str!("../../db/migrations/rollback/004_official_og_author.sql");
const ROLL_005: &str = include_str!("../../db/migrations/rollback/005_catalog_categories.sql");
const ROLL_006: &str = include_str!("../../db/migrations/rollback/006_tags_audition_modules.sql");
const ROLL_007: &str = include_str!("../../db/migrations/rollback/007_item_is_tutorial.sql");
const ROLL_008: &str = include_str!("../../db/migrations/rollback/008_tutorial_workspace.sql");
const ROLL_009: &str = include_str!("../../db/migrations/rollback/009_link_sharing.sql");

fn make_jwt_with_roles(sub: &str, username: &str, email: &str, roles: &[&str]) -> String {
    let header = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256"}"#);
    let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(
        json!({
            "sub": sub,
            "username": username,
            "email": email,
            "ahara_roles": roles,
            "token_use": "access"
        })
        .to_string(),
    );
    format!("{header}.{payload}.sig")
}

fn make_jwt(sub: &str, username: &str, email: &str) -> String {
    make_jwt_with_roles(sub, username, email, &[])
}

async fn send(
    state: &ApiState,
    method: Method,
    uri: &str,
    token: Option<&str>,
    json_body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("origin", "https://market.voltaflora.ahara.io");
    if let Some(tok) = token {
        builder = builder.header("authorization", format!("Bearer {tok}"));
    }
    let body = match json_body {
        Some(v) => {
            builder = builder.header("content-type", "application/json");
            Body::Text(v.to_string())
        }
        None => Body::Empty,
    };
    let req = builder.body(body).expect("valid request");
    let resp = handle_request(req, state).await.expect("handler ok");
    assert_eq!(
        resp.headers()
            .get("access-control-allow-origin")
            .and_then(|h| h.to_str().ok()),
        Some("https://market.voltaflora.ahara.io")
    );
    let status = resp.status();
    let val = match resp.into_body() {
        Body::Text(t) if !t.is_empty() => serde_json::from_str(&t).expect("valid JSON response"),
        Body::Binary(b) if !b.is_empty() => serde_json::from_slice(&b).expect("valid JSON bytes"),
        _ => Value::Null,
    };
    (status, val)
}

async fn verify_migration_roundtrip(pool: &PgPool) {
    sqlx::raw_sql(MIG_001).execute(pool).await.expect("001 up");
    sqlx::raw_sql(MIG_002).execute(pool).await.expect("002 up");
    sqlx::raw_sql(MIG_003).execute(pool).await.expect("003 up");
    sqlx::raw_sql(MIG_004).execute(pool).await.expect("004 up");
    sqlx::raw_sql(MIG_005).execute(pool).await.expect("005 up");
    sqlx::raw_sql(MIG_006).execute(pool).await.expect("006 up");
    sqlx::raw_sql(MIG_007).execute(pool).await.expect("007 up");
    sqlx::raw_sql(MIG_008).execute(pool).await.expect("008 up");
    sqlx::raw_sql(MIG_009).execute(pool).await.expect("009 up");
    sqlx::raw_sql(ROLL_009)
        .execute(pool)
        .await
        .expect("009 down");
    sqlx::raw_sql(ROLL_008)
        .execute(pool)
        .await
        .expect("008 down");
    sqlx::raw_sql(ROLL_007)
        .execute(pool)
        .await
        .expect("007 down");
    sqlx::raw_sql(ROLL_006)
        .execute(pool)
        .await
        .expect("006 down");
    sqlx::raw_sql(ROLL_005)
        .execute(pool)
        .await
        .expect("005 down");
    sqlx::raw_sql(ROLL_004)
        .execute(pool)
        .await
        .expect("004 down");
    sqlx::raw_sql(ROLL_003)
        .execute(pool)
        .await
        .expect("003 down");
    sqlx::raw_sql(ROLL_002)
        .execute(pool)
        .await
        .expect("002 down");
    sqlx::raw_sql(ROLL_001)
        .execute(pool)
        .await
        .expect("001 down");
    db::ensure_local_schema(pool)
        .await
        .expect("ensure_local_schema up");
}

async fn verify_rust_ts_parity_across_all_official_items(pool: &PgPool, state: &ApiState) {
    let (status, body) = send(
        state,
        Method::GET,
        "/api/public/items?limit=100",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let list: CatalogListResponse = serde_json::from_value(body).expect("list parse");
    assert!(
        list.total >= 35,
        "expected >= 35 official items, got {}",
        list.total
    );
    assert_eq!(list.facets.kinds.len(), 7);

    for item in &list.items {
        let (b_status, b_val) = send(
            state,
            Method::GET,
            &format!("/api/public/items/{}/bundle", item.slug),
            None,
            None,
        )
        .await;
        assert_eq!(b_status, StatusCode::OK, "bundle fetch for {}", item.slug);
        let bundle: ComponentBundle = serde_json::from_value(b_val).expect("bundle parse");
        let inspected = inspect_and_validate_bundle(&bundle)
            .unwrap_or_else(|e| panic!("Rust inspector failed on {}: {e}", item.slug));
        let root = inspected
            .components
            .iter()
            .find(|c| c.sha256 == inspected.root_sha256)
            .expect("root present");

        let db_row = sqlx::query(
            "SELECT module_slugs, bank_slugs,
                    instrument_count, voice_count, module_count, wire_count, mod_count,
                    pad_count, bars, bpm_x100, meter_packed, note_count
             FROM components WHERE sha256 = $1",
        )
        .bind(&inspected.root_sha256)
        .fetch_one(pool)
        .await
        .expect("db component row");

        assert_eq!(
            root.module_slugs,
            db_row.get::<Vec<String>, _>("module_slugs"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.bank_slugs,
            db_row.get::<Vec<String>, _>("bank_slugs"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.instrument_count,
            db_row.get::<i16, _>("instrument_count"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.voice_count,
            db_row.get::<i16, _>("voice_count"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.module_count,
            db_row.get::<i16, _>("module_count"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.wire_count,
            db_row.get::<i16, _>("wire_count"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.mod_count,
            db_row.get::<i16, _>("mod_count"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.pad_count,
            db_row.get::<i16, _>("pad_count"),
            "{}",
            item.slug
        );
        assert_eq!(root.bars, db_row.get::<i16, _>("bars"), "{}", item.slug);
        assert_eq!(
            root.bpm_x100,
            db_row.get::<i32, _>("bpm_x100"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.meter_packed,
            db_row.get::<i16, _>("meter_packed"),
            "{}",
            item.slug
        );
        assert_eq!(
            root.note_count,
            db_row.get::<i32, _>("note_count"),
            "{}",
            item.slug
        );
    }
}

async fn verify_search_facets_lineage_and_og(pool: &PgPool, state: &ApiState) {
    let (status, res_body) = send(
        state,
        Method::GET,
        "/api/public/items?q=Copper+Bells&module=resonator,turing&kind=project",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let filtered: CatalogListResponse = serde_json::from_value(res_body).expect("filtered list");
    assert_eq!(filtered.total, 1);
    assert_eq!(filtered.items[0].slug, "copper-bells-project");
    assert_eq!(filtered.facets.kinds.len(), 2);

    // Pagination must not drop totals or the alternatives for a selected facet.
    let (_, past_end) = send(
        state,
        Method::GET,
        "/api/public/items?q=Copper+Bells&module=resonator,turing&kind=project&offset=1",
        None,
        None,
    )
    .await;
    assert_eq!(past_end["items"], json!([]));
    assert_eq!(past_end["total"], filtered.total);
    assert_eq!(past_end["facets"], json!(filtered.facets));

    let (d_status, d_body) = send(
        state,
        Method::GET,
        "/api/public/items/hybrid-modular-kit",
        None,
        None,
    )
    .await;
    assert_eq!(d_status, StatusCode::OK);
    let detail: CatalogItemDetail = serde_json::from_value(d_body).expect("detail parse");
    assert!(
        detail.sub_components.iter().any(|s| s.role == "kit_bus"
            && s.linked_item_slug.as_deref() == Some("wide-ensemble-chorus"))
    );
    let pad_sub = detail
        .sub_components
        .iter()
        .find(|s| s.role == "kit_pad")
        .expect("multi-module synth pad ref");
    let (c_status, _) = send(
        state,
        Method::GET,
        &format!("/api/public/components/{}/bundle", pad_sub.sha256),
        None,
        None,
    )
    .await;
    assert_eq!(c_status, StatusCode::OK);

    let og_row = sqlx::query(
        "SELECT title, kind_label, og_description FROM public_catalog_og WHERE slug = $1",
    )
    .bind("copper-bells-project")
    .fetch_one(pool)
    .await
    .expect("public_catalog_og row");
    assert_eq!(og_row.get::<String, _>("title"), "Copper Bells");
    assert_eq!(og_row.get::<String, _>("kind_label"), "Project");
    assert!(
        og_row
            .get::<String, _>("og_description")
            .contains("Voltaflora")
    );
}

async fn verify_boundary_rejections_and_user_crud(state: &ApiState) {
    let alice = make_jwt("sub-alice-001", "AliceSynth", "alice@example.com");
    let bob = make_jwt("sub-bob-002", "BobModular", "bob@example.com");

    let (unauth_status, _) = send(state, Method::GET, "/api/me", None, None).await;
    assert_eq!(unauth_status, StatusCode::UNAUTHORIZED);

    let (me_status, me_val) = send(state, Method::GET, "/api/me", Some(&alice), None).await;
    assert_eq!(me_status, StatusCode::OK);
    assert_eq!(me_val["user"]["handle"], "alicesynth");

    let (_, sample_b_val) = send(
        state,
        Method::GET,
        "/api/public/items/cathedral-hall/bundle",
        None,
        None,
    )
    .await;
    let valid_bundle: ComponentBundle = serde_json::from_value(sample_b_val).expect("bundle");

    // Tampered SHA-256 must be rejected with 400.
    let mut bad_sha = valid_bundle.clone();
    bad_sha.root_sha256 = "0".repeat(64);
    bad_sha.components[0].sha256 = "0".repeat(64);
    let (bad_status, _) = send(
        state,
        Method::POST,
        "/api/items",
        Some(&alice),
        Some(json!({
            "title": "Tampered FX",
            "visibility": "public",
            "bundle": bad_sha
        })),
    )
    .await;
    assert_eq!(bad_status, StatusCode::BAD_REQUEST);

    // Leaf with unexpected ref must be rejected with 400.
    let mut cyclic = valid_bundle.clone();
    let self_sha = cyclic.components[0].sha256.clone();
    cyclic.components[0]
        .refs
        .push(voltaflora::models::ComponentRef {
            role: "kit_bus".into(),
            slot: 0,
            child_sha256: self_sha,
        });
    let (cyc_status, _) = send(
        state,
        Method::POST,
        "/api/items",
        Some(&alice),
        Some(json!({
            "title": "Cyclic FX",
            "visibility": "private",
            "bundle": cyclic
        })),
    )
    .await;
    assert_eq!(cyc_status, StatusCode::BAD_REQUEST);

    // Alice saves a private Effect Rack.
    let (create_status, created_val) = send(
        state,
        Method::POST,
        "/api/items",
        Some(&alice),
        Some(json!({
            "title": "Alice Secret Hall",
            "summary": "Private hall variation",
            "category": "Reverb & Space",
            "visibility": "private",
            "tags": ["warm", "space"],
            "bundle": valid_bundle
        })),
    )
    .await;
    assert_eq!(create_status, StatusCode::CREATED);
    let created: CatalogItemDetail = serde_json::from_value(created_val).expect("created detail");
    let slug = created.item.slug;
    let item_id = created.item.id.to_string();

    // Private item is invisible on public route and to Bob, but visible to Alice.
    let (pub_get, _) = send(
        state,
        Method::GET,
        &format!("/api/public/items/{slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(pub_get, StatusCode::NOT_FOUND);

    let (bob_get, _) = send(
        state,
        Method::GET,
        &format!("/api/items/{slug}"),
        Some(&bob),
        None,
    )
    .await;
    assert_eq!(bob_get, StatusCode::NOT_FOUND);

    let (alice_mine_st, alice_mine_val) = send(
        state,
        Method::GET,
        "/api/items?scope=mine",
        Some(&alice),
        None,
    )
    .await;
    assert_eq!(alice_mine_st, StatusCode::OK);
    assert_eq!(alice_mine_val["total"], 1);

    // Alice shares the item publicly.
    let (upd_st, _) = send(
        state,
        Method::PUT,
        &format!("/api/items/{item_id}"),
        Some(&alice),
        Some(json!({ "visibility": "public", "summary": "Now shared publicly" })),
    )
    .await;
    assert_eq!(upd_st, StatusCode::OK);

    // Bob cannot edit Alice's public item, but CAN star it and view it publicly.
    let (bob_edit_st, _) = send(
        state,
        Method::PUT,
        &format!("/api/items/{item_id}"),
        Some(&bob),
        Some(json!({ "title": "Hijack" })),
    )
    .await;
    assert_eq!(bob_edit_st, StatusCode::FORBIDDEN);

    let (star_st, star_val) = send(
        state,
        Method::PUT,
        &format!("/api/items/{item_id}/star"),
        Some(&bob),
        None,
    )
    .await;
    assert_eq!(star_st, StatusCode::OK);
    assert_eq!(star_val["starCount"], 1);
    assert_eq!(star_val["starred"], true);

    let (_, bob_starred) = send(
        state,
        Method::GET,
        "/api/items?scope=starred",
        Some(&bob),
        None,
    )
    .await;
    assert_eq!(bob_starred["total"], 1);

    // Alice deletes her item; shared official Cathedral Hall component stays intact!
    let (del_st, _) = send(
        state,
        Method::DELETE,
        &format!("/api/items/{item_id}"),
        Some(&alice),
        None,
    )
    .await;
    assert_eq!(del_st, StatusCode::NO_CONTENT);

    let (official_still_ok, _) = send(
        state,
        Method::GET,
        "/api/public/items/cathedral-hall/bundle",
        None,
        None,
    )
    .await;
    assert_eq!(official_still_ok, StatusCode::OK);
}

#[tokio::test]
async fn catalog_migrations_parity_search_and_crud_against_real_postgres() {
    db::install_rustls_provider();
    let container = Postgres::default()
        .with_tag("16-alpine")
        .start()
        .await
        .expect("start postgres 16 container");
    let host_port = container.get_host_port_ipv4(5432).await.expect("pg port");
    let url = format!("postgres://postgres:postgres@127.0.0.1:{host_port}/postgres");
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .expect("connect test postgres");

    verify_migration_roundtrip(&pool).await;

    let state = ApiState::new(
        CatalogStore::new(pool.clone()),
        "https://voltaflora.ahara.io,https://market.voltaflora.ahara.io",
        true,
    );

    verify_rust_ts_parity_across_all_official_items(&pool, &state).await;
    verify_search_facets_lineage_and_og(&pool, &state).await;
    verify_boundary_rejections_and_user_crud(&state).await;
    verify_mcp_protocol_and_crud(&state).await;
    verify_admin_rbac_and_official_publishing(&pool, &state).await;
    verify_managed_categories_and_facets(&state).await;
    verify_tags_audition_modules_and_search(&state).await;
    verify_tutorial_flag_and_default_exclusion(&state).await;
    verify_link_sharing_is_openable_but_unlisted(&pool, &state).await;
}

async fn send_raw(
    state: &ApiState,
    method: Method,
    uri: &str,
    token: Option<&str>,
    body: Body,
) -> lambda_http::Response<Body> {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("origin", "https://voltaflora.ahara.io");
    if let Some(tok) = token {
        builder = builder.header("authorization", format!("Bearer {tok}"));
    }
    if !matches!(body, Body::Empty) {
        builder = builder.header("content-type", "application/json");
    }
    let req = builder.body(body).expect("valid request");
    handle_request(req, state).await.expect("handler ok")
}

async fn mcp_call(state: &ApiState, token: &str, payload: Value) -> (StatusCode, Value) {
    let resp = send_raw(
        state,
        Method::POST,
        "/mcp",
        Some(token),
        Body::Text(payload.to_string()),
    )
    .await;
    let status = resp.status();
    let val = match resp.into_body() {
        Body::Text(t) if !t.is_empty() => serde_json::from_str(&t).expect("valid JSON"),
        _ => Value::Null,
    };
    (status, val)
}

async fn mcp_tool(state: &ApiState, token: &str, name: &str, arguments: Value) -> Value {
    let (status, val) = mcp_call(
        state,
        token,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "tool {name} HTTP status");
    assert!(val.get("error").is_none(), "unexpected rpc error: {val}");
    val["result"].clone()
}

async fn verify_mcp_protocol_and_crud(state: &ApiState) {
    let alice = make_jwt("sub-mcp-alice", "mcp_alice", "mcp_alice@example.com");
    let bob = make_jwt("sub-mcp-bob", "mcp_bob", "mcp_bob@example.com");

    // 1. HTTP transport contract: HEAD, 405 on GET/DELETE, 401 + WWW-Authenticate, 413, 400.
    let head = send_raw(state, Method::HEAD, "/mcp", None, Body::Empty).await;
    assert_eq!(head.status(), StatusCode::OK);
    assert_eq!(
        head.headers()
            .get("mcp-protocol-version")
            .and_then(|v| v.to_str().ok()),
        Some("2025-06-18")
    );

    let get_resp = send_raw(state, Method::GET, "/mcp", Some(&alice), Body::Empty).await;
    assert_eq!(get_resp.status(), StatusCode::METHOD_NOT_ALLOWED);
    let del_resp = send_raw(state, Method::DELETE, "/mcp", Some(&alice), Body::Empty).await;
    assert_eq!(del_resp.status(), StatusCode::METHOD_NOT_ALLOWED);

    let unauth = send_raw(
        state,
        Method::POST,
        "/mcp",
        None,
        Body::Text(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#.into()),
    )
    .await;
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        unauth
            .headers()
            .get("www-authenticate")
            .and_then(|v| v.to_str().ok()),
        Some(
            "Bearer resource_metadata=\"https://api.voltaflora.ahara.io/.well-known/oauth-protected-resource\""
        )
    );

    let huge = send_raw(
        state,
        Method::POST,
        "/mcp",
        Some(&alice),
        Body::Text(" ".repeat(800 * 1024)),
    )
    .await;
    assert_eq!(huge.status(), StatusCode::PAYLOAD_TOO_LARGE);

    let bad_json = send_raw(
        state,
        Method::POST,
        "/mcp",
        Some(&alice),
        Body::Text("{not-json".into()),
    )
    .await;
    assert_eq!(bad_json.status(), StatusCode::BAD_REQUEST);

    // 2. JSON-RPC 2.0 handshake, version negotiation, notification 202, ping, protocol errors.
    let (init_st, init_val) = mcp_call(
        state,
        &alice,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-11-25" }
        }),
    )
    .await;
    assert_eq!(init_st, StatusCode::OK);
    assert_eq!(init_val["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(init_val["result"]["serverInfo"]["name"], "voltaflora");
    assert_eq!(
        init_val["result"]["capabilities"]["resources"]["listChanged"],
        false
    );
    let instructions = init_val["result"]["instructions"].as_str().unwrap();
    assert!(instructions.contains("https://voltaflora.ahara.io/agent-guide.md"));
    assert!(instructions.contains("https://voltaflora.ahara.io/agent-reference.md"));

    let (notif_st, notif_val) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    )
    .await;
    assert_eq!(notif_st, StatusCode::ACCEPTED);
    assert!(notif_val.is_null());

    let (ping_st, ping_val) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }),
    )
    .await;
    assert_eq!(ping_st, StatusCode::OK);
    assert_eq!(ping_val["result"], json!({}));

    let (_, err_32600) = mcp_call(state, &alice, json!({ "id": 3, "method": "ping" })).await;
    assert_eq!(err_32600["error"]["code"], -32600);
    let (_, err_32601) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "id": 4, "method": "prompts/list" }),
    )
    .await;
    assert_eq!(err_32601["error"]["code"], -32601);
    let (_, err_32602) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "no_such_tool" } }),
    )
    .await;
    assert_eq!(err_32602["error"]["code"], -32602);

    let (_, list_tools) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/list" }),
    )
    .await;
    assert_eq!(list_tools["result"]["tools"].as_array().unwrap().len(), 17);

    // MCP resources (guide, module reference, examples) and full doc URLs in doc tools.
    let (res_list_st, res_list) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "id": 7, "method": "resources/list" }),
    )
    .await;
    assert_eq!(res_list_st, StatusCode::OK);
    let resources = res_list["result"]["resources"].as_array().unwrap();
    assert_eq!(resources.len(), 4);
    assert_eq!(
        resources[0]["uri"],
        "https://voltaflora.ahara.io/agent-guide.md"
    );
    assert_eq!(
        resources[1]["uri"],
        "https://voltaflora.ahara.io/agent-reference.md"
    );

    let (_, tpl_list) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "id": 8, "method": "resources/templates/list" }),
    )
    .await;
    assert_eq!(tpl_list["result"]["resourceTemplates"], json!([]));

    let (_, res_read) = mcp_call(
        state,
        &alice,
        json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "resources/read",
            "params": { "uri": "https://voltaflora.ahara.io/agent-reference.md" }
        }),
    )
    .await;
    let ref_text = res_read["result"]["contents"][0]["text"].as_str().unwrap();
    assert!(ref_text.contains("(https://voltaflora.ahara.io/agent-guide.md)"));
    assert!(!ref_text.contains("](agent-guide.md)"));

    let (_, res_missing) = mcp_call(
        state,
        &alice,
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "resources/read",
            "params": { "uri": "https://voltaflora.ahara.io/nope.md" }
        }),
    )
    .await;
    assert_eq!(res_missing["error"]["code"], -32002);

    let (_, res_bad_params) = mcp_call(
        state,
        &alice,
        json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "resources/read",
            "params": {}
        }),
    )
    .await;
    assert_eq!(res_bad_params["error"]["code"], -32602);

    let guide_tool = mcp_tool(state, &alice, "get_guide", json!({ "topic": "all" })).await;
    assert_eq!(guide_tool["isError"], false);
    assert_eq!(
        guide_tool["structuredContent"]["result"]["referenceUrl"],
        "https://voltaflora.ahara.io/agent-reference.md"
    );
    assert!(
        guide_tool["structuredContent"]["result"]["markdown"]
            .as_str()
            .unwrap()
            .contains("(https://voltaflora.ahara.io/agent-reference.md)")
    );

    let mod_ref_tool = mcp_tool(
        state,
        &alice,
        "get_module_reference",
        json!({ "modules": ["osc"] }),
    )
    .await;
    assert_eq!(mod_ref_tool["isError"], false);
    assert_eq!(
        mod_ref_tool["structuredContent"]["result"]["referenceUrl"],
        "https://voltaflora.ahara.io/agent-reference.md"
    );
    assert_eq!(
        mod_ref_tool["structuredContent"]["result"]["guideUrl"],
        "https://voltaflora.ahara.io/agent-guide.md"
    );

    // 3. End-to-end CRUD lifecycle, DAG decomposition, multi-user ACLs, HTTP parity, and GC.
    let me = mcp_tool(state, &alice, "get_me", json!({})).await;
    assert_eq!(me["isError"], false);
    assert_eq!(
        me["structuredContent"]["result"]["user"]["handle"],
        "mcp_alice"
    );

    let project_text = r#"Voltaflora project 1 "MCP Sunset"
Master volume 0.7

Patch "MCP Lead"
Voices 4
Add osc as lead
Set lead.Wave to Saw
Add env
Add vca
Connect note.Pitch to lead.Pitch
Connect note.Gate to env.Gate
Connect lead.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
Send A
Add reverb as tail in A
Set tail.Mix to 100%
Set strips.MainSendA to 30%
Connect Ain.Stereo to tail.In
Connect tail.Out to Aout.In

Sketch "MCP Groove"
Bars 1
Tempo 118
Meter 4/4
Play C4 at 0 for 4 velocity 0.8
Play G4 at 8 for 4 velocity 0.75
Pad 1 plays kick on 1/16
Hits 1 at 0 8
"#;

    let created = mcp_tool(
        state,
        &alice,
        "create_item",
        json!({
            "title": "MCP Sunset",
            "summary": "Authored directly via MCP",
            "category": "Ambient & Electronic",
            "tags": ["ambient", "melodic"],
            "agent_text": project_text,
        }),
    )
    .await;
    assert_eq!(created["isError"], false, "create failed: {created}");
    let created_res = &created["structuredContent"]["result"];
    let slug = created_res["item"]["slug"].as_str().unwrap().to_owned();
    assert_eq!(created_res["item"]["visibility"], "private");
    assert_eq!(
        created_res["seedbankUrl"],
        format!("https://voltaflora.ahara.io/seedbank/items/{slug}")
    );
    assert_eq!(
        created_res["studioUrl"],
        format!("https://voltaflora.ahara.io/?open={slug}")
    );

    let sub_roles: Vec<&str> = created_res["subComponents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["role"].as_str().unwrap())
        .collect();
    assert!(sub_roles.contains(&"inst_a"), "sub_roles={sub_roles:?}");
    assert!(sub_roles.contains(&"send_fx"), "sub_roles={sub_roles:?}");
    assert!(sub_roles.contains(&"sketch"), "sub_roles={sub_roles:?}");

    // Bob cannot see Alice's private item.
    let bob_denied = mcp_tool(state, &bob, "get_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(bob_denied["isError"], true);
    assert_eq!(bob_denied["structuredContent"]["code"], "not_found");

    // Alice reads plain agent_text and a decomposed sub-component.
    let alice_got = mcp_tool(state, &alice, "get_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(alice_got["isError"], false);
    assert!(
        alice_got["structuredContent"]["result"]["agentText"]
            .as_str()
            .unwrap()
            .contains("Voltaflora project 1 \"MCP Sunset\"")
    );
    let send_fx_sha = created_res["subComponents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["role"] == "send_fx")
        .unwrap()["sha256"]
        .as_str()
        .unwrap()
        .to_owned();
    let fx_comp = mcp_tool(
        state,
        &alice,
        "get_component",
        json!({ "sha256": send_fx_sha }),
    )
    .await;
    assert_eq!(fx_comp["isError"], false);
    assert_eq!(fx_comp["structuredContent"]["result"]["kind"], "fx");
    assert!(
        fx_comp["structuredContent"]["result"]["agentText"]
            .as_str()
            .unwrap()
            .contains("fxin.Stereo")
    );

    // Alice publishes it via partial update_item (omitting agent_text preserves document).
    let updated = mcp_tool(
        state,
        &alice,
        "update_item",
        json!({
            "id_or_slug": slug,
            "visibility": "public",
            "summary": "Now public via MCP",
        }),
    )
    .await;
    assert_eq!(updated["isError"], false);
    assert_eq!(
        updated["structuredContent"]["result"]["item"]["visibility"],
        "public"
    );

    // HTTP <-> MCP parity: public REST bundle endpoint serves the MCP-created project.
    let (http_st, http_bundle) = send(
        state,
        Method::GET,
        &format!("/api/public/items/{slug}/bundle"),
        None,
        None,
    )
    .await;
    assert_eq!(http_st, StatusCode::OK);
    let parsed_bundle: ComponentBundle = serde_json::from_value(http_bundle).expect("bundle JSON");
    assert!(inspect_and_validate_bundle(&parsed_bundle).is_ok());

    // Bob can list, read, and star it, but cannot update or delete it.
    let bob_list = mcp_tool(
        state,
        &bob,
        "list_items",
        json!({ "q": "MCP Sunset", "scope": "all_accessible" }),
    )
    .await;
    assert_eq!(bob_list["isError"], false);
    assert_eq!(bob_list["structuredContent"]["result"]["total"], 1);

    let bob_star = mcp_tool(
        state,
        &bob,
        "set_star",
        json!({ "id_or_slug": slug, "starred": true }),
    )
    .await;
    assert_eq!(bob_star["isError"], false);
    assert_eq!(bob_star["structuredContent"]["result"]["starCount"], 1);

    let bob_upd = mcp_tool(
        state,
        &bob,
        "update_item",
        json!({ "id_or_slug": slug, "title": "Hijacked" }),
    )
    .await;
    assert_eq!(bob_upd["isError"], true);
    assert_eq!(bob_upd["structuredContent"]["code"], "forbidden");

    let bob_del = mcp_tool(state, &bob, "delete_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(bob_del["isError"], true);
    assert_eq!(bob_del["structuredContent"]["code"], "forbidden");

    // Official items cannot be modified or deleted via MCP.
    let official_del = mcp_tool(
        state,
        &alice,
        "delete_item",
        json!({ "id_or_slug": "cathedral-hall" }),
    )
    .await;
    assert_eq!(official_del["isError"], true);
    assert_eq!(official_del["structuredContent"]["code"], "forbidden");

    // Alice deletes her item; subsequent lookup returns not_found.
    let alice_del = mcp_tool(state, &alice, "delete_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(alice_del["isError"], false);
    assert_eq!(alice_del["structuredContent"]["result"]["deleted"], true);

    let after_del = mcp_tool(state, &alice, "get_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(after_del["isError"], true);
    assert_eq!(after_del["structuredContent"]["code"], "not_found");
}

async fn verify_admin_rbac_and_official_publishing(pool: &PgPool, state: &ApiState) {
    let admin = make_jwt_with_roles(
        "sub-admin-chris",
        "chris",
        "chris@example.com",
        &["voltaflora:admin"],
    );
    let user = make_jwt_with_roles(
        "sub-regular-dana",
        "dana",
        "dana@example.com",
        &["voltaflora:member"],
    );

    // /api/me and MCP get_me reflect federated role from ahara_roles.
    let (st_admin_me, admin_me) = send(state, Method::GET, "/api/me", Some(&admin), None).await;
    assert_eq!(st_admin_me, StatusCode::OK);
    assert_eq!(admin_me["user"]["role"], "admin");
    let (st_user_me, user_me) = send(state, Method::GET, "/api/me", Some(&user), None).await;
    assert_eq!(st_user_me, StatusCode::OK);
    assert_eq!(user_me["user"]["role"], "user");

    let mcp_admin_me = mcp_tool(state, &admin, "get_me", json!({})).await;
    assert_eq!(
        mcp_admin_me["structuredContent"]["result"]["user"]["role"],
        "admin"
    );

    let patch_text = r#"Voltaflora patch 1 "RBAC Patch"
Voices 4
Add osc
Add env
Add vca
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
"#;

    // Regular user cannot publish official items via MCP or REST.
    let user_official_mcp = mcp_tool(
        state,
        &user,
        "create_item",
        json!({
            "title": "Fake Official",
            "visibility": "public",
            "is_official": true,
            "agent_text": patch_text,
        }),
    )
    .await;
    assert_eq!(user_official_mcp["isError"], true);
    assert_eq!(user_official_mcp["structuredContent"]["code"], "forbidden");

    // Admin cannot publish a private official item.
    let private_official = mcp_tool(
        state,
        &admin,
        "create_item",
        json!({
            "title": "Private Official",
            "visibility": "private",
            "is_official": true,
            "agent_text": patch_text,
        }),
    )
    .await;
    assert_eq!(private_official["isError"], true);
    assert_eq!(
        private_official["structuredContent"]["code"],
        "invalid_input"
    );

    // Same admin account publishes an Official Voltaflora item (defaults to visibility=public)
    // AND a personal item under @chris.
    let created_official = mcp_tool(
        state,
        &admin,
        "create_item",
        json!({
            "title": "Official Studio Lead",
            "summary": "Published by admin as official Voltaflora",
            "category": "Lead",
            "is_official": true,
            "agent_text": patch_text,
        }),
    )
    .await;
    assert_eq!(
        created_official["isError"], false,
        "official create failed: {created_official}"
    );
    let official_item = &created_official["structuredContent"]["result"]["item"];
    let official_slug = official_item["slug"].as_str().unwrap().to_owned();
    assert_eq!(official_item["isOfficial"], true);
    assert_eq!(official_item["visibility"], "public");
    assert_eq!(official_item["authorHandle"], "Voltaflora");
    assert_eq!(official_item["canEdit"], true);

    // OpenGraph view also renders 'Voltaflora' for admin-published official items.
    let og_author: String =
        sqlx::query_scalar("SELECT author_label FROM public_catalog_og WHERE slug = $1")
            .bind(&official_slug)
            .fetch_one(pool)
            .await
            .expect("og row");
    assert_eq!(og_author, "Voltaflora");

    // Same admin publishes personal content via MCP (is_official omitted -> false).
    let created_personal = mcp_tool(
        state,
        &admin,
        "create_item",
        json!({
            "title": "Chris Personal Sketch",
            "visibility": "public",
            "agent_text": patch_text,
        }),
    )
    .await;
    assert_eq!(created_personal["isError"], false);
    let personal_item = &created_personal["structuredContent"]["result"]["item"];
    let personal_slug = personal_item["slug"].as_str().unwrap().to_owned();
    assert_eq!(personal_item["isOfficial"], false);
    assert_eq!(personal_item["authorHandle"], "chris");
    assert_eq!(personal_item["canEdit"], true);

    // scope=mine contains only Chris's personal item, not the official one.
    let (_, mine_val) = send(
        state,
        Method::GET,
        "/api/items?scope=mine",
        Some(&admin),
        None,
    )
    .await;
    let mine_list: CatalogListResponse = serde_json::from_value(mine_val).expect("mine list");
    assert!(mine_list.items.iter().any(|i| i.slug == personal_slug));
    assert!(!mine_list.items.iter().any(|i| i.slug == official_slug));

    // Regular user sees canEdit=false on official items and cannot edit/delete them.
    let (st_detail, detail_val) = send(
        state,
        Method::GET,
        &format!("/api/items/{official_slug}"),
        Some(&user),
        None,
    )
    .await;
    assert_eq!(st_detail, StatusCode::OK);
    assert_eq!(detail_val["item"]["canEdit"], false);
    let (st_forbid, _) = send(
        state,
        Method::PUT,
        &format!("/api/items/{official_slug}"),
        Some(&user),
        Some(json!({ "title": "Tampered" })),
    )
    .await;
    assert_eq!(st_forbid, StatusCode::FORBIDDEN);

    // Admin can demote an official item to personal, then promote it back, and delete it.
    let (st_demote, demoted_val) = send(
        state,
        Method::PUT,
        &format!("/api/items/{official_slug}"),
        Some(&admin),
        Some(json!({ "isOfficial": false })),
    )
    .await;
    assert_eq!(st_demote, StatusCode::OK);
    assert_eq!(demoted_val["item"]["isOfficial"], false);
    assert_eq!(demoted_val["item"]["authorHandle"], "chris");

    let promoted = mcp_tool(
        state,
        &admin,
        "update_item",
        json!({ "id_or_slug": official_slug, "is_official": true, "title": "Official Studio Lead v2" }),
    )
    .await;
    assert_eq!(promoted["isError"], false);
    assert_eq!(
        promoted["structuredContent"]["result"]["item"]["isOfficial"],
        true
    );
    assert_eq!(
        promoted["structuredContent"]["result"]["item"]["authorHandle"],
        "Voltaflora"
    );

    // Admin can delete both the official item and the personal item.
    let del_official = mcp_tool(
        state,
        &admin,
        "delete_item",
        json!({ "id_or_slug": official_slug }),
    )
    .await;
    assert_eq!(del_official["isError"], false);
    let del_personal = mcp_tool(
        state,
        &admin,
        "delete_item",
        json!({ "id_or_slug": personal_slug }),
    )
    .await;
    assert_eq!(del_personal["isError"], false);
}

async fn verify_managed_categories_and_facets(state: &ApiState) {
    let admin = make_jwt_with_roles(
        "sub-cat-admin",
        "chris_cat",
        "chris_cat@example.com",
        &["voltaflora:admin"],
    );
    let user = make_jwt("sub-cat-user", "maya", "maya@example.com");

    // Public category listing + MCP list_categories return curated & backfilled categories.
    let (st_cats, cats_val) = send(
        state,
        Method::GET,
        "/api/public/categories?kind=patch",
        None,
        None,
    )
    .await;
    assert_eq!(st_cats, StatusCode::OK);
    let patch_cats = cats_val["categories"].as_array().unwrap();
    assert!(patch_cats.iter().any(|c| c["name"] == "Bass"));
    assert!(patch_cats.iter().any(|c| c["name"] == "Lead"));
    let bass_id = patch_cats.iter().find(|c| c["name"] == "Bass").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let mcp_cats = mcp_tool(state, &user, "list_categories", json!({ "kind": "patch" })).await;
    assert_eq!(mcp_cats["isError"], false);
    assert!(
        mcp_cats["structuredContent"]["result"]["categories"]
            .as_array()
            .unwrap()
            .len()
            >= 10
    );

    // Free-text categories are rejected with 400 / invalid_input.
    let patch_text = r#"Voltaflora patch 1 "Cat Check"
Voices 4
Add osc
Add env
Add vca
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
"#;
    let bad_cat = mcp_tool(
        state,
        &user,
        "create_item",
        json!({
            "title": "Free Text Reject",
            "category": "Totally Made Up Category",
            "agent_text": patch_text,
        }),
    )
    .await;
    assert_eq!(bad_cat["isError"], true);
    assert_eq!(bad_cat["structuredContent"]["code"], "invalid_input");

    // Non-admin cannot create/manage categories.
    let (st_forbid, _) = send(
        state,
        Method::POST,
        "/api/admin/categories",
        Some(&user),
        Some(json!({ "kind": "patch", "name": "Unauthorized" })),
    )
    .await;
    assert_eq!(st_forbid, StatusCode::FORBIDDEN);

    let mcp_forbid = mcp_tool(
        state,
        &user,
        "manage_category",
        json!({ "action": "create", "kind": "patch", "name": "Unauthorized" }),
    )
    .await;
    assert_eq!(mcp_forbid["isError"], true);
    assert_eq!(mcp_forbid["structuredContent"]["code"], "forbidden");

    // Admin creates a category, publishes a patch into it, renames it (cascades!), and merges/deletes it.
    let (st_new_cat, new_cat) = send(
        state,
        Method::POST,
        "/api/admin/categories",
        Some(&admin),
        Some(json!({ "kind": "patch", "name": "Acid & 303", "sortOrder": 15 })),
    )
    .await;
    assert_eq!(st_new_cat, StatusCode::CREATED);
    let new_cat_id = new_cat["id"].as_str().unwrap().to_owned();

    let created = mcp_tool(
        state,
        &admin,
        "create_item",
        json!({
            "title": "Squeltch Test",
            "category": "acid & 303",
            "visibility": "public",
            "agent_text": patch_text,
        }),
    )
    .await;
    assert_eq!(created["isError"], false);
    let item_slug = created["structuredContent"]["result"]["item"]["slug"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        created["structuredContent"]["result"]["item"]["category"],
        "Acid & 303"
    );

    // Rename category via REST -> cascades automatically to existing items.
    let (st_ren, ren_cat) = send(
        state,
        Method::PUT,
        &format!("/api/admin/categories/{new_cat_id}"),
        Some(&admin),
        Some(json!({ "name": "Acid Lines", "sortOrder": 12 })),
    )
    .await;
    assert_eq!(st_ren, StatusCode::OK);
    assert_eq!(ren_cat["name"], "Acid Lines");

    let (_, detail_after_rename) = send(
        state,
        Method::GET,
        &format!("/api/public/items/{item_slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(detail_after_rename["item"]["category"], "Acid Lines");

    // Deleting an in-use category without reassignTo returns 409 Conflict.
    let (st_conflict, _) = send(
        state,
        Method::DELETE,
        &format!("/api/admin/categories/{new_cat_id}"),
        Some(&admin),
        None,
    )
    .await;
    assert_eq!(st_conflict, StatusCode::CONFLICT);

    // Deleting with reassignTo moves items atomically and removes the old category.
    let (st_del_cat, del_cat_val) = send(
        state,
        Method::DELETE,
        &format!("/api/admin/categories/{new_cat_id}?reassignTo={bass_id}"),
        Some(&admin),
        None,
    )
    .await;
    assert_eq!(st_del_cat, StatusCode::OK);
    assert_eq!(del_cat_val["deleted"], true);
    assert_eq!(del_cat_val["reassignedCount"], 1);

    let (_, detail_after_merge) = send(
        state,
        Method::GET,
        &format!("/api/public/items/{item_slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(detail_after_merge["item"]["category"], "Bass");

    // Selecting a category still returns sibling categories in facets.
    let (_, filtered_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&category=Bass",
        None,
        None,
    )
    .await;
    let filtered: CatalogListResponse = serde_json::from_value(filtered_val).expect("filtered");
    assert!(filtered.facets.categories.len() > 1);
    assert!(filtered.facets.categories.iter().any(|c| c.value == "Bass"));

    // Admin can fix up a seeded official item's category, auditionNotes, playHint, and sortRank.
    let (st_fix, fixed_val) = send(
        state,
        Method::PUT,
        "/api/items/silver-trace",
        Some(&admin),
        Some(json!({
            "category": "Bass",
            "auditionNotes": "Tempo 118\nPlay C2 at 0 for 4 velocity 0.9\nPlay Eb2 at 4 for 4\nPlay G2 at 8 for 8",
            "playHint": "Hold low notes for acid slides",
            "sortRank": 7
        })),
    )
    .await;
    assert_eq!(st_fix, StatusCode::OK);
    assert_eq!(fixed_val["item"]["category"], "Bass");
    assert_eq!(
        fixed_val["item"]["auditionNotes"],
        "Tempo 118\nPlay C2 at 0 for 4 velocity 0.9\nPlay Eb2 at 4 for 4\nPlay G2 at 8 for 8"
    );
    assert_eq!(
        fixed_val["item"]["playHint"],
        "Hold low notes for acid slides"
    );
    assert_eq!(fixed_val["item"]["sortRank"], 7);

    // Clean up test item.
    let del_item = mcp_tool(
        state,
        &admin,
        "delete_item",
        json!({ "id_or_slug": item_slug }),
    )
    .await;
    assert_eq!(del_item["isError"], false);
}

async fn verify_tags_audition_modules_and_search(state: &ApiState) {
    let alice = make_jwt("sub-meta-alice", "alice_meta", "alice_meta@example.com");
    let admin = make_jwt_with_roles(
        "sub-meta-admin",
        "chris_meta",
        "chris_meta@example.com",
        &["voltaflora:admin"],
    );

    // Public tags & modules endpoints return grouped tags and deterministic capabilities.
    let (st_tags, tags_val) = send(state, Method::GET, "/api/public/tags", None, None).await;
    assert_eq!(st_tags, StatusCode::OK);
    assert!(
        tags_val["tags"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["slug"] == "warm" && t["group"] == "Character")
    );

    let (st_mods, mods_val) = send(state, Method::GET, "/api/public/modules", None, None).await;
    assert_eq!(st_mods, StatusCode::OK);
    let mods = mods_val["modules"].as_array().unwrap();
    let osc = mods.iter().find(|m| m["slug"] == "osc").expect("osc meta");
    assert_eq!(osc["capabilities"]["isGenerator"], true);
    assert_eq!(osc["capabilities"]["isControl"], false);
    let arp = mods.iter().find(|m| m["slug"] == "arp").expect("arp meta");
    assert_eq!(arp["capabilities"]["isControl"], true);

    // Non-admin cannot create tags or edit module metadata.
    let (st_forbid_tag, _) = send(
        state,
        Method::POST,
        "/api/admin/tags",
        Some(&alice),
        Some(json!({ "label": "Forbidden", "group": "Character" })),
    )
    .await;
    assert_eq!(st_forbid_tag, StatusCode::FORBIDDEN);

    let (st_forbid_mod, _) = send(
        state,
        Method::PUT,
        "/api/admin/modules/osc",
        Some(&alice),
        Some(json!({ "tags": ["analog"] })),
    )
    .await;
    assert_eq!(st_forbid_mod, StatusCode::FORBIDDEN);

    // Free-text tags and out-of-bar audition notes are rejected.
    let patch_text = r#"Voltaflora patch 1 "Tag & Audition Test"
Voices 4
Add osc
Add env
Add vca
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
"#;
    let bad_tag = mcp_tool(
        state,
        &alice,
        "create_item",
        json!({
            "title": "Bad Tag Patch",
            "category": "Lead",
            "tags": ["totally-free-text-tag"],
            "agent_text": patch_text
        }),
    )
    .await;
    assert_eq!(bad_tag["isError"], true);

    let bad_audition = mcp_tool(
        state,
        &alice,
        "create_item",
        json!({
            "title": "Bad Audition Patch",
            "category": "Lead",
            "audition_notes": "Play C4 at 12 for 8",
            "agent_text": patch_text
        }),
    )
    .await;
    assert_eq!(bad_audition["isError"], true);

    // Admin creates & updates a managed tag with description, then merges/deletes.
    let created_tag = mcp_tool(
        state,
        &admin,
        "manage_tag",
        json!({
            "action": "create",
            "label": "Velvet Test",
            "group": "Character",
            "description": "Soft, rounded harmonic content with gentle high-end roll-off.",
            "sort_order": 55
        }),
    )
    .await;
    assert_eq!(
        created_tag["isError"], false,
        "create tag failed: {created_tag}"
    );
    assert_eq!(
        created_tag["structuredContent"]["result"]["description"],
        "Soft, rounded harmonic content with gentle high-end roll-off."
    );
    let tag_id = created_tag["structuredContent"]["result"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        created_tag["structuredContent"]["result"]["slug"],
        "velvet-test"
    );

    // Admin sets a category description and verifies list_categories returns it.
    let cats_res = mcp_tool(state, &admin, "list_categories", json!({ "kind": "patch" })).await;
    let bass_id = cats_res["structuredContent"]["result"]["categories"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "Bass")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let cat_desc_upd = mcp_tool(
        state,
        &admin,
        "manage_category",
        json!({
            "action": "update",
            "id": bass_id,
            "description": "Low-register monophonic or sub-focused synth voices meant for basslines."
        }),
    )
    .await;
    assert_eq!(cat_desc_upd["isError"], false);
    assert_eq!(
        cat_desc_upd["structuredContent"]["result"]["description"],
        "Low-register monophonic or sub-focused synth voices meant for basslines."
    );

    // Admin tags a module and searches patches by generator, hasControl, and moduleTag.
    let mod_upd = mcp_tool(
        state,
        &admin,
        "manage_module",
        json!({
            "action": "update_module",
            "slug": "osc",
            "tags": ["analog"]
        }),
    )
    .await;
    assert_eq!(mod_upd["isError"], false, "update_module failed: {mod_upd}");

    let (st_gen, gen_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&generator=osc",
        None,
        None,
    )
    .await;
    assert_eq!(st_gen, StatusCode::OK);
    let gen_resp: CatalogListResponse = serde_json::from_value(gen_val).expect("gen resp");
    assert!(!gen_resp.items.is_empty());
    assert!(gen_resp.items.iter().all(|it| {
        it.modules
            .iter()
            .any(|m| m.slug == "osc" && m.capabilities.is_generator)
    }));
    assert!(!gen_resp.facets.generators.is_empty());

    let (st_ctrl_yes, ctrl_yes_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&hasControl=true",
        None,
        None,
    )
    .await;
    assert_eq!(st_ctrl_yes, StatusCode::OK);
    let ctrl_yes: CatalogListResponse = serde_json::from_value(ctrl_yes_val).expect("ctrl yes");
    assert!(
        ctrl_yes
            .items
            .iter()
            .all(|it| { it.modules.iter().any(|m| m.capabilities.is_control) })
    );

    let (st_ctrl_no, ctrl_no_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&hasControl=false",
        None,
        None,
    )
    .await;
    assert_eq!(st_ctrl_no, StatusCode::OK);
    let ctrl_no: CatalogListResponse = serde_json::from_value(ctrl_no_val).expect("ctrl no");
    assert!(!ctrl_no.items.is_empty());
    assert!(
        ctrl_no
            .items
            .iter()
            .all(|it| { it.modules.iter().all(|m| !m.capabilities.is_control) })
    );

    let (st_mtag, mtag_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&moduleTag=analog",
        None,
        None,
    )
    .await;
    assert_eq!(st_mtag, StatusCode::OK);
    let mtag_resp: CatalogListResponse = serde_json::from_value(mtag_val).expect("mtag resp");
    assert!(!mtag_resp.items.is_empty());
    assert!(
        !mtag_resp.facets.module_categories.is_empty(),
        "module_categories facets should be populated"
    );
    assert!(
        mtag_resp
            .facets
            .module_tags
            .iter()
            .any(|b| b.value == "analog"),
        "module_tags facets should include analog"
    );

    // Clean up created tag.
    let del_tag = mcp_tool(
        state,
        &admin,
        "manage_tag",
        json!({ "action": "delete", "id": tag_id }),
    )
    .await;
    assert_eq!(del_tag["isError"], false);
}

async fn verify_tutorial_flag_and_default_exclusion(state: &ApiState) {
    let user = make_jwt("tut-user-sub", "tut_author", "tut@voltaflora.test");
    let patch_text = [
        "Voltaflora patch 1 \"Filter Lesson Patch\"",
        "Add osc as o1",
        "Add env as e1",
        "Add vca as v1",
        "Connect note.Pitch to o1.Pitch",
        "Connect note.Gate to e1.Gate",
        "Connect o1.Out to v1.In",
        "Connect e1.Env to v1.CV",
        "Connect v1.Out to strips.Main",
    ]
    .join("\n");

    let created = mcp_tool(
        state,
        &user,
        "create_item",
        json!({
            "title": "Filter Lesson Patch",
            "agent_text": patch_text,
            "visibility": "public",
            "is_tutorial": true
        }),
    )
    .await;
    assert_eq!(
        created["isError"], false,
        "create tutorial failed: {created}"
    );
    let created_payload = &created["structuredContent"]["result"];
    let slug = created_payload["item"]["slug"]
        .as_str()
        .expect("tutorial slug")
        .to_owned();
    assert_eq!(created_payload["item"]["isTutorial"], true);

    // Direct lookup works normally for tutorial items.
    let (st_get, get_val) = send(
        state,
        Method::GET,
        &format!("/api/public/items/{slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(st_get, StatusCode::OK);
    let detail: CatalogItemDetail = serde_json::from_value(get_val).expect("tutorial detail");
    assert!(detail.item.is_tutorial);

    // Default public list and MCP list_items exclude tutorial items.
    let (st_def, def_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&limit=100",
        None,
        None,
    )
    .await;
    assert_eq!(st_def, StatusCode::OK);
    let def_list: CatalogListResponse = serde_json::from_value(def_val).expect("default list");
    assert!(
        def_list
            .items
            .iter()
            .all(|i| i.slug != slug && !i.is_tutorial)
    );

    let mcp_def = mcp_tool(
        state,
        &user,
        "list_items",
        json!({ "kind": "patch", "limit": 100 }),
    )
    .await;
    assert_eq!(mcp_def["isError"], false);
    assert!(
        mcp_def["structuredContent"]["result"]["items"]
            .as_array()
            .expect("mcp items")
            .iter()
            .all(|i| i["slug"] != slug)
    );

    // includeTutorials=true includes tutorial items alongside normal items.
    let (st_inc, inc_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&includeTutorials=true&limit=100",
        None,
        None,
    )
    .await;
    assert_eq!(st_inc, StatusCode::OK);
    let inc_list: CatalogListResponse = serde_json::from_value(inc_val).expect("inc list");
    assert!(
        inc_list
            .items
            .iter()
            .any(|i| i.slug == slug && i.is_tutorial)
    );
    assert!(inc_list.items.iter().any(|i| !i.is_tutorial));

    // isTutorial=true returns only tutorial items.
    let (st_only, only_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&isTutorial=true&limit=100",
        None,
        None,
    )
    .await;
    assert_eq!(st_only, StatusCode::OK);
    let only_list: CatalogListResponse = serde_json::from_value(only_val).expect("only list");
    assert!(only_list.items.iter().any(|i| i.slug == slug));
    assert!(only_list.items.iter().all(|i| i.is_tutorial));

    // Toggling is_tutorial back to false makes it appear in default listings.
    let updated = mcp_tool(
        state,
        &user,
        "update_item",
        json!({ "id_or_slug": slug, "is_tutorial": false }),
    )
    .await;
    assert_eq!(
        updated["isError"], false,
        "update tutorial failed: {updated}"
    );
    assert_eq!(
        updated["structuredContent"]["result"]["item"]["isTutorial"],
        false
    );

    let (st_after, after_val) = send(
        state,
        Method::GET,
        "/api/public/items?kind=patch&limit=100",
        None,
        None,
    )
    .await;
    assert_eq!(st_after, StatusCode::OK);
    let after_list: CatalogListResponse = serde_json::from_value(after_val).expect("after list");
    assert!(
        after_list
            .items
            .iter()
            .any(|i| i.slug == slug && !i.is_tutorial)
    );

    // Clean up test item.
    let del = mcp_tool(state, &user, "delete_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(del["isError"], false);
}

async fn list_slugs(state: &ApiState, path: &str, token: Option<&str>) -> Vec<String> {
    let (status, body) = send(state, Method::GET, path, token, None).await;
    assert_eq!(status, StatusCode::OK, "{path}: {body}");
    let items = body["items"].as_array().expect("items").clone();
    items
        .iter()
        .map(|i| i["slug"].as_str().expect("slug").to_owned())
        .collect()
}

async fn verify_link_sharing_is_openable_but_unlisted(pool: &PgPool, state: &ApiState) {
    let owner = make_jwt("link-owner", "link_owner", "link-owner@voltaflora.test");
    let stranger = make_jwt("link-stranger", "link_stranger", "link-str@voltaflora.test");
    let markdown = include_str!("../../frontend/public/example.project.md");
    let text = markdown.split("```").nth(1).expect("fenced document");
    let text = text.split_once('\n').expect("fence line").1;
    let public_total = |body: &Value| body["total"].as_i64().expect("total");
    let (_, before) = send(state, Method::GET, "/api/public/items", None, None).await;

    let made = mcp_tool(
        state,
        &owner,
        "create_item",
        json!({ "title": "Zanzibar Handoff", "agent_text": text, "visibility": "link" }),
    )
    .await;
    assert_eq!(made["isError"], false, "{made}");
    let slug = made["structuredContent"]["result"]["item"]["slug"]
        .as_str()
        .expect("slug")
        .to_owned();
    // The title alone must not lead anyone to it.
    assert!(slug.starts_with("zanzibar-handoff-") && slug.len() >= "zanzibar-handoff-".len() + 32);

    // Anyone holding the link gets the project and each of its parts.
    let item_path = format!("/api/public/items/{slug}");
    let (status, detail) = send(state, Method::GET, &item_path, None, None).await;
    assert_eq!(status, StatusCode::OK);
    let parts = detail["subComponents"].as_array().expect("parts");
    assert!(!parts.is_empty());
    for part in parts {
        let sha = part["sha256"].as_str().expect("part id");
        let path = format!("/api/public/components/{sha}/bundle");
        let (status, _) = send(state, Method::GET, &path, None, None).await;
        assert_eq!(status, StatusCode::OK);
    }
    let og: Option<String> =
        sqlx::query_scalar("SELECT title FROM public_catalog_og WHERE slug = $1")
            .bind(&slug)
            .fetch_optional(pool)
            .await
            .expect("og");
    assert_eq!(og.as_deref(), Some("Zanzibar Handoff"));

    // Nobody finds it by looking, and it changes no public count.
    let (_, after) = send(state, Method::GET, "/api/public/items", None, None).await;
    assert_eq!(public_total(&after), public_total(&before));
    assert_eq!(after["facets"], before["facets"]);
    for token in [None, Some(stranger.as_str())] {
        let base = if token.is_some() {
            "/api/items"
        } else {
            "/api/public/items"
        };
        let path = format!("{base}?q=zanzibar&scope=all&includeTutorials=true");
        assert!(list_slugs(state, &path, token).await.is_empty());
    }
    let mine = list_slugs(state, "/api/items?scope=mine", Some(&owner)).await;
    assert_eq!(mine, [slug.clone()]);

    // Listing it keeps the link people already have, and so does unlisting it.
    for (visibility, listed) in [("public", true), ("link", false)] {
        let args = json!({ "id_or_slug": slug, "visibility": visibility });
        let updated = mcp_tool(state, &owner, "update_item", args).await;
        assert_eq!(updated["isError"], false, "{updated}");
        let found = list_slugs(state, "/api/public/items?q=zanzibar", None).await;
        assert_eq!(found == [slug.clone()], listed);
    }

    // A private item was addressed by its title, so sharing it needs a new address.
    let private = json!({ "title": "Quiet Draft", "agent_text": text });
    let made = mcp_tool(state, &owner, "create_item", private).await;
    let old = made["structuredContent"]["result"]["item"]["slug"].clone();
    assert_eq!(old, "quiet-draft");
    let args = json!({ "id_or_slug": old, "visibility": "link" });
    let shared = mcp_tool(state, &owner, "update_item", args).await;
    let new = shared["structuredContent"]["result"]["item"]["slug"].as_str();
    assert!(new.expect("slug").len() >= "quiet-draft-".len() + 32);
}
