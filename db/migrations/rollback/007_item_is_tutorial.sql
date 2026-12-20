-- Rollback 007_item_is_tutorial.sql

DROP INDEX IF EXISTS idx_catalog_items_is_tutorial;

ALTER TABLE catalog_items
    DROP COLUMN IF EXISTS is_tutorial;
