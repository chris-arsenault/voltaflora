-- The spectrum now analyzes 16384 samples instead of 256, so each bin is 64
-- times narrower. Bin Level keeps listening to the same frequency when its
-- stored bin is multiplied by 64. `Bin` is a control of that module only.
--
-- Variations store changed lines behind + or -, and convert like their original.

UPDATE documents d
SET body = converted.body,
    text_size = d.text_size + length(converted.body) - length(d.body)
FROM (
    SELECT s.id, string_agg(
        CASE
            WHEN s.set_bin IS NOT NULL THEN
                s.set_bin[1] || (64 * round(CASE
                    WHEN s.set_bin[3] IS NULL THEN s.set_bin[2]::numeric
                    ELSE 1 + 31 * s.set_bin[2]::numeric
                END))::text
            -- The old default was bin 3. Adding a line would shift the line
            -- numbers that variations refer to, so families keep their lines.
            WHEN s.added IS NOT NULL AND NOT s.in_family
                AND position(E'\nSet ' || s.added || '.Bin to ' IN s.body) = 0 THEN
                s.line || E'\nSet ' || s.added || '.Bin to 192'
            ELSE s.line
        END, E'\n' ORDER BY s.number) AS body
    FROM (
        SELECT o.id, o.body, l.line, l.number,
            regexp_match(l.line,
                '^([+-]?Set [^ ]+\.Bin to )([0-9]+\.?[0-9]*)( normalized)?$') AS set_bin,
            CASE WHEN l.line ~ '^Add band( |$)'
                THEN COALESCE(substring(l.line FROM '^Add band as ([^ ]+)'), 'band')
            END AS added,
            o.original_id IS NOT NULL
                OR EXISTS (SELECT 1 FROM documents v WHERE v.original_id = o.id) AS in_family
        FROM documents o
        CROSS JOIN LATERAL regexp_split_to_table(o.body, E'\n')
            WITH ORDINALITY AS l(line, number)
        WHERE o.body ~ '(\.Bin to |Add band)'
    ) s
    GROUP BY s.id
) converted
WHERE converted.id = d.id AND converted.body <> d.body;

-- Converting twice would be wrong, so this records that it was done.
COMMENT ON COLUMN documents.body IS 'Agent text. Spectrum bins count 16384-sample steps.';
