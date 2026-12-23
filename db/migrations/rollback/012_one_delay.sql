-- Rollback 012_one_delay.sql
-- Documents keep the new Delay module, which the previous version of the API
-- stores without reading.

INSERT INTO catalog_modules (slug, category, sort_order) VALUES
    ('echo', 'Effects', 290),
    ('syncdelay', 'Effects', 890)
ON CONFLICT (slug) DO NOTHING;
