use crate::agent_parser::validate_audition_notes;
use crate::agent_text::{TextMetrics, bank_badge, kind_code, kind_name, module_badge};
use crate::auth::{UserClaims, derive_base_handle};
use crate::error::{Error, Result};
use crate::models::{
    CatalogCategory, CatalogItemDetail, CatalogItemSummary, CatalogListQuery, CatalogListResponse,
    CatalogModuleMeta, CatalogModulesResponse, CatalogTag, CreateCategoryRequest,
    CreateItemRequest, CreateModuleCategoryRequest, CreateModuleTagRequest, CreateTagRequest,
    DocumentText, ModuleCategory, ModuleTag, StarResponse, UpdateCategoryRequest,
    UpdateItemRequest, UpdateModuleCategoryRequest, UpdateModuleMetaRequest,
    UpdateModuleTagRequest, UpdateTagRequest, UserProfile,
};
use crate::store_documents::{Document, load_document, release_document, save_document};
use crate::store_query::{Viewer, describe_parts, query_catalog_list, query_single_item_summary};
use crate::store_variations::describe_family;
use crate::{store_categories, store_modules, store_tags};
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

#[derive(Clone)]
pub struct CatalogStore {
    pub pool: PgPool,
}

impl CatalogStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn upsert_user(&self, claims: &UserClaims) -> Result<UserProfile> {
        let role = claims.role().to_owned();
        if let Some(existing) =
            sqlx::query("SELECT sub, handle, display_name FROM users WHERE sub = $1")
                .bind(&claims.sub)
                .fetch_optional(&self.pool)
                .await?
        {
            return Ok(UserProfile {
                sub: existing.get("sub"),
                handle: existing.get("handle"),
                display_name: existing.get("display_name"),
                role,
            });
        }

        let base = derive_base_handle(claims);
        let display = claims
            .username
            .as_deref()
            .unwrap_or(&base)
            .chars()
            .take(64)
            .collect::<String>();

