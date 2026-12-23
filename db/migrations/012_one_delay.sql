-- One Delay module replaces Delay, Sync delay and Ping pong.
--
-- The API rewrites stored documents that use the last two when it starts,
-- because a variation can only be rebuilt together with its original.

DELETE FROM catalog_modules WHERE slug IN ('syncdelay', 'echo');

-- A Clean delay no longer bends when its time moves. Patches that modulate the
-- time were made with the bend, so they become Tape without wear.
UPDATE documents d
SET body = regexp_replace(
        d.body,
        E'(^|\n)Add delay(\n|$)',
        E'\\1Add delay\nSet delay.Type to Tape\nSet delay.Age to 0\\2'
    ),
    text_size = d.text_size + length(E'Set delay.Type to Tape\nSet delay.Age to 0\n')
WHERE d.original_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM documents v WHERE v.original_id = d.id)
  AND d.body ~ E'(^|\n)Add delay(\n|$)'
  AND d.body ~ E'\n(Map [^ ]+ to|Automate) delay\\.Time '
  AND d.body !~ E'\nSet delay\\.(Type|Age) ';
