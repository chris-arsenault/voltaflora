-- Link a logged-in learner's private tutorial project to a Pathiel workspace key (e.g. synth:intro-path).

ALTER TABLE catalog_items
    ADD COLUMN IF NOT EXISTS tutorial_workspace TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_catalog_items_owner_tutorial_workspace
    ON catalog_items (owner_sub, tutorial_workspace)
    WHERE tutorial_workspace IS NOT NULL AND owner_sub IS NOT NULL;
