-- 006: Admin-managed grouped Seedbank tags, 1-bar audition notes (replacing audition_style),
-- and admin-managed module categories/tags/metadata.

-- 1. Replace audition_style with optional 1-bar agent-syntax audition_notes,
--    and add descriptions to catalog_categories so criteria live in the DB.
ALTER TABLE catalog_items DROP COLUMN IF EXISTS audition_style;
ALTER TABLE catalog_items
    ADD COLUMN IF NOT EXISTS audition_notes TEXT NOT NULL DEFAULT ''
    CHECK (length(audition_notes) <= 2048);

ALTER TABLE catalog_categories
    ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''
    CHECK (length(description) <= 500);

-- 2. Admin-managed grouped Seedbank item tags (no free-text tags).
CREATE TABLE catalog_tags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
    label TEXT NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 48),
    group_name TEXT NOT NULL CHECK (length(btrim(group_name)) BETWEEN 1 AND 48),
    description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    sort_order SMALLINT NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 9999),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_catalog_tags_group_order
    ON catalog_tags (group_name ASC, sort_order ASC, label ASC);

INSERT INTO catalog_tags (slug, label, group_name, sort_order) VALUES
    -- Character & Timbre
    ('warm', 'Warm', 'Character', 10),
    ('bright', 'Bright', 'Character', 20),
    ('dark', 'Dark', 'Character', 30),
    ('gritty', 'Gritty', 'Character', 40),
    ('glassy', 'Glassy', 'Character', 50),
    ('lush', 'Lush', 'Character', 60),
    ('lo-fi', 'Lo-Fi', 'Character', 70),
    ('metallic', 'Metallic', 'Character', 80),
    ('organic', 'Organic', 'Character', 90),
    ('punchy', 'Punchy', 'Character', 100),
    ('wide', 'Wide', 'Character', 110),
    ('stereo', 'Stereo', 'Character', 120),
    ('saturation', 'Saturation', 'Character', 130),
    ('tape', 'Tape', 'Character', 140),
    ('digital', 'Digital', 'Character', 150),
    ('classic', 'Classic', 'Character', 160),
    ('acoustic', 'Acoustic', 'Character', 170),
    ('hybrid', 'Hybrid', 'Character', 180),
    ('physical', 'Physical', 'Character', 190),
    ('spectral', 'Spectral', 'Character', 200),
    ('fm', 'FM', 'Character', 210),
    ('west-coast', 'West Coast', 'Character', 220),
    ('feedback', 'Feedback', 'Character', 230),
    -- Playability & Behavior
    ('playable', 'Playable', 'Playability', 10),
    ('self-running', 'Self-Running', 'Playability', 20),
    ('generative', 'Generative', 'Playability', 30),
    ('expressive', 'Expressive', 'Playability', 40),
    ('evolving', 'Evolving', 'Playability', 50),
    ('melodic', 'Melodic', 'Playability', 60),
    ('chords', 'Chords', 'Playability', 70),
    ('harmony', 'Harmony', 'Playability', 80),
    ('groove', 'Groove', 'Playability', 90),
    ('syncopated', 'Syncopated', 'Playability', 100),
    ('polymeter', 'Polymeter', 'Playability', 110),
    ('clocked', 'Clocked', 'Playability', 120),
    ('polyphonic', 'Polyphonic', 'Playability', 130),
    ('unison', 'Unison', 'Playability', 140),
    ('staccato', 'Staccato', 'Playability', 150),
    ('slur', 'Slur', 'Playability', 160),
    ('accent', 'Accent', 'Playability', 170),
    ('riff', 'Riff', 'Playability', 180),
    -- Mood & Style
    ('ambient', 'Ambient', 'Mood & Style', 10),
    ('cinematic', 'Cinematic', 'Mood & Style', 20),
    ('acid', 'Acid', 'Mood & Style', 30),
    ('dub', 'Dub', 'Mood & Style', 40),
    ('industrial', 'Industrial', 'Mood & Style', 50),
    ('minimal', 'Minimal', 'Mood & Style', 60),
    ('retro', 'Retro', 'Mood & Style', 70),
    ('trance', 'Trance', 'Mood & Style', 80),
    ('experimental', 'Experimental', 'Mood & Style', 90),
    ('space', 'Space', 'Mood & Style', 100),
    ('studio', 'Studio', 'Mood & Style', 110)
ON CONFLICT (slug) DO NOTHING;