        for suffix in 0..25u32 {
            let candidate = if suffix == 0 {
                base.clone()
            } else {
                format!("{base}-{}", suffix + 1)
            };
            let res = sqlx::query(
                "INSERT INTO users (sub, handle, display_name)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (sub) DO UPDATE SET updated_at = now()
                 RETURNING sub, handle, display_name",
            )
            .bind(&claims.sub)
            .bind(&candidate)
            .bind(&display)
            .fetch_one(&self.pool)
            .await;

            match res {
                Ok(row) => {
                    return Ok(UserProfile {
                        sub: row.get("sub"),
                        handle: row.get("handle"),
                        display_name: row.get("display_name"),
                        role,
                    });
                }
                Err(sqlx::Error::Database(db_err)) if db_err.is_unique_violation() => continue,
                Err(other) => return Err(Error::Database(other)),
            }
        }
        Err(Error::Conflict(
            "unable to allocate unique user handle".into(),
        ))
    }

    pub async fn list_categories(&self, kind: Option<&str>) -> Result<Vec<CatalogCategory>> {
        store_categories::list_categories(&self.pool, kind).await
    }

    pub async fn create_category(
        &self,
        claims: &UserClaims,
        req: CreateCategoryRequest,
    ) -> Result<CatalogCategory> {
        store_categories::create_category(&self.pool, claims, req).await
    }

    pub async fn update_category(
        &self,
        claims: &UserClaims,
        id: &str,
        req: UpdateCategoryRequest,
    ) -> Result<CatalogCategory> {
        store_categories::update_category(&self.pool, claims, id, req).await
    }

    pub async fn delete_category(
        &self,
        claims: &UserClaims,
        id: &str,
        reassign_to: Option<&str>,
    ) -> Result<i64> {
        store_categories::delete_category(&self.pool, claims, id, reassign_to).await
    }

    pub async fn list_tags(&self) -> Result<Vec<CatalogTag>> {
        store_tags::list_tags(&self.pool).await
    }

    pub async fn create_tag(
        &self,
        claims: &UserClaims,
        req: CreateTagRequest,
    ) -> Result<CatalogTag> {
        store_tags::create_tag(&self.pool, claims, req).await
    }

    pub async fn update_tag(
        &self,
        claims: &UserClaims,
        id: &str,
        req: UpdateTagRequest,
    ) -> Result<CatalogTag> {
        store_tags::update_tag(&self.pool, claims, id, req).await
    }

    pub async fn delete_tag(
        &self,
        claims: &UserClaims,
        id: &str,
        reassign_to: Option<&str>,
    ) -> Result<i64> {
        store_tags::delete_tag(&self.pool, claims, id, reassign_to).await
    }

    pub async fn list_modules_catalog(&self) -> Result<CatalogModulesResponse> {
        store_modules::list_modules_catalog(&self.pool).await
    }

    pub async fn create_module_category(
        &self,
        claims: &UserClaims,
        req: CreateModuleCategoryRequest,
    ) -> Result<ModuleCategory> {
        store_modules::create_module_category(&self.pool, claims, req).await
    }

    pub async fn update_module_category(
        &self,
        claims: &UserClaims,
        id: &str,
        req: UpdateModuleCategoryRequest,
    ) -> Result<ModuleCategory> {
        store_modules::update_module_category(&self.pool, claims, id, req).await
    }

    pub async fn delete_module_category(
        &self,
        claims: &UserClaims,
        id: &str,
        reassign_to: Option<&str>,
    ) -> Result<i64> {
        store_modules::delete_module_category(&self.pool, claims, id, reassign_to).await
    }

    pub async fn create_module_tag(
        &self,
        claims: &UserClaims,
        req: CreateModuleTagRequest,
    ) -> Result<ModuleTag> {
        store_modules::create_module_tag(&self.pool, claims, req).await
    }

    pub async fn update_module_tag(
        &self,
        claims: &UserClaims,
        id: &str,
        req: UpdateModuleTagRequest,
    ) -> Result<ModuleTag> {
        store_modules::update_module_tag(&self.pool, claims, id, req).await
    }

    pub async fn delete_module_tag(
        &self,
        claims: &UserClaims,
        id: &str,
        reassign_to: Option<&str>,
    ) -> Result<i64> {
        store_modules::delete_module_tag(&self.pool, claims, id, reassign_to).await
    }

    pub async fn update_module_meta(
        &self,
        claims: &UserClaims,
        slug: &str,
        req: UpdateModuleMetaRequest,
    ) -> Result<CatalogModuleMeta> {
        store_modules::update_module_meta(&self.pool, claims, slug, req).await
    }

    pub async fn list_items(
        &self,
        query: &CatalogListQuery,
        viewer: Option<Viewer<'_>>,
    ) -> Result<CatalogListResponse> {
        query_catalog_list(&self.pool, query, viewer).await
    }

    pub async fn get_item_detail(
        &self,
        slug_or_id: &str,
        viewer: Option<Viewer<'_>>,
    ) -> Result<CatalogItemDetail> {
        let item = query_single_item_summary(&self.pool, slug_or_id, viewer).await?;
        let viewer_sub = viewer.map(|v| v.sub);
        let stored = load_document(&self.pool, item.id, viewer_sub).await?;
        let parts = describe_parts(&self.pool, &stored).await?;
        let (variations, changes) =
            describe_family(&self.pool, &item, &stored.doc, viewer_sub).await?;
        Ok(CatalogItemDetail {
            item,
            parts,
            variations,
            changes,
        })
    }

    pub async fn get_document(
        &self,
        slug_or_id: &str,
        viewer: Option<Viewer<'_>>,
    ) -> Result<Document> {
        Ok(self.document_with_audition(slug_or_id, viewer).await?.0)
    }

    pub(crate) async fn document_with_audition(
        &self,
        slug_or_id: &str,
        viewer: Option<Viewer<'_>>,
    ) -> Result<(Document, String)> {
        let item = query_single_item_summary(&self.pool, slug_or_id, viewer).await?;
        let stored = load_document(&self.pool, item.id, viewer.map(|v| v.sub)).await?;
        Ok((stored.doc, item.audition_notes))
    }

    /// Text of an item, or of one part of it. A part is only reachable through
    /// an item the viewer can open.
    pub async fn get_document_text(
        &self,
        slug_or_id: &str,
        part: Option<&str>,
        viewer: Option<Viewer<'_>>,
    ) -> Result<DocumentText> {
        let mut doc = self.get_document(slug_or_id, viewer).await?;
        if let Some(part) = part {
            doc = doc.part(part)?;
        }
        Ok(DocumentText {
            kind: doc.kind.to_owned(),
            agent_text: doc.text(),
            name: doc.name,
        })
    }

    pub async fn create_item(
        &self,
        claims: &UserClaims,
        req: CreateItemRequest,
        doc: Document,
    ) -> Result<CatalogItemDetail> {
        let user = self.upsert_user(claims).await?;
        let mut fields = validate_create_fields(claims, &req)?;
        fields.tags = store_tags::resolve_item_tags(&self.pool, &req.tags).await?;
        let category = store_categories::resolve_category_for_kind(
            &self.pool,
            kind_code(doc.kind).unwrap_or(1),
            Some(&req.category),
        )
        .await?;
        let author_handle = if req.is_official {
            "Voltaflora"
        } else {
            &user.handle
        };
        let search_text = build_search_text(&doc, &fields.tags, author_handle);

        let tutorial_workspace = normalize_tutorial_workspace(req.tutorial_workspace.as_deref());
        let is_tutorial = req.is_tutorial || tutorial_workspace.is_some();
        let mut tx = self.pool.begin().await?;
        let item_id = insert_catalog_item(
            &mut tx,
            &doc,
            &fields,
            NewItemRow {
                owner_sub: &user.sub,
                category: &category,
                is_official: req.is_official,
                is_tutorial,
                tutorial_workspace: tutorial_workspace.as_deref(),
                search_text: &search_text,
            },
        )
        .await?;
        tx.commit().await?;

        self.get_item_detail(&item_id.to_string(), Some(Viewer::from_claims(claims)))
            .await
    }

    pub async fn update_item(
        &self,
        claims: &UserClaims,
        id_or_slug: &str,
        req: UpdateItemRequest,
        doc: Option<Document>,
    ) -> Result<CatalogItemDetail> {
        let user = self.upsert_user(claims).await?;
        let viewer = Viewer::from_claims(claims);
        let existing = query_single_item_summary(&self.pool, id_or_slug, Some(viewer)).await?;
        ensure_can_update(claims, &user, &existing, &req)?;

        let (mut fields, new_owner_sub, search_author) =
            prepare_item_update(&self.pool, &user, &existing, &req).await?;

        let mut tx = self.pool.begin().await?;
        let kind = doc.as_ref().map_or(existing.kind.as_str(), |doc| doc.kind);
        let kind_code = kind_code(kind).unwrap_or(1);
        let search_text = updated_search_text(doc.as_ref(), &existing, &fields, &search_author);
        fields.category = store_categories::resolve_category_for_kind(
            &self.pool,
            kind_code,
            Some(&fields.category),
        )
        .await?;
        persist_item_update(
            &mut tx,
            existing.id,
            kind_code,
            &search_text,
            &fields,
            new_owner_sub.as_deref(),
        )
        .await?;
        replace_document(&mut tx, existing.id, doc.as_ref(), &user.sub).await?;
        tx.commit().await?;

        self.get_item_detail(&existing.id.to_string(), Some(viewer))
            .await
    }

    pub async fn delete_item(&self, claims: &UserClaims, id_or_slug: &str) -> Result<()> {
        let existing =
            query_single_item_summary(&self.pool, id_or_slug, Some(Viewer::from_claims(claims)))
                .await?;
        if !claims.is_admin()
            && (existing.owner_sub.as_deref() != Some(&claims.sub) || existing.is_official)
        {
            return Err(Error::Forbidden(
                "only the item owner can delete this catalog entry".into(),
            ));
        }

        let mut tx = self.pool.begin().await?;
        release_document(&mut tx, existing.id).await?;
        sqlx::query("DELETE FROM catalog_items WHERE id = $1")
            .bind(existing.id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn set_star(
        &self,
        claims: &UserClaims,
        id_or_slug: &str,
        starred: bool,
    ) -> Result<StarResponse> {
        let user = self.upsert_user(claims).await?;
        let item =
            query_single_item_summary(&self.pool, id_or_slug, Some(Viewer::from_claims(claims)))
                .await?;

        if starred {
            sqlx::query(
                "INSERT INTO user_stars (user_sub, item_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(&user.sub)
            .bind(item.id)
            .execute(&self.pool)
            .await?;
        } else {
            sqlx::query("DELETE FROM user_stars WHERE user_sub = $1 AND item_id = $2")
                .bind(&user.sub)
                .bind(item.id)
                .execute(&self.pool)
                .await?;
        }

        let star_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM user_stars WHERE item_id = $1")
                .bind(item.id)
                .fetch_one(&self.pool)
                .await?;

        Ok(StarResponse {
            item_id: item.id,
            starred,
            star_count,
        })
    }
}

struct ValidatedCreateFields {
    title: String,
    summary: String,
    visibility: String,
    audition_notes: String,
    play_hint: String,
    tags: Vec<String>,
}

fn validate_create_fields(
    claims: &UserClaims,
    req: &CreateItemRequest,
) -> Result<ValidatedCreateFields> {
    if req.is_official && !claims.is_admin() {
        return Err(Error::Forbidden(
            "only admins can publish official Voltaflora items".into(),
        ));
    }
    let title = validate_title(&req.title)?;
    let summary = validate_summary(&req.summary)?;
    let visibility = validate_visibility(&req.visibility)?;
    if req.is_official && visibility != "public" {
        return Err(Error::BadRequest(
            "official Voltaflora items must have visibility 'public'".into(),
        ));
    }
    let audition_notes = validate_audition_notes(&req.audition_notes)?;
    Ok(ValidatedCreateFields {
        title,
        summary,
        visibility,
        audition_notes,
        play_hint: truncate_trimmed(&req.play_hint, 120),
        tags: Vec::new(),
    })
}

struct NewItemRow<'a> {
    owner_sub: &'a str,
    category: &'a str,
    is_official: bool,
    is_tutorial: bool,
    tutorial_workspace: Option<&'a str>,
    search_text: &'a str,
}

fn normalize_tutorial_workspace(raw: Option<&str>) -> Option<String> {
    let clean = raw?.trim();
    if clean.is_empty() {
        return None;
    }
    Some(clean.chars().take(128).collect())
}

async fn clear_owner_tutorial_workspace(
    tx: &mut Transaction<'_, Postgres>,
    owner_sub: &str,
    workspace: &str,
    except_id: Option<Uuid>,
) -> Result<()> {
    sqlx::query(
        "UPDATE catalog_items
         SET tutorial_workspace = NULL, updated_at = now()
         WHERE owner_sub = $1 AND tutorial_workspace = $2 AND ($3::uuid IS NULL OR id <> $3)",
    )
    .bind(owner_sub)
    .bind(workspace)
    .bind(except_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn insert_catalog_item(
    tx: &mut Transaction<'_, Postgres>,
    doc: &Document,
    fields: &ValidatedCreateFields,
    meta: NewItemRow<'_>,
) -> Result<Uuid> {
    if let Some(ws) = meta.tutorial_workspace {
        clear_owner_tutorial_workspace(tx, meta.owner_sub, ws, None).await?;
    }
    let kind_code = kind_code(doc.kind).unwrap_or(1);
    let slug = if fields.visibility == "link" {
        unguessable_slug(&fields.title, kind_code)
    } else {
        allocate_unique_slug(tx, &fields.title, kind_code).await?
    };
    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO catalog_items (
            slug, owner_sub, kind_code, title, summary, category,
            audition_notes, play_hint, visibility, is_official, is_tutorial,
            tutorial_workspace, search_text
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id",
    )
    .bind(&slug)
    .bind(meta.owner_sub)
    .bind(kind_code)
    .bind(&fields.title)
    .bind(&fields.summary)
    .bind(meta.category)
    .bind(&fields.audition_notes)
    .bind(&fields.play_hint)
    .bind(&fields.visibility)
    .bind(meta.is_official)
    .bind(meta.is_tutorial)
    .bind(meta.tutorial_workspace)
    .bind(meta.search_text)
    .fetch_one(&mut **tx)
    .await?;
    replace_item_tags(tx, item_id, &fields.tags).await?;
    save_document(tx, item_id, doc, Some(meta.owner_sub)).await?;
    Ok(item_id)
}

fn ensure_can_update(
    claims: &UserClaims,
    user: &UserProfile,
    existing: &CatalogItemSummary,
    req: &UpdateItemRequest,
) -> Result<()> {
    if !claims.is_admin()
        && (existing.owner_sub.as_deref() != Some(&user.sub) || existing.is_official)
    {
        return Err(Error::Forbidden(
            "only the item owner can update this catalog entry".into(),
        ));
    }
    if req.is_official.is_some() && !claims.is_admin() {
        return Err(Error::Forbidden(
            "only admins can change official Voltaflora status".into(),
        ));
    }
    if req.sort_rank.is_some() && !claims.is_admin() {
        return Err(Error::Forbidden(
            "only admins can change featured sort rank".into(),
        ));
    }
    Ok(())
}

async fn resolve_updated_owner(
    pool: &PgPool,
    user: &UserProfile,
    existing: &CatalogItemSummary,
    next_is_official: bool,
) -> Result<(Option<String>, String)> {
    let new_owner_sub = if !next_is_official && existing.owner_sub.is_none() {
        Some(user.sub.clone())
    } else {
        existing.owner_sub.clone()
    };
    if next_is_official {
        return Ok((new_owner_sub, "Voltaflora".to_owned()));
    }
    if !existing.is_official {
        return Ok((new_owner_sub, existing.author_handle.clone()));
    }
    let handle = match new_owner_sub.as_deref() {
        Some(sub) if sub == user.sub => user.handle.clone(),
        Some(sub) => sqlx::query_scalar::<_, String>("SELECT handle FROM users WHERE sub = $1")
            .bind(sub)
            .fetch_optional(pool)
            .await?
            .unwrap_or_else(|| "Community".to_owned()),
        None => "Community".to_owned(),
    };
    Ok((new_owner_sub, handle))
}

fn validate_title(raw: &str) -> Result<String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.chars().count() > 96 {
        return Err(Error::BadRequest(
            "title must be between 1 and 96 characters".into(),
        ));
    }
    Ok(clean.to_owned())
}

fn validate_summary(raw: &str) -> Result<String> {
    let clean = raw.trim();
    if clean.chars().count() > 500 {
        return Err(Error::BadRequest(
            "summary must not exceed 500 characters".into(),
        ));
    }
    Ok(clean.to_owned())
}

fn validate_category_text(raw: &str) -> Result<String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.chars().count() > 48 {
        return Err(Error::BadRequest(
            "category must be between 1 and 48 characters".into(),
        ));
    }
    Ok(clean.to_owned())
}

fn validate_sort_rank(val: i16) -> Result<i16> {
    if !(0..=9999).contains(&val) {
        return Err(Error::BadRequest(
            "sortRank must be between 0 and 9999".into(),
        ));
    }
    Ok(val)
}

fn validate_visibility(raw: &str) -> Result<String> {
    match raw.trim() {
        clean @ ("private" | "link" | "public") => Ok(clean.to_owned()),
        _ => Err(Error::BadRequest(
            "visibility must be 'private', 'link' or 'public'".into(),
        )),
    }
}

fn slugify_title(title: &str, kind_code: i16) -> String {
    let mut parts = Vec::new();
    let mut current = String::new();
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            current.push(ch.to_ascii_lowercase());
        } else if !current.is_empty() {
            parts.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    let base = if parts.is_empty() {
        kind_name(kind_code).to_owned()
    } else {
        parts.join("-")
    };
    base.chars()
        .take(80)
        .collect::<String>()
        .trim_end_matches('-')
        .to_owned()
}

/// Knowing the link is the only thing that opens a link-shared item, so its
/// address must not be derivable from the title.
fn unguessable_slug(title: &str, kind_code: i16) -> String {
    let base = slugify_title(title, kind_code);
    format!("{base}-{}", Uuid::new_v4().simple())
}

async fn allocate_unique_slug(
    tx: &mut Transaction<'_, Postgres>,
    title: &str,
    kind_code: i16,
) -> Result<String> {
    let base = slugify_title(title, kind_code);
    for attempt in 0..50u32 {
        let candidate = if attempt == 0 {
            base.clone()
        } else if attempt < 10 {
            format!("{base}-{}", attempt + 1)
        } else {
            let suffix = &Uuid::new_v4().simple().to_string()[..6];
            format!("{base}-{suffix}")
        };
        let taken: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM catalog_items WHERE slug = $1)")
                .bind(&candidate)
                .fetch_one(&mut **tx)
                .await?;
        if !taken {
            return Ok(candidate);
        }
    }
    Err(Error::Conflict(
        "unable to generate unique item slug".into(),
    ))
}

