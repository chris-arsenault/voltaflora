use base64::Engine;
use lambda_http::{
    Body,
    http::{Method, Request, StatusCode},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row, postgres::PgPoolOptions};
use std::{collections::HashSet, io::Read};
use testcontainers_modules::{
    postgres::Postgres,
    testcontainers::{ImageExt, runners::AsyncRunner},
};
use voltaflora::{
    agent_text::TextMetrics,
    api::{ApiState, gzip_text, handle_request},
    db, delay_upgrade, legacy,
    models::{CatalogItemDetail, CatalogListResponse},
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
const MIG_010: &str = include_str!("../../db/migrations/010_documents.sql");
const MIG_011: &str = include_str!("../../db/migrations/011_patch_variations.sql");
const MIG_012: &str = include_str!("../../db/migrations/012_one_delay.sql");
const MIG_013: &str = include_str!("../../db/migrations/013_spectrum_bins.sql");
const ROLL_001: &str = include_str!("../../db/migrations/rollback/001_catalog.sql");
const ROLL_002: &str = include_str!("../../db/migrations/rollback/002_official_catalog.sql");
const ROLL_003: &str = include_str!("../../db/migrations/rollback/003_gzip_agent_text.sql");
const ROLL_004: &str = include_str!("../../db/migrations/rollback/004_official_og_author.sql");
const ROLL_005: &str = include_str!("../../db/migrations/rollback/005_catalog_categories.sql");
const ROLL_006: &str = include_str!("../../db/migrations/rollback/006_tags_audition_modules.sql");
const ROLL_007: &str = include_str!("../../db/migrations/rollback/007_item_is_tutorial.sql");
const ROLL_008: &str = include_str!("../../db/migrations/rollback/008_tutorial_workspace.sql");
const ROLL_009: &str = include_str!("../../db/migrations/rollback/009_link_sharing.sql");
const ROLL_010: &str = include_str!("../../db/migrations/rollback/010_documents.sql");
const ROLL_011: &str = include_str!("../../db/migrations/rollback/011_patch_variations.sql");

const ROLL_012: &str = include_str!("../../db/migrations/rollback/012_one_delay.sql");
const ROLL_013: &str = include_str!("../../db/migrations/rollback/013_spectrum_bins.sql");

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
    sqlx::raw_sql(MIG_010).execute(pool).await.expect("010 up");
    sqlx::raw_sql(MIG_011).execute(pool).await.expect("011 up");
    sqlx::raw_sql(MIG_012).execute(pool).await.expect("012 up");
    sqlx::raw_sql(MIG_013).execute(pool).await.expect("013 up");
    sqlx::raw_sql(ROLL_013)
        .execute(pool)
        .await
        .expect("013 down");
    sqlx::raw_sql(ROLL_012)
        .execute(pool)
        .await
        .expect("012 down");
    sqlx::raw_sql(ROLL_011)
        .execute(pool)
        .await
        .expect("011 down");
    sqlx::raw_sql(ROLL_010)
        .execute(pool)
        .await
        .expect("010 down");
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

/// Commands in any order, without the line that says which item they came from.
fn sorted_lines(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text
        .lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("From "))
        .collect();
    lines.sort_unstable();
    lines
}

/// A private item another user saved before module names were readable.
async fn insert_old_private_item(pool: &PgPool) {
    let text = "Voltaflora project 1 \"Component\"\nMaster volume 0.5\nActive bank A\n\n\
                Patch \"Old Glass\"\nVoices 4\nSend A sendin_0a1b2c3d sendout_4e5f6a7b\n\
                Add osc as osc_11112222\nAdd filter as filter_33334444\nAdd chorus as chorus_55556666 in A\n\n\
                Connect note.Pitch to osc_11112222.Pitch\nConnect osc_11112222.Out to filter_33334444.In\n\
                Connect filter_33334444.Out to instrument\n\
                Connect sendin_0a1b2c3d.Stereo to chorus_55556666.In\nConnect chorus_55556666.Out to sendout_4e5f6a7b.In\n\n\
                Sketch \"Old Verse\"\nTempo 120\nBars 1\nPlay C4 at 1\n";
    let sha = Sha256::digest(text.as_bytes()).to_vec();
    sqlx::query("INSERT INTO users (sub, handle) VALUES ('sub-old-owner', 'oldowner')")
        .execute(pool)
        .await
        .expect("old user");
    sqlx::query(
        "INSERT INTO components (sha256, kind_code, own_bytes, raw_size) VALUES ($1, 0, $2, $3)",
    )
    .bind(&sha)
    .bind(gzip_text(text).expect("gzip"))
    .bind(i32::try_from(text.len()).expect("size"))
    .execute(pool)
    .await
    .expect("old component");
    sqlx::query(
        "INSERT INTO catalog_items (slug, owner_sub, kind_code, root_sha256, title, category)
         SELECT 'old-glass', 'sub-old-owner', 0, $1, 'Old Glass', min(name)
         FROM catalog_categories WHERE kind_code = 0",
    )
    .bind(&sha)
    .execute(pool)
    .await
    .expect("old item");
}

