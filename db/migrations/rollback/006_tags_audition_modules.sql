-- Rollback 006_tags_audition_modules.sql

DROP TABLE IF EXISTS catalog_module_tags;
DROP TABLE IF EXISTS catalog_modules;
DROP TABLE IF EXISTS module_tags;
DROP TABLE IF EXISTS module_categories;

ALTER TABLE catalog_item_tags DROP CONSTRAINT IF EXISTS fk_catalog_item_tags_tag;
DROP TABLE IF EXISTS catalog_tags;

ALTER TABLE catalog_categories DROP COLUMN IF EXISTS description;
ALTER TABLE catalog_items DROP COLUMN IF EXISTS audition_notes;
ALTER TABLE catalog_items ADD COLUMN IF NOT EXISTS audition_style TEXT NOT NULL DEFAULT '';
