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
const ROLL_001: &str = include_str!("../../db/migrations/rollback/001_catalog.sql");
const ROLL_002: &str = include_str!("../../db/migrations/rollback/002_official_catalog.sql");
const ROLL_003: &str = include_str!("../../db/migrations/rollback/003_gzip_agent_text.sql");

fn make_jwt(sub: &str, username: &str, email: &str) -> String {
    let header = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256"}"#);
    let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(
        json!({
            "sub": sub,
            "username": username,
            "email": email,
            "token_use": "access"
        })
        .to_string(),
    );
    format!("{header}.{payload}.sig")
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
            "tags": ["PrivateTag", "Reverb"],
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
}
