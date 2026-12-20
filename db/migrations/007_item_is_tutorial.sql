-- Add settable is_tutorial flag on catalog items (excluded from default listings).

ALTER TABLE catalog_items
    ADD COLUMN IF NOT EXISTS is_tutorial BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_catalog_items_is_tutorial
    ON catalog_items (is_tutorial);
