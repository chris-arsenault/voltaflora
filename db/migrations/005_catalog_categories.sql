-- Admin-managed, per-kind controlled taxonomy for Seedbank categories.
-- Enforced via composite FK with ON UPDATE CASCADE so renames propagate atomically
-- and free-text categories cannot enter catalog_items.

CREATE TABLE catalog_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind_code SMALLINT NOT NULL CHECK (kind_code BETWEEN 0 AND 6),
    name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 48),
    sort_order SMALLINT NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 9999),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (kind_code, name)
);

CREATE UNIQUE INDEX idx_catalog_categories_kind_lower_name
    ON catalog_categories (kind_code, lower(name));
CREATE INDEX idx_catalog_categories_kind_order
    ON catalog_categories (kind_code, sort_order ASC, name ASC);

-- Curated starter taxonomy across all seven document kinds:
-- 0=project, 1=patch, 2=kit, 3=sketch, 4=notes, 5=drums, 6=fx
INSERT INTO catalog_categories (kind_code, name, sort_order) VALUES
    -- Patches (1)
    (1, 'Bass', 10),
    (1, 'Lead', 20),
    (1, 'Pad', 30),
    (1, 'Keys', 40),
    (1, 'Pluck & Bell', 50),
    (1, 'Percussion', 60),
    (1, 'Drone & Texture', 70),
    (1, 'Sequenced', 80),
    (1, 'Generative', 90),
    (1, 'Experimental', 100),
    -- Effects (6)
    (6, 'Reverb & Space', 10),
    (6, 'Delay & Echo', 20),
    (6, 'Modulation', 30),
    (6, 'Dynamics & Tone', 40),
    (6, 'Distortion & Lo-Fi', 50),
    (6, 'Experimental', 60),
    -- Kits (2)
    (2, 'Acoustic Kits', 10),
    (2, 'Electronic Kits', 20),
    (2, 'Hybrid Kits', 30),
    (2, 'Percussion', 40),
    -- Projects (0)
    (0, 'Ambient & Electronic', 10),
    (0, 'Generative', 20),
    (0, 'Polyphonic', 30),
    (0, 'Groove & Beat', 40),
    (0, 'Expressive', 50),
    (0, 'Experimental', 60),
    -- Sequences (3)
    (3, 'Sequences', 10),
    (3, 'Melodic', 20),
    (3, 'Groove', 30),
    (3, 'Generative', 40),
    -- Notes (4)
    (4, 'Chords', 10),
    (4, 'Basslines', 20),
    (4, 'Leads & Melodies', 30),
    (4, 'Arpeggios', 40),
    -- Drums (5)
    (5, 'Drum Patterns', 10),
    (5, 'House & Techno', 20),
    (5, 'Breakbeat & Hip-Hop', 30),
    (5, 'Syncopated & Polyrhythm', 40)
ON CONFLICT (kind_code, (lower(name))) DO NOTHING;

-- Normalize existing items whose trimmed category matches a seeded category case-insensitively.
UPDATE catalog_items ci
SET category = cc.name
FROM catalog_categories cc
WHERE cc.kind_code = ci.kind_code
  AND lower(cc.name) = lower(btrim(ci.category))
  AND ci.category <> cc.name;

-- Deduplicate any remaining case variants among existing items before backfilling.
WITH canonical AS (
    SELECT DISTINCT ON (kind_code, lower(btrim(category)))
        kind_code,
        btrim(category) AS name
    FROM catalog_items
    ORDER BY kind_code, lower(btrim(category)), is_official DESC, created_at ASC
)
UPDATE catalog_items ci
SET category = c.name
FROM canonical c
WHERE c.kind_code = ci.kind_code
  AND lower(c.name) = lower(btrim(ci.category))
  AND ci.category <> c.name;

-- Preserve every category currently referenced by existing items so production migration never fails;
-- admins can merge/rename/delete legacy categories live in Seedbank or via MCP.
INSERT INTO catalog_categories (kind_code, name, sort_order)
SELECT DISTINCT kind_code, btrim(category), 200
FROM catalog_items
ON CONFLICT (kind_code, (lower(name))) DO NOTHING;

ALTER TABLE catalog_items
    ADD CONSTRAINT fk_catalog_items_category
    FOREIGN KEY (kind_code, category)
    REFERENCES catalog_categories (kind_code, name)
    ON UPDATE CASCADE;