async fn verify_old_items_become_documents(pool: &PgPool, state: &ApiState) {
    insert_old_private_item(pool).await;
    let items: i64 = sqlx::query_scalar("SELECT count(*) FROM catalog_items")
        .fetch_one(pool)
        .await
        .expect("count");
    let copied = legacy::copy_components_to_documents(pool)
        .await
        .expect("copy");
    assert_eq!(i64::try_from(copied).expect("count"), items);
    // Starting again finds nothing left to do.
    let again = legacy::copy_components_to_documents(pool).await;
    assert_eq!(again.expect("second start"), 0);
    let converted = delay_upgrade::upgrade_stored_delays(pool).await;
    assert!(converted.expect("old delays") >= 25);
    let left = delay_upgrade::upgrade_stored_delays(pool).await;
    assert_eq!(left.expect("second start"), 0);

    let owner = make_jwt("sub-old-owner", "oldowner", "old@voltaflora.test");
    let (status, old) = send(
        state,
        Method::GET,
        "/api/items/old-glass/document",
        Some(&owner),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let text = old["agentText"].as_str().expect("text");
    assert!(text.starts_with("Voltaflora project 1 \"Old Glass\"\n"));
    for line in [
        "Send A",
        "Add osc",
        "Add filter",
        "Add chorus in A",
        "Connect Ain.Stereo to chorus.In",
    ] {
        assert!(text.lines().any(|l| l == line), "{line} missing in\n{text}");
    }
    let path = "/api/public/items/old-glass/document";
    let (status, _) = send(state, Method::GET, path, None, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let rows = sqlx::query(
        "SELECT i.slug, encode(i.root_sha256, 'hex') AS sha, c.own_bytes, d.*
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         JOIN documents d ON d.item_id = i.id
         WHERE i.is_official",
    )
    .fetch_all(pool)
    .await
    .expect("official rows");
    assert!(rows.len() >= 35, "got {}", rows.len());
    let mut projects = 0;
    for row in rows {
        let slug: String = row.get("slug");
        let mut original = String::new();
        flate2::read::GzDecoder::new(row.get::<Vec<u8>, _>("own_bytes").as_slice())
            .read_to_string(&mut original)
            .expect("gunzip");
        let original = legacy::narrow_bins(&delay_upgrade::upgrade_delays(&original));
        let base = format!("/api/public/items/{slug}/document");
        let (_, whole) = send(state, Method::GET, &base, None, None).await;
        let text = whole["agentText"].as_str().expect("text").to_owned();
        assert_eq!(sorted_lines(&text), sorted_lines(&original), "{slug}");
        voltaflora::agent_parser::parse_and_validate_agent_text(&text)
            .unwrap_or_else(|e| panic!("{slug} rebuilt to invalid text: {e}"));

        let kind = whole["kind"].as_str().expect("kind");
        let m = TextMetrics::measure(kind, &original);
        assert_eq!(row.get::<i16, _>("module_count"), m.module_count, "{slug}");
        assert_eq!(row.get::<i16, _>("wire_count"), m.wire_count, "{slug}");
        assert_eq!(row.get::<i32, _>("note_count"), m.note_count, "{slug}");
        if kind == "project" {
            projects += 1;
            let stored: i64 =
                sqlx::query_scalar("SELECT count(*) FROM documents WHERE project_id = $1")
                    .bind(row.get::<uuid::Uuid, _>("id"))
                    .fetch_one(pool)
                    .await
                    .expect("parts");
            assert!(stored >= 2, "{slug} was stored whole");
        }

        // Every part loads, and only by its address inside this item.
        let detail_path = format!("/api/public/items/{slug}");
        let (_, detail) = send(state, Method::GET, &detail_path, None, None).await;
        for part in detail["parts"].as_array().expect("parts") {
            let part = part["part"].as_str().expect("address");
            let (status, text) = send(
                state,
                Method::GET,
                &format!("{base}?part={part}"),
                None,
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{slug} {part}");
            voltaflora::agent_parser::parse_and_validate_agent_text(
                text["agentText"].as_str().expect("part text"),
            )
            .unwrap_or_else(|e| panic!("{slug} {part}: {e}"));
        }
        let missing = format!("{base}?part=pad-99");
        let (status, _) = send(state, Method::GET, &missing, None, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        // Older embeds keep working with the hash they pinned.
        let sha: String = row.get("sha");
        let pinned = format!("/api/public/components/{sha}/bundle");
        let (status, bundle) = send(state, Method::GET, &pinned, None, None).await;
        assert_eq!(status, StatusCode::OK, "{slug}");
        assert_eq!(bundle["rootSha256"], sha);
        assert_eq!(bundle["components"][0]["sha256"], sha);
    }
    assert!(projects >= 5, "got {projects} projects");
    verify_part_links_survive(pool, state).await;
}

/// Every part that used to link to a listed item still links to one.
async fn verify_part_links_survive(pool: &PgPool, state: &ApiState) {
    let before: Vec<(String, String)> = sqlx::query_as(
        "SELECT DISTINCT i.slug, linked.slug
         FROM catalog_items i
         JOIN component_refs r ON r.parent_sha256 = i.root_sha256
         JOIN catalog_items linked ON linked.root_sha256 = r.child_sha256
         WHERE i.is_official AND linked.visibility = 'public'",
    )
    .fetch_all(pool)
    .await
    .expect("old links");
    assert!(!before.is_empty());
    let mut after = HashSet::new();
    let slugs: HashSet<&String> = before.iter().map(|(slug, _)| slug).collect();
    for slug in slugs {
        let path = format!("/api/public/items/{slug}");
        let (_, detail) = send(state, Method::GET, &path, None, None).await;
        for part in detail["parts"].as_array().expect("parts") {
            if let Some(linked) = part["linkedItemSlug"].as_str() {
                after.insert((slug.clone(), linked.to_owned()));
            }
        }
    }
    let lost: Vec<_> = before.iter().filter(|l| !after.contains(l)).collect();
    assert!(lost.is_empty(), "links lost: {lost:?}");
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
        detail.parts.iter().any(|s| s.part == "kit-bus"
            && s.linked_item_slug.as_deref() == Some("wide-ensemble-chorus"))
    );
    assert!(detail.parts.iter().any(|s| s.part.starts_with("pad-")));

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

    let hall_path = "/api/public/items/cathedral-hall/document";
    let (_, hall) = send(state, Method::GET, hall_path, None, None).await;
    let hall_text = hall["agentText"].as_str().expect("text").to_owned();

    for bad in ["", "Voltaflora song 1 \"X\"\n", "Add osc\n"] {
        let body = json!({ "title": "Broken", "agentText": bad });
        let (status, _) = send(state, Method::POST, "/api/items", Some(&alice), Some(body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad:?}");
    }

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
            "agentText": hall_text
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

    // Alice deletes her copy; the official Cathedral Hall stays.
    let (del_st, _) = send(
        state,
        Method::DELETE,
        &format!("/api/items/{item_id}"),
        Some(&alice),
        None,
    )
    .await;
    assert_eq!(del_st, StatusCode::NO_CONTENT);

    let (official_still_ok, _) = send(state, Method::GET, hall_path, None, None).await;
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

    verify_old_items_become_documents(&pool, &state).await;
    verify_search_facets_lineage_and_og(&pool, &state).await;
    verify_boundary_rejections_and_user_crud(&state).await;
    verify_mcp_protocol_and_crud(&state).await;
    verify_admin_rbac_and_official_publishing(&pool, &state).await;
    verify_managed_categories_and_facets(&state).await;
    verify_tags_audition_modules_and_search(&state).await;
    verify_tutorial_flag_and_default_exclusion(&state).await;
    verify_link_sharing_is_openable_but_unlisted(&pool, &state).await;
    verify_variations_share_one_entry(&pool, &state).await;
    verify_variations_outlive_their_original(&pool, &state).await;
    verify_hidden_originals_stay_hidden(&state).await;
    verify_old_delays_are_converted_with_their_families(&pool, &state).await;
    verify_a_moving_delay_time_keeps_its_bend(&pool, &state).await;
    verify_stored_bins_keep_their_frequency(&pool, &state).await;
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
    assert_eq!(list_tools["result"]["tools"].as_array().unwrap().len(), 18);

    // MCP resources (guide, module reference, examples) and full doc URLs in doc tools.
    let (res_list_st, res_list) = mcp_call(
        state,
        &alice,
        json!({ "jsonrpc": "2.0", "id": 7, "method": "resources/list" }),
    )
    .await;
    assert_eq!(res_list_st, StatusCode::OK);
    let resources = res_list["result"]["resources"].as_array().unwrap();
    let integration_uri = "https://voltaflora.ahara.io/INTEGRATION.md";
    assert!(resources.iter().any(|doc| doc["uri"] == integration_uri));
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

    let integration = mcp_tool(
        state,
        &alice,
        "get_guide",
        json!({ "topic": "integration" }),
    )
    .await;
    assert_eq!(integration["isError"], false);
    let guide = &integration["structuredContent"]["result"];
    assert_eq!(guide["url"], integration_uri);
    assert_eq!(guide["markdown"], include_str!("../../INTEGRATION.md"));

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

    let sub_roles: Vec<&str> = created_res["parts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["part"].as_str().unwrap())
        .collect();
    assert!(
        sub_roles.contains(&"instrument-1"),
        "sub_roles={sub_roles:?}"
    );
    assert!(sub_roles.contains(&"send-a"), "sub_roles={sub_roles:?}");
    assert!(sub_roles.contains(&"sketch"), "sub_roles={sub_roles:?}");

    // Bob cannot see Alice's private item.
    let bob_denied = mcp_tool(state, &bob, "get_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(bob_denied["isError"], true);
    assert_eq!(bob_denied["structuredContent"]["code"], "not_found");

    let denied = mcp_tool(state, &bob, "render_mp3", json!({ "id_or_slug": slug })).await;
    assert_eq!(denied["structuredContent"]["code"], "not_found");
    for args in [
        json!({}),
        json!({"agent_text":project_text, "id_or_slug":slug}),
        json!({"agent_text":project_text, "mode":"wav"}),
        json!({"agent_text":project_text, "normalize":true}),
        json!({"agent_text":project_text, "mode":"download", "normalize":"loud"}),
        json!({"render_id":"b727fce0-cab9-4b86-9d44-fe385eb9b4e9"}),
        json!({"agent_text":"Voltaflora patch 1 \"Bad\"\nAdd bogus"}),
    ] {
        let error = mcp_tool(state, &alice, "render_mp3", args).await;
        assert_eq!(error["isError"], true);
        assert_eq!(error["structuredContent"]["code"], "invalid_input");
    }

    // Alice reads plain agent_text and a decomposed sub-component.
    let alice_got = mcp_tool(state, &alice, "get_item", json!({ "id_or_slug": slug })).await;
    assert_eq!(alice_got["isError"], false);
    assert!(
        alice_got["structuredContent"]["result"]["agentText"]
            .as_str()
            .unwrap()
            .contains("Voltaflora project 1 \"MCP Sunset\"")
    );
    let send_part = created_res["parts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["kind"] == "fx")
        .unwrap()["part"]
        .as_str()
        .unwrap()
        .to_owned();
    let fx_comp = mcp_tool(
        state,
        &alice,
        "get_item_part",
        json!({ "id_or_slug": slug, "part": send_part }),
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

    // The bundle that older embeds read holds the same text.
    let path = format!("/api/public/items/{slug}/bundle");
    let (http_st, http_bundle) = send(state, Method::GET, &path, None, None).await;
    assert_eq!(http_st, StatusCode::OK);
    assert_eq!(
        http_bundle["rootSha256"],
        http_bundle["components"][0]["sha256"]
    );
    assert_eq!(http_bundle["components"][0]["kind"], "project");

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
    let parts = detail["parts"].as_array().expect("parts");
    assert!(!parts.is_empty());
    for part in parts {
        let address = part["part"].as_str().expect("address");
        let path = format!("{item_path}/document?part={address}");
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
    assert_eq!(mine, [slug.as_str()]);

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

fn bass(from: Option<&str>, cutoff: u32, extra: &str) -> String {
    let from = from.map_or(String::new(), |slug| format!("From \"{slug}\"\n"));
    format!(
        "Voltaflora patch 1 \"Bass\"\n{from}Voices 2\nAdd osc\nAdd filter\nSet filter.Cutoff to {cutoff}\n{extra}\n\
         Connect note.Pitch to osc.Pitch\nConnect osc.Out to filter.In\nConnect filter.Out to instrument\n"
    )
}

async fn create(
    state: &ApiState,
    token: &str,
    title: &str,
    visibility: &str,
    text: &str,
) -> String {
    let category = if text.contains("\nSketch ") {
        "Experimental"
    } else {
        "Bass"
    };
    let body = json!({
        "title": title, "category": category, "visibility": visibility, "agentText": text,
    });
    let (status, made) = send(state, Method::POST, "/api/items", Some(token), Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    made["item"]["slug"].as_str().expect("slug").to_owned()
}

async fn change_text(state: &ApiState, token: &str, slug: &str, text: &str) {
    let path = format!("/api/items/{slug}");
    let body = Some(json!({ "agentText": text }));
    let (status, saved) = send(state, Method::PUT, &path, Some(token), body).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
}

async fn detail(state: &ApiState, token: Option<&str>, slug: &str) -> Value {
    let base = if token.is_some() {
        "/api/items"
    } else {
        "/api/public/items"
    };
    let (status, body) = send(state, Method::GET, &format!("{base}/{slug}"), token, None).await;
    assert_eq!(status, StatusCode::OK, "{slug}: {body}");
    body
}

async fn text_of(state: &ApiState, token: Option<&str>, address: &str) -> String {
    let base = if token.is_some() {
        "/api/items"
    } else {
        "/api/public/items"
    };
    let (slug, query) = address.split_once('?').unwrap_or((address, ""));
    let path = format!("{base}/{slug}/document?{query}");
    let (status, body) = send(state, Method::GET, &path, token, None).await;
    assert_eq!(status, StatusCode::OK, "{address}: {body}");
    body["agentText"].as_str().expect("text").to_owned()
}

async fn stored(pool: &PgPool, slug: &str) -> (Option<String>, String) {
    sqlx::query_as(
        "SELECT oi.slug, d.body FROM catalog_items i JOIN documents d ON d.item_id = i.id
         LEFT JOIN documents o ON o.id = d.original_id
         LEFT JOIN catalog_items oi ON oi.id = o.item_id WHERE i.slug = $1",
    )
    .bind(slug)
    .fetch_one(pool)
    .await
    .expect("stored document")
}

async fn listed_total(state: &ApiState) -> i64 {
    let (_, body) = send(state, Method::GET, "/api/public/items", None, None).await;
    body["total"].as_i64().expect("total")
}

/// Puts back the text an earlier version stored, which the API no longer accepts.
async fn store_old_delay(pool: &PgPool, slug: &str) {
    let changed = sqlx::query(
        r"UPDATE documents d SET
            body = regexp_replace(replace(replace(replace(d.body,
                'Add delay', 'Add syncdelay'),
                'Configure delay.sync true', 'Set delay.Left to 1/8'),
                'delay.Pair', 'delay.Out'),
                '\mdelay\.', 'syncdelay.', 'g'),
            module_slugs = array_replace(d.module_slugs, 'delay', 'syncdelay')
         WHERE d.item_id = (SELECT id FROM catalog_items WHERE slug = $1)
            OR d.project_id = (SELECT p.id FROM documents p JOIN catalog_items i
                ON i.id = p.item_id WHERE i.slug = $1)",
    )
    .bind(slug)
    .execute(pool)
    .await
    .expect("old text");
    assert!(changed.rows_affected() > 0);
}

fn echoing(from: Option<&str>, cross: &str) -> String {
    let from = from.map_or(String::new(), |slug| format!("From \"{slug}\"\n"));
    format!(
        "Voltaflora patch 1 \"Echo\"\n{from}Send A\nAdd osc\nAdd delay in A\n\
         Configure delay.sync true\nSet delay.Feedback to 0.6\nSet delay.Cross to {cross}\n\
         Connect note.Pitch to osc.Pitch\nConnect osc.Out to instrument\n\
         Connect Ain.Stereo to delay.In\nConnect delay.Pair to Aout.In\n"
    )
}

async fn verify_old_delays_are_converted_with_their_families(pool: &PgPool, state: &ApiState) {
    let owner = make_jwt("delay-owner", "delay_owner", "delay-owner@voltaflora.test");
    let root = create(
        state,
        &owner,
        "Wombat Echo",
        "private",
        &echoing(None, "0.5"),
    )
    .await;
    let copy = echoing(Some(&root), "0.9");
    let variation = create(state, &owner, "Wombat Echo Wide", "private", &copy).await;
    let project = format!(
        "{}\nSketch \"Loop\"\nTempo 120\nBars 1\n",
        echoing(None, "0.2").replace(
            "Voltaflora patch 1 \"Echo\"\n",
            "Voltaflora project 1 \"Echo\"\n\nPatch \"Echo\"\n"
        )
    );
    let project = create(state, &owner, "Wombat Song", "private", &project).await;
    assert_eq!(stored(pool, &variation).await.0, Some(root.clone()));
    for slug in [&root, &variation, &project] {
        store_old_delay(pool, slug).await;
    }
    assert!(
        text_of(state, Some(&owner), &variation)
            .await
            .contains("Add syncdelay in A")
    );

    let converted = delay_upgrade::upgrade_stored_delays(pool).await;
    assert_eq!(converted.expect("convert"), 3);
    // Starting again finds nothing left to do.
    let again = delay_upgrade::upgrade_stored_delays(pool).await;
    assert_eq!(again.expect("second start"), 0);

    for (slug, cross) in [(&root, "0.5"), (&variation, "0.9"), (&project, "0.2")] {
        let text = text_of(state, Some(&owner), slug).await;
        for line in [
            "Add delay in A",
            "Configure delay.sync true",
            "Set delay.Feedback to 0.6",
            "Set delay.Division to 1/8",
            "Set delay.Mix to 0.32",
            &format!("Set delay.Cross to {cross}"),
            "Connect delay.Pair to Aout.In",
        ] {
            assert!(text.lines().any(|l| l == line), "{line} missing in\n{text}");
        }
        assert!(!text.contains("syncdelay"), "{text}");
    }
    let (original, change) = stored(pool, &variation).await;
    assert_eq!(original, Some(root));
    assert!(change.contains("+Set delay.Cross to 0.9"), "{change}");
    assert!(!change.contains("Configure"), "{change}");

    let (_, found) = send(
        state,
        Method::GET,
        "/api/items?scope=mine&q=wombat",
        Some(&owner),
        None,
    )
    .await;
    let modules = found["facets"]["modules"].as_array().expect("modules");
    assert!(modules.iter().any(|m| m["value"] == "delay"), "{modules:?}");
    assert!(modules.iter().all(|m| m["value"] != "syncdelay"));
}

async fn verify_a_moving_delay_time_keeps_its_bend(pool: &PgPool, state: &ApiState) {
    let owner = make_jwt("delay-owner", "delay_owner", "delay-owner@voltaflora.test");
    let text = |map: &str| {
        format!(
            "Voltaflora patch 1 \"Echo\"\nAdd lfo\nAdd osc\nAdd delay\nSet delay.Time to 200\n\
             Connect note.Pitch to osc.Pitch\nConnect osc.Out to delay.In\n\
             Connect delay.Out to instrument\nMap lfo.Out to delay.{map} by 0.1\n"
        )
    };
    let moving = create(state, &owner, "Numbat Sway", "private", &text("Time")).await;
    let still = create(state, &owner, "Numbat Still", "private", &text("Mix")).await;
    for _ in 0..2 {
        sqlx::raw_sql(MIG_012).execute(pool).await.expect("012");
    }
    let moving = text_of(state, Some(&owner), &moving).await;
    assert_eq!(
        moving
            .matches("Set delay.Type to Tape\nSet delay.Age to 0\n")
            .count(),
        1
    );
    voltaflora::agent_parser::parse_and_validate_agent_text(&moving).expect("valid");
    let still = text_of(state, Some(&owner), &still).await;
    assert!(!still.contains("Tape"), "{still}");
}

/// Runs last, because it converts every stored bin a second time.
async fn verify_stored_bins_keep_their_frequency(pool: &PgPool, state: &ApiState) {
    let owner = make_jwt("bin-owner", "bin_owner", "bin-owner@voltaflora.test");
    let rack = |set: &str| {
        format!(
            "Add osc\nAdd band\n{set}Connect note.Pitch to osc.Pitch\n\
             Connect osc.Out to band.In\nConnect osc.Out to instrument\n"
        )
    };
    let patch = |from: &str, set: &str| format!("Voltaflora patch 1 \"Bins\"\n{from}{}", rack(set));
    let project = format!(
        "Voltaflora project 1 \"Bins\"\n\nPatch \"Bins\"\n{}\nSketch \"Loop\"\nTempo 120\nBars 1\n",
        rack("Set band.Bin to 7\n")
    );
    let save = async |title: &str, text: &str| create(state, &owner, title, "private", text).await;
    let root = save("Bilby Bins", &patch("", "Set band.Bin to 2\n")).await;
    let from = format!("From \"{root}\"\n");
    let variation = save("Bilby Tweak", &patch(&from, "Set band.Bin to 5\n")).await;
    let project = save("Bilby Song", &project).await;
    let unset = save("Bilby Default", &patch("", "")).await;
    let knob = save("Bilby Knob", &patch("", "Set band.Bin to 1 normalized\n")).await;
    assert_eq!(stored(pool, &variation).await.0, Some(root.clone()));

    sqlx::raw_sql(MIG_013).execute(pool).await.expect("013");
    // The schema check must not convert again.
    db::ensure_local_schema(pool).await.expect("second start");
    for (slug, bin) in [
        (&root, 128),
        (&variation, 320),
        (&project, 448),
        (&unset, 192),
        (&knob, 2048),
    ] {
        let text = text_of(state, Some(&owner), slug).await;
        let bins: Vec<_> = text.lines().filter(|l| l.contains(".Bin to")).collect();
        assert_eq!(bins, [format!("Set band.Bin to {bin}")], "{text}");
        voltaflora::agent_parser::parse_and_validate_agent_text(&text).expect("valid");
    }
}

async fn verify_variations_share_one_entry(pool: &PgPool, state: &ApiState) {
    let owner = make_jwt("vary-owner", "vary_owner", "vary-owner@voltaflora.test");
    let other = make_jwt("vary-other", "vary_other", "vary-other@voltaflora.test");
    let before = listed_total(state).await;
    let root = create(state, &owner, "Quokka Bass", "public", &bass(None, 900, "")).await;
    let mut last = root.clone();
    for n in 1..=100 {
        // Each one starts from the one before, and still points at the root.
        let text = bass(Some(&last), 900 + n, "");
        last = create(state, &other, &format!("Quokka Tweak {n}"), "public", &text).await;
    }
    assert_eq!(listed_total(state).await, before + 1);
    assert_eq!(
        stored(pool, &last).await,
        (
            Some(root.clone()),
            "@4\n-Set filter.Cutoff to 900\n+Set filter.Cutoff to 1000\n".to_owned()
        )
    );

    // Counts in the filters follow the entries.
    let (_, kinds) = send(state, Method::GET, "/api/public/items?q=quokka", None, None).await;
    assert_eq!(kinds["total"], 1);
    assert_eq!(kinds["facets"]["kinds"][0]["count"], 1);
    assert_eq!(kinds["facets"]["modules"][0]["count"], 1);
    assert_eq!(kinds["items"][0]["slug"], root.as_str());
    assert_eq!(kinds["items"][0]["variationCount"], 100);

    // Searching for one variation leads to the original and says why.
    let (_, hit) = send(
        state,
        Method::GET,
        "/api/public/items?q=%22tweak%2042%22",
        None,
        None,
    )
    .await;
    assert_eq!(hit["items"][0]["slug"], root.as_str(), "{hit}");
    assert_eq!(hit["items"][0]["matchedVariation"], "Quokka Tweak 42");
    // An author's own list starts from what they made.
    let (_, by) = send(
        state,
        Method::GET,
        "/api/public/items?author=vary_other",
        None,
        None,
    )
    .await;
    assert_eq!(by["total"], 1);
    assert_eq!(by["items"][0]["title"], "Quokka Tweak 1");
    let (_, mine) = send(
        state,
        Method::GET,
        "/api/items?scope=mine",
        Some(&other),
        None,
    )
    .await;
    assert_eq!(mine["total"], 100);
    assert_eq!(mine["items"][0]["original"]["slug"], root.as_str());

    let page = detail(state, None, &root).await;
    let listed = page["variations"].as_array().expect("variations");
    assert_eq!(listed.len(), 100);
    assert_eq!(listed[0]["title"], "Quokka Tweak 1");
    assert_eq!(
        listed[0]["changes"],
        json!(["filter Cutoff: 900 Hz → 901 Hz"])
    );
    let page = detail(state, None, &last).await;
    assert_eq!(page["item"]["original"]["title"], "Quokka Bass");
    assert_eq!(page["changes"], json!(["filter Cutoff: 900 Hz → 1000 Hz"]));
    assert_eq!(page["variations"], json!([]));

    // Loading any of them names it, so the next save knows where it came from.
    assert_eq!(
        text_of(state, None, &last).await,
        bass(Some(&last), 1000, "").replace("\"Bass\"", "\"Quokka Tweak 100\"")
    );
    // Older embeds do not know that line.
    let (_, bundle) = send(
        state,
        Method::GET,
        &format!("/api/public/items/{last}/bundle"),
        None,
        None,
    )
    .await;
    assert_eq!(
        bundle["components"][0]["rawSize"],
        bass(None, 1000, "").len() + "Quokka Tweak 100".len() - "Bass".len()
    );

    // Another module makes it a patch of its own, and taking it out again does not.
    let grown = bass(Some(&root), 900, "Add vca");
    let new = create(state, &other, "Quokka Grown", "public", &grown).await;
    assert_eq!(listed_total(state).await, before + 2);
    assert_eq!(stored(pool, &new).await.0, None);
    // Saving an original over itself keeps it an original.
    change_text(state, &owner, &root, &bass(Some(&root), 900, "")).await;
    assert_eq!(stored(pool, &root).await.0, None);
    // A hand-written update that names nothing stays where it was.
    change_text(state, &other, &last, &bass(None, 1500, "")).await;
    assert_eq!(stored(pool, &last).await.0, Some(root.clone()));

    let checked = mcp_tool(state, &owner, "get_item", json!({ "id_or_slug": root })).await;
    let result = &checked["structuredContent"]["result"];
    assert_eq!(result["variations"].as_array().map(Vec::len), Some(100));
}

async fn verify_variations_outlive_their_original(pool: &PgPool, state: &ApiState) {
    let owner = make_jwt("heir-owner", "heir_owner", "heir-owner@voltaflora.test");
    let root = create(state, &owner, "Numbat Bass", "public", &bass(None, 500, "")).await;
    let first = create(
        state,
        &owner,
        "Numbat One",
        "public",
        &bass(Some(&root), 600, ""),
    )
    .await;
    let second = create(
        state,
        &owner,
        "Numbat Two",
        "public",
        &bass(Some(&root), 700, "Set filter.Res to 0.1"),
    )
    .await;
    let section = |cutoff: u32, from: &str| {
        let text = bass(Some(from), cutoff, "");
        text.split_once('\n').expect("header").1.to_owned()
    };
    let project = format!(
        "Voltaflora project 1 \"Song\"\nMaster volume 0.6\n\nPatch \"Low\"\n{}\nInstrument 2 \"High\"\n{}\n\
         Sketch \"Verse\"\nTempo 120\nBars 1\nMeter 4/4\nPlay C4 at 1\n",
        section(800, &root),
        section(500, &root),
    );
    let song = create(state, &owner, "Numbat Song", "link", &project).await;

    let page = detail(state, None, &song).await;
    let parts = page["parts"].as_array().expect("parts");
    assert_eq!(parts[0]["part"], "instrument-1");
    assert_eq!(parts[0]["original"]["slug"], root.as_str());
    // An unchanged instrument is the listed patch itself.
    assert_eq!(parts[1]["linkedItemSlug"], root.as_str());
    assert!(parts[1].get("original").is_none());
    let kept: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM documents d JOIN documents p ON p.id = d.project_id
         JOIN catalog_items i ON i.id = p.item_id WHERE i.slug = $1 AND d.original_id IS NOT NULL",
    )
    .bind(&song)
    .fetch_one(pool)
    .await
    .expect("parts kept as variations");
    assert_eq!(kept, 2);

    // Lines as a person would compare them: without the address of the original.
    let sounds = async || {
        let part = format!("{song}?part=instrument-1");
        let mut all = Vec::new();
        for address in [first.as_str(), &second, &song, &part] {
            let text = text_of(state, None, address).await;
            all.push(
                text.lines()
                    .filter(|l| !l.starts_with("From "))
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
        }
        all
    };
    let before = sounds().await;

    // New settings on the original.
    change_text(
        state,
        &owner,
        &root,
        &bass(None, 5000, "Set filter.Drive to 0.4"),
    )
    .await;
    assert_eq!(sounds().await, before);
    assert_eq!(stored(pool, &first).await.0, Some(root.clone()));
    let page = detail(state, None, &root).await;
    assert_eq!(
        page["variations"][0]["changes"],
        json!(["filter Cutoff: 5000 Hz → 600 Hz", "filter Drive: 40% → 0%"])
    );

    // Different modules: the oldest variation takes over.
    change_text(state, &owner, &root, &bass(None, 5000, "Add vca")).await;
    assert_eq!(sounds().await, before);
    assert_eq!(stored(pool, &first).await.0, None);
    assert_eq!(stored(pool, &second).await.0, Some(first.clone()));
    let page = detail(state, None, &song).await;
    assert_eq!(page["parts"][0]["original"]["slug"], first.as_str());

    // Deleting originals one after another, until only the project is left.
    for (gone, left) in [(&first, vec![&second, &song]), (&second, vec![&song])] {
        let path = format!("/api/items/{gone}");
        let (status, _) = send(state, Method::DELETE, &path, Some(&owner), None).await;
        assert!(status.is_success(), "{status}");
        for slug in left {
            let text = text_of(state, None, slug).await;
            let plain: Vec<&str> = text.lines().filter(|l| !l.starts_with("From ")).collect();
            assert!(before.contains(&plain.join("\n")), "{slug} changed");
        }
    }
    let loose: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM documents d JOIN documents p ON p.id = d.project_id
         JOIN catalog_items i ON i.id = p.item_id WHERE i.slug = $1 AND d.original_id IS NOT NULL",
    )
    .bind(&song)
    .fetch_one(pool)
    .await
    .expect("whole parts");
    assert_eq!(loose, 0);
}

async fn verify_hidden_originals_stay_hidden(state: &ApiState) {
    let owner = make_jwt("hide-owner", "hide_owner", "hide-owner@voltaflora.test");
    let other = make_jwt("hide-other", "hide_other", "hide-other@voltaflora.test");
    let before = listed_total(state).await;
    let private = create(
        state,
        &owner,
        "Bilby Private",
        "private",
        &bass(None, 500, ""),
    )
    .await;
    let linked = create(state, &owner, "Bilby Linked", "link", &bass(None, 510, "")).await;

    // Naming someone else's private patch does nothing and says nothing.
    let guess = create(
        state,
        &other,
        "Bilby Guess",
        "private",
        &bass(Some(&private), 520, ""),
    )
    .await;
    assert!(
        detail(state, Some(&other), &guess).await["item"]
            .get("original")
            .is_none()
    );

    // Two public variations of a hidden patch still make one entry.
    for hidden in [&private, &linked] {
        let one = create(
            state,
            &owner,
            "Bilby One",
            "public",
            &bass(Some(hidden), 600, ""),
        )
        .await;
        let two = create(
            state,
            &owner,
            "Bilby Two",
            "public",
            &bass(Some(hidden), 700, ""),
        )
        .await;
        let (_, list) = send(state, Method::GET, "/api/public/items?q=bilby", None, None).await;
        let found = list["items"].as_array().expect("items");
        let entry = found
            .iter()
            .find(|i| i["slug"] == one.as_str())
            .expect("oldest is shown");
        assert_eq!(entry["variationCount"], 1);
        let page = detail(state, None, &one).await;
        assert_eq!(page["variations"][0]["slug"], two.as_str());
        assert_eq!(
            page["variations"][0]["changes"],
            json!(["filter Cutoff: 600 Hz → 700 Hz"])
        );
        let seen = format!("{page}{list}{}", text_of(state, None, &two).await);
        assert!(!seen.contains(hidden.as_str()), "{hidden} leaked");
        // Its owner still sees where it came from.
        let page = detail(state, Some(&owner), &one).await;
        assert_eq!(page["item"]["original"]["slug"], hidden.as_str());
    }
    assert_eq!(listed_total(state).await, before + 2);

    // A project must not hand out the address of a link-only patch either.
    let body = bass(Some(&linked), 900, "");
    let project = format!(
        "Voltaflora project 1 \"Song\"\n\nPatch \"Low\"\n{}\nSketch \"Verse\"\nTempo 120\nBars 1\nMeter 4/4\nPlay C4 at 1\n",
        body.split_once('\n').expect("header").1
    );
    let song = create(state, &owner, "Bilby Song", "link", &project).await;
    assert!(!text_of(state, None, &song).await.contains(&linked));
    assert!(
        !detail(state, None, &song)
            .await
            .to_string()
            .contains(&linked)
    );
    assert!(text_of(state, Some(&owner), &song).await.contains(&linked));
}
