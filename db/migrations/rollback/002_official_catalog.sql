DELETE FROM catalog_items WHERE is_official = TRUE;

WITH RECURSIVE live AS (
    SELECT root_sha256 AS sha FROM catalog_items
    UNION
    SELECT r.child_sha256
    FROM component_refs r
    JOIN live l ON l.sha = r.parent_sha256
)
DELETE FROM component_refs
WHERE parent_sha256 NOT IN (SELECT sha FROM live);

WITH RECURSIVE live AS (
    SELECT root_sha256 AS sha FROM catalog_items
    UNION
    SELECT r.child_sha256
    FROM component_refs r
    JOIN live l ON l.sha = r.parent_sha256
)
DELETE FROM components
WHERE sha256 NOT IN (SELECT sha FROM live);

DELETE FROM ref_sample_banks
WHERE code NOT IN (SELECT DISTINCT bank_code FROM component_sample_banks);

DELETE FROM ref_modules
WHERE code NOT IN (SELECT DISTINCT module_code FROM component_modules);
