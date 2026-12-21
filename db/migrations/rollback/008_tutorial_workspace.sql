-- Rollback 008_tutorial_workspace.sql

DROP INDEX IF EXISTS idx_catalog_items_owner_tutorial_workspace;

ALTER TABLE catalog_items
    DROP COLUMN IF EXISTS tutorial_workspace;