fn build_search_text(doc: &Document, tags: &[String], handle: &str) -> String {
    let mut parts: Vec<String> = tags.to_vec();
    let TextMetrics { modules, banks, .. } = doc.metrics();
    parts.push(doc.kind.to_owned());
    parts.push(handle.to_owned());
    for slug in &modules {
        let badge = module_badge(slug);
        parts.push(badge.slug);
        parts.push(badge.name);
        parts.push(badge.family);
    }
    for slug in &banks {
        let badge = bank_badge(slug);
        parts.push(badge.slug);
        parts.push(badge.name);
        parts.push(badge.group);
    }
    parts.join(" ")
}

fn build_existing_search_text(
    existing: &crate::models::CatalogItemSummary,
    tags: &[String],
    handle: &str,
) -> String {
    let mut parts: Vec<String> = tags.to_vec();
    parts.push(existing.kind.clone());
    parts.push(handle.to_owned());
    for m in &existing.modules {
        parts.push(m.slug.clone());
        parts.push(m.name.clone());
        parts.push(m.family.clone());
    }
    for b in &existing.sample_banks {
        parts.push(b.slug.clone());
        parts.push(b.name.clone());
        parts.push(b.group.clone());
    }
    parts.join(" ")
}

async fn replace_item_tags(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
    tags: &[String],
) -> Result<()> {
    sqlx::query("DELETE FROM catalog_item_tags WHERE item_id = $1")
        .bind(item_id)
        .execute(&mut **tx)
        .await?;
    for tag in tags {
        sqlx::query(
            "INSERT INTO catalog_item_tags (item_id, tag) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(item_id)
        .bind(tag)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

struct UpdatedItemFields {
    /// A private item's address came from its title, so sharing it by link
    /// needs a new one. A listed item keeps the address people already have.
    replace_slug: bool,
    title: String,
    summary: String,
    category: String,
    visibility: String,
    is_official: bool,
    is_tutorial: bool,
    tutorial_workspace: Option<String>,
    sort_rank: i16,
    audition_notes: String,
    play_hint: String,
    tags: Vec<String>,
}

fn truncate_trimmed(raw: &str, max_chars: usize) -> String {
    raw.trim().chars().take(max_chars).collect()
}

fn updated_search_text(
    doc: Option<&Document>,
    existing: &CatalogItemSummary,
    fields: &UpdatedItemFields,
    author: &str,
) -> String {
    match doc {
        Some(doc) => build_search_text(doc, &fields.tags, author),
        None => build_existing_search_text(existing, &fields.tags, author),
    }
}

async fn prepare_item_update(
    pool: &PgPool,
    user: &UserProfile,
    existing: &CatalogItemSummary,
    req: &UpdateItemRequest,
) -> Result<(UpdatedItemFields, Option<String>, String)> {
    let mut fields = resolve_updated_item_fields(existing, req)?;
    if let Some(tags) = req.tags.as_deref() {
        fields.tags = store_tags::resolve_item_tags(pool, tags).await?;
    }
    let (new_owner_sub, search_author) =
        resolve_updated_owner(pool, user, existing, fields.is_official).await?;
    Ok((fields, new_owner_sub, search_author))
}

fn resolve_updated_item_fields(
    existing: &CatalogItemSummary,
    req: &UpdateItemRequest,
) -> Result<UpdatedItemFields> {
    let title = req
        .title
        .as_deref()
        .map_or_else(|| Ok(existing.title.clone()), validate_title)?;
    let summary = req
        .summary
        .as_deref()
        .map_or_else(|| Ok(existing.summary.clone()), validate_summary)?;
    let category = req
        .category
        .as_deref()
        .map_or_else(|| Ok(existing.category.clone()), validate_category_text)?;
    let visibility = req
        .visibility
        .as_deref()
        .map_or_else(|| Ok(existing.visibility.clone()), validate_visibility)?;
    let is_official = req.is_official.unwrap_or(existing.is_official);
    let tutorial_workspace = match req.tutorial_workspace.as_deref() {
        Some(raw) => normalize_tutorial_workspace(Some(raw)),
        None => existing.tutorial_workspace.clone(),
    };
    let is_tutorial = req.is_tutorial.unwrap_or(existing.is_tutorial);
    if is_official && visibility != "public" {
        return Err(Error::BadRequest(
            "official Voltaflora items must have visibility 'public'".into(),
        ));
    }
    let sort_rank = req
        .sort_rank
        .map_or(Ok(existing.sort_rank), validate_sort_rank)?;
    let audition_notes = match req.audition_notes.as_deref() {
        Some(raw) => validate_audition_notes(raw)?,
        None => existing.audition_notes.clone(),
    };
    let play_hint = truncate_trimmed(req.play_hint.as_deref().unwrap_or(&existing.play_hint), 120);

    Ok(UpdatedItemFields {
        replace_slug: visibility == "link" && existing.visibility == "private",
        title,
        summary,
        category,
        visibility,
        is_official,
        is_tutorial,
        tutorial_workspace,
        sort_rank,
        audition_notes,
        play_hint,
        tags: existing.tags.clone(),
    })
}

async fn persist_item_update(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
    kind_code: i16,
    search_text: &str,
    fields: &UpdatedItemFields,
    owner_sub: Option<&str>,
) -> Result<()> {
    if let (Some(sub), Some(ws)) = (owner_sub, fields.tutorial_workspace.as_deref()) {
        clear_owner_tutorial_workspace(tx, sub, ws, Some(item_id)).await?;
    }
    if fields.replace_slug {
        sqlx::query("UPDATE catalog_items SET slug = $1 WHERE id = $2")
            .bind(unguessable_slug(&fields.title, kind_code))
            .bind(item_id)
            .execute(&mut **tx)
            .await?;
    }
    sqlx::query(
        "UPDATE catalog_items
         SET kind_code = $1, title = $2, summary = $3, category = $4,
             audition_notes = $5, play_hint = $6, visibility = $7, is_official = $8,
             is_tutorial = $9, tutorial_workspace = $10, sort_rank = $11, owner_sub = $12,
             search_text = $13, updated_at = now()
         WHERE id = $14",
    )
    .bind(kind_code)
    .bind(&fields.title)
    .bind(&fields.summary)
    .bind(&fields.category)
    .bind(&fields.audition_notes)
    .bind(&fields.play_hint)
    .bind(&fields.visibility)
    .bind(fields.is_official)
    .bind(fields.is_tutorial)
    .bind(fields.tutorial_workspace.as_deref())
    .bind(fields.sort_rank)
    .bind(owner_sub)
    .bind(search_text)
    .bind(item_id)
    .execute(&mut **tx)
    .await?;

    replace_item_tags(tx, item_id, &fields.tags).await?;
    Ok(())
}

async fn replace_document(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
    doc: Option<&Document>,
    saver: &str,
) -> Result<()> {
    let Some(doc) = doc else {
        return Ok(());
    };
    save_document(tx, item_id, doc, Some(saver)).await?;
    // The old component no longer matches this item.
    sqlx::query("UPDATE catalog_items SET root_sha256 = NULL WHERE id = $1")
        .bind(item_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