-- Normalize existing item tag casing and backfill any legacy tags so the FK never fails.
-- Admins can merge, rename, or delete legacy tags under 'Other' live in Seedbank or MCP.
UPDATE catalog_item_tags
SET tag = lower(btrim(tag))
WHERE tag <> lower(btrim(tag));

INSERT INTO catalog_tags (slug, label, group_name, sort_order)
SELECT DISTINCT
    tag,
    initcap(replace(replace(tag, '-', ' '), '_', ' ')),
    'Other',
    200
FROM catalog_item_tags
WHERE tag ~ '^[a-z0-9][a-z0-9_-]{0,31}$'
ON CONFLICT (slug) DO NOTHING;

DELETE FROM catalog_item_tags
WHERE NOT EXISTS (SELECT 1 FROM catalog_tags ct WHERE ct.slug = catalog_item_tags.tag);

ALTER TABLE catalog_item_tags
    ADD CONSTRAINT fk_catalog_item_tags_tag
    FOREIGN KEY (tag)
    REFERENCES catalog_tags (slug)
    ON UPDATE CASCADE
    ON DELETE CASCADE;

-- 3. Admin-managed module categories, module tags (separate vocabulary), and module metadata.
CREATE TABLE module_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE CHECK (length(btrim(name)) BETWEEN 1 AND 48),
    description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    sort_order SMALLINT NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 9999),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_module_categories_lower_name
    ON module_categories (lower(name));
CREATE INDEX idx_module_categories_order
    ON module_categories (sort_order ASC, name ASC);

INSERT INTO module_categories (name, sort_order) VALUES
    ('Sound sources', 10),
    ('Resonators', 20),
    ('Samples & drums', 30),
    ('Tone & dynamics', 40),
    ('Effects', 50),
    ('Modulation', 60),
    ('Sequencing', 70),
    ('Timing & gates', 80),
    ('Notes & pitch', 90),
    ('Voices', 100),
    ('Mix & routing', 110),
    ('Analysis', 120)
ON CONFLICT ((lower(name))) DO NOTHING;

CREATE TABLE module_tags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
    label TEXT NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 48),
    description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    sort_order SMALLINT NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 9999),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_module_tags_order
    ON module_tags (sort_order ASC, label ASC);

INSERT INTO module_tags (slug, label, sort_order) VALUES
    ('analog', 'Analog', 10),
    ('digital', 'Digital', 20),
    ('physical-modeling', 'Physical Modeling', 30),
    ('fm', 'FM', 40),
    ('wavetable', 'Wavetable', 50),
    ('spectral', 'Spectral', 60),
    ('sampling', 'Sampling', 70),
    ('drums', 'Drums', 80),
    ('stereo', 'Stereo', 90),
    ('spatial', 'Spatial', 100),
    ('time-based', 'Time-Based', 110),
    ('dynamics', 'Dynamics', 120),
    ('saturation', 'Saturation', 130),
    ('clocked', 'Clocked', 140),
    ('generative', 'Generative', 150),
    ('polyphonic', 'Polyphonic', 160),
    ('pitch', 'Pitch', 170),
    ('routing', 'Routing', 180)
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE catalog_modules (
    slug TEXT PRIMARY KEY CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
    category TEXT NOT NULL REFERENCES module_categories (name) ON UPDATE CASCADE,
    sort_order SMALLINT NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 9999),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_catalog_modules_category ON catalog_modules (category, sort_order ASC, slug ASC);

