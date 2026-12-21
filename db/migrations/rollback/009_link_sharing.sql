-- Rollback 009_link_sharing.sql
-- Items shared by link become private, which is the closest earlier state that exposes nothing new.

UPDATE catalog_items SET visibility = 'private' WHERE visibility = 'link';

ALTER TABLE catalog_items DROP CONSTRAINT IF EXISTS catalog_items_visibility_check;
ALTER TABLE catalog_items
    ADD CONSTRAINT catalog_items_visibility_check
    CHECK (visibility IN ('private', 'public'));

CREATE OR REPLACE VIEW public_catalog_og AS
SELECT
    i.slug::text AS slug,
    i.title::text AS title,
    (CASE i.kind_code
        WHEN 0 THEN 'Project'
        WHEN 1 THEN 'Patch'
        WHEN 2 THEN 'Kit'
        WHEN 3 THEN 'Sequence'
        WHEN 4 THEN 'Notes'
        WHEN 5 THEN 'Drums'
        WHEN 6 THEN 'Effect'
        ELSE 'Sound'
    END)::text AS kind_label,
    (CASE
        WHEN i.is_official THEN 'Voltaflora'
        ELSE COALESCE(u.handle, 'Community')
    END)::text AS author_label,
    (CASE
        WHEN length(btrim(i.summary)) > 0 THEN i.summary || ' · '
        ELSE ''
    END || (CASE i.kind_code
        WHEN 0 THEN 'Project'
        WHEN 1 THEN 'Patch'
        WHEN 2 THEN 'Kit'
        WHEN 3 THEN 'Sequence'
        WHEN 4 THEN 'Notes'
        WHEN 5 THEN 'Drums'
        WHEN 6 THEN 'Effect'
        ELSE 'Sound'
    END) || CASE
        WHEN c.module_count > 0 THEN ' · ' || c.module_count::text || ' modules'
        ELSE ''
    END || ' in Voltaflora')::text AS og_description
FROM catalog_items i
JOIN components c ON c.sha256 = i.root_sha256
LEFT JOIN users u ON u.sub = i.owner_sub
WHERE i.visibility = 'public';
