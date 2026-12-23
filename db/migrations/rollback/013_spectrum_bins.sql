-- Rollback 013_spectrum_bins.sql
-- Bins above the old limit of 32 become 32.

UPDATE documents d
SET body = converted.body,
    text_size = d.text_size + length(converted.body) - length(d.body)
FROM (
    SELECT s.id, string_agg(
        CASE WHEN s.set_bin IS NULL THEN s.line
            ELSE s.set_bin[1] || least(32, greatest(1, round(s.set_bin[2]::numeric / 64)))::text
        END, E'\n' ORDER BY s.number) AS body
    FROM (
        SELECT o.id, l.line, l.number,
            regexp_match(l.line, '^([+-]?Set [^ ]+\.Bin to )([0-9]+\.?[0-9]*)$') AS set_bin
        FROM documents o
        CROSS JOIN LATERAL regexp_split_to_table(o.body, E'\n')
            WITH ORDINALITY AS l(line, number)
        WHERE o.body LIKE '%.Bin to %'
    ) s
    GROUP BY s.id
) converted
WHERE converted.id = d.id AND converted.body <> d.body;

COMMENT ON COLUMN documents.body IS NULL;