INSERT INTO catalog_modules (slug, category, sort_order) VALUES
    ('additive', 'Sound sources', 10),
    ('allocator', 'Sequencing', 20),
    ('amp', 'Tone & dynamics', 30),
    ('arp', 'Sequencing', 40),
    ('band', 'Analysis', 50),
    ('bernoulli', 'Timing & gates', 60),
    ('bitcrush', 'Effects', 70),
    ('buffer', 'Analysis', 80),
    ('bus', 'Mix & routing', 90),
    ('busclock', 'Timing & gates', 100),
    ('busin', 'Mix & routing', 110),
    ('cartesian', 'Sequencing', 120),
    ('cavity', 'Resonators', 130),
    ('chaos', 'Modulation', 140),
    ('chordread', 'Notes & pitch', 150),
    ('chorus', 'Effects', 160),
    ('clip', 'Notes & pitch', 170),
    ('cmp', 'Timing & gates', 180),
    ('collect', 'Voices', 190),
    ('complex', 'Sound sources', 200),
    ('compressor', 'Tone & dynamics', 210),
    ('convolver', 'Effects', 220),
    ('cvselect', 'Mix & routing', 230),
    ('cvseq', 'Sequencing', 240),
    ('delay', 'Effects', 250),
    ('distortion', 'Sound sources', 260),
    ('divider', 'Timing & gates', 270),
    ('drive', 'Tone & dynamics', 280),
    ('echo', 'Effects', 290),
    ('edge', 'Timing & gates', 300),
    ('ensemble', 'Effects', 310),
    ('env', 'Modulation', 320),
    ('eq', 'Tone & dynamics', 330),
    ('eu', 'Timing & gates', 340),
    ('event', 'Notes & pitch', 350),
    ('eventmap', 'Notes & pitch', 360),
    ('excite', 'Sound sources', 370),
    ('exciter', 'Resonators', 380),
    ('filter', 'Tone & dynamics', 390),
    ('flanger', 'Effects', 400),
    ('fold', 'Tone & dynamics', 410),
    ('formant', 'Sound sources', 420),
    ('freq', 'Notes & pitch', 430),
    ('gatereduce', 'Voices', 440),
    ('gateselect', 'Timing & gates', 450),
    ('hold', 'Modulation', 460),
    ('hzpitch', 'Notes & pitch', 470),
    ('kick', 'Samples & drums', 480),
    ('lfo', 'Modulation', 490),
    ('lpg', 'Tone & dynamics', 500),
    ('macro', 'Modulation', 510),
    ('map', 'Modulation', 520),
    ('membrane', 'Resonators', 530),
    ('metal', 'Samples & drums', 540),
    ('mix', 'Mix & routing', 550),
    ('mseg', 'Modulation', 560),
    ('mycelium', 'Sound sources', 570),
    ('noise', 'Sound sources', 580),
    ('notes', 'Mix & routing', 590),
    ('osc', 'Sound sources', 600),
    ('out', 'Mix & routing', 610),
    ('p2cv', 'Notes & pitch', 620),
    ('phaser', 'Effects', 630),
    ('pitchselect', 'Notes & pitch', 640),
    ('pitchshift', 'Effects', 650),
    ('quant', 'Notes & pitch', 660),
    ('resonator', 'Resonators', 670),
    ('reverb', 'Effects', 680),
    ('ringmod', 'Effects', 690),
    ('rotary', 'Effects', 700),
    ('sampler', 'Samples & drums', 710),
    ('scope', 'Analysis', 720),
    ('seqswitch', 'Sequencing', 730),
    ('sidechain', 'Mix & routing', 740),
    ('slew', 'Modulation', 750),
    ('slope', 'Modulation', 760),
    ('snare', 'Samples & drums', 770),
    ('spectrum', 'Analysis', 780),
    ('split', 'Mix & routing', 790),
    ('spread', 'Voices', 800),
    ('stepseq', 'Sequencing', 810),
    ('stereo', 'Mix & routing', 820),
    ('stereofilter', 'Tone & dynamics', 830),
    ('stereoout', 'Mix & routing', 840),
    ('stereosum', 'Voices', 850),
    ('stochastic', 'Modulation', 860),
    ('string', 'Resonators', 870),
    ('stutter', 'Effects', 880),
    ('syncdelay', 'Effects', 890),
    ('tape', 'Effects', 900),
    ('terrain', 'Sound sources', 910),
    ('trancegate', 'Effects', 920),
    ('tremolo', 'Effects', 930),
    ('triggermerge', 'Timing & gates', 940),
    ('turing', 'Timing & gates', 950),
    ('unitdelay', 'Mix & routing', 960),
    ('unpack', 'Notes & pitch', 970),
    ('vca', 'Tone & dynamics', 980),
    ('vector', 'Sound sources', 990),
    ('voicecount', 'Voices', 1000),
    ('voicereduce', 'Voices', 1010),
    ('voiceselect', 'Voices', 1020),
    ('voicesum', 'Voices', 1030),
    ('wah', 'Effects', 1040)
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE catalog_module_tags (
    module_slug TEXT NOT NULL REFERENCES catalog_modules (slug) ON DELETE CASCADE,
    tag TEXT NOT NULL REFERENCES module_tags (slug) ON UPDATE CASCADE ON DELETE CASCADE,
    PRIMARY KEY (module_slug, tag)
);

CREATE INDEX idx_catalog_module_tags_tag ON catalog_module_tags (tag, module_slug);
