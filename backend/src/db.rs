use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use std::env;

const RDS_CA_BUNDLE: &[u8] = include_bytes!("../certs/rds-global-bundle.pem");
const MIGRATION_001: &str = include_str!("../../db/migrations/001_catalog.sql");
const MIGRATION_002: &str = include_str!("../../db/migrations/002_official_catalog.sql");
const MIGRATION_003: &str = include_str!("../../db/migrations/003_gzip_agent_text.sql");
const MIGRATION_004: &str = include_str!("../../db/migrations/004_official_og_author.sql");
const MIGRATION_005: &str = include_str!("../../db/migrations/005_catalog_categories.sql");
const MIGRATION_006: &str = include_str!("../../db/migrations/006_tags_audition_modules.sql");
const MIGRATION_007: &str = include_str!("../../db/migrations/007_item_is_tutorial.sql");
const MIGRATION_008: &str = include_str!("../../db/migrations/008_tutorial_workspace.sql");
const MIGRATION_009: &str = include_str!("../../db/migrations/009_link_sharing.sql");
const MIGRATION_010: &str = include_str!("../../db/migrations/010_documents.sql");
const MIGRATION_011: &str = include_str!("../../db/migrations/011_patch_variations.sql");
const MIGRATION_012: &str = include_str!("../../db/migrations/012_one_delay.sql");
const MIGRATION_013: &str = include_str!("../../db/migrations/013_spectrum_bins.sql");

pub fn install_rustls_provider() {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
}

pub async fn connect_from_env() -> Result<PgPool, Box<dyn std::error::Error + Send + Sync>> {
    if let Ok(url) = env::var("DATABASE_URL") {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .connect(&url)
            .await?;
        return Ok(pool);
    }

    let host = env::var("DB_HOST")?;
    let port: u16 = env::var("DB_PORT")
        .unwrap_or_else(|_| "5432".into())
        .parse()?;
    let database = env::var("DB_NAME")?;
    let username = env::var("DB_USERNAME")?;
    let password = env::var("DB_PASSWORD")?;

    let options = PgConnectOptions::new()
        .host(&host)
        .port(port)
        .database(&database)
        .username(&username)
        .password(&password)
        .ssl_mode(PgSslMode::VerifyCa)
        .ssl_root_cert_from_pem(RDS_CA_BUNDLE.to_vec());

    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await?;
    Ok(pool)
}

async fn table_exists(pool: &PgPool, table_name: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = $1
        )",
    )
    .bind(table_name)
    .fetch_one(pool)
    .await
}

async fn column_exists(
    pool: &PgPool,
    table_name: &str,
    column_name: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2
        )",
    )
    .bind(table_name)
    .bind(column_name)
    .fetch_one(pool)
    .await
}

async fn ensure_base_tables(pool: &PgPool) -> Result<(), sqlx::Error> {
    if !table_exists(pool, "catalog_items").await? {
        sqlx::raw_sql(MIGRATION_001).execute(pool).await?;
        sqlx::raw_sql(MIGRATION_002).execute(pool).await?;
    }
    if !column_exists(pool, "components", "module_slugs").await? {
        sqlx::raw_sql(MIGRATION_003).execute(pool).await?;
    }
    Ok(())
}

async fn ensure_taxonomy_tables(pool: &PgPool) -> Result<(), sqlx::Error> {
    if !table_exists(pool, "catalog_categories").await? {
        sqlx::raw_sql(MIGRATION_005).execute(pool).await?;
    }
    if !table_exists(pool, "catalog_tags").await? {
        sqlx::raw_sql(MIGRATION_006).execute(pool).await?;
    }
    Ok(())
}

async fn ensure_item_columns(pool: &PgPool) -> Result<(), sqlx::Error> {
    if !column_exists(pool, "catalog_items", "is_tutorial").await? {
        sqlx::raw_sql(MIGRATION_007).execute(pool).await?;
    }
    if !column_exists(pool, "catalog_items", "tutorial_workspace").await? {
        sqlx::raw_sql(MIGRATION_008).execute(pool).await?;
    }
    Ok(())
}

async fn ensure_documents(pool: &PgPool) -> Result<(), sqlx::Error> {
    if table_exists(pool, "documents").await? {
        return Ok(());
    }
    ensure_base_tables(pool).await?;
    sqlx::raw_sql(MIGRATION_004).execute(pool).await?;
    ensure_taxonomy_tables(pool).await?;
    ensure_item_columns(pool).await?;
    sqlx::raw_sql(MIGRATION_009).execute(pool).await?;
    sqlx::raw_sql(MIGRATION_010).execute(pool).await?;
    Ok(())
}

async fn ensure_narrow_bins(pool: &PgPool) -> Result<(), sqlx::Error> {
    let wide_bins: bool = sqlx::query_scalar(
        "SELECT col_description('documents'::regclass, attnum) IS NULL
         FROM pg_attribute WHERE attrelid = 'documents'::regclass AND attname = 'body'",
    )
    .fetch_one(pool)
    .await?;
    if wide_bins {
        sqlx::raw_sql(MIGRATION_013).execute(pool).await?;
    }
    Ok(())
}

pub async fn ensure_local_schema(pool: &PgPool) -> Result<(), sqlx::Error> {
    // The newest column and the old module rows and the comment on `body` show which migrations are missing.
    if !column_exists(pool, "documents", "original_id").await? {
        ensure_documents(pool).await?;
        sqlx::raw_sql(MIGRATION_011).execute(pool).await?;
    }
    let old_delays: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM catalog_modules WHERE slug = 'syncdelay')",
    )
    .fetch_one(pool)
    .await?;
    if old_delays {
        sqlx::raw_sql(MIGRATION_012).execute(pool).await?;
    }
    ensure_narrow_bins(pool).await
}
