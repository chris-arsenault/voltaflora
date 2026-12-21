, matched_tags AS (
    SELECT DISTINCT m.family, ct.tag FROM matched m JOIN catalog_item_tags ct ON ct.item_id = m.id
), used_modules AS (
    SELECT i.family, i.module_category_ok, i.module_tag_ok, m.slug, cm.category
    FROM candidates i
    CROSS JOIN LATERAL unnest(i.module_slugs) AS m(slug)
    LEFT JOIN catalog_modules cm ON cm.slug = m.slug
    WHERE kind_ok AND category_ok AND (module_category_ok OR module_tag_ok)
)
-- Send the counts once, alongside the first item. The left join also covers
-- offset past the last item and empty searches with nonempty alternative facets.
SELECT page.*,
    CASE WHEN row_number() OVER () = 1 THEN json_build_object(
        'total', (SELECT count(*) FROM entries),
        'kinds', ARRAY(
            SELECT json_build_array(kind_code, count(DISTINCT family))
            FROM candidates
            WHERE category_ok AND module_category_ok AND module_tag_ok
            GROUP BY kind_code ORDER BY kind_code
        ),
        'categories', ARRAY(
            SELECT json_build_object('value', i.category, 'label', i.category,
                'description', NULLIF(trim(max(cc.description)), ''), 'count', count(DISTINCT i.family))
            FROM candidates i
            LEFT JOIN catalog_categories cc ON cc.kind_code = i.kind_code AND cc.name = i.category
            WHERE kind_ok AND module_category_ok AND module_tag_ok
            GROUP BY i.category
            ORDER BY min(coalesce(cc.sort_order, 200)), count(DISTINCT i.family) DESC, i.category LIMIT 64
        ),
        'tags', ARRAY(
            SELECT json_build_object('value', t.slug, 'label', t.label, 'group', t.group_name,
                'description', NULLIF(trim(t.description), ''), 'count', count(*))
            FROM matched_tags ct
            JOIN catalog_tags t ON t.slug = ct.tag
            GROUP BY t.slug, t.label, t.group_name, t.description, t.sort_order
            ORDER BY t.group_name, t.sort_order, count(*) DESC, t.label LIMIT 64
        ),
        'modules', ARRAY(
            SELECT json_build_array(slug, count(DISTINCT family), category)
            FROM used_modules
            WHERE module_category_ok AND module_tag_ok
            GROUP BY slug, category ORDER BY count(DISTINCT family) DESC, slug
        ),
        'module_categories', ARRAY(
            SELECT json_build_object('value', mc.name, 'label', mc.name,
                'description', NULLIF(trim(mc.description), ''), 'count', count(DISTINCT u.family))
            FROM used_modules u
            JOIN module_categories mc ON mc.name = u.category
            WHERE module_tag_ok
            GROUP BY mc.name, mc.description, mc.sort_order
            ORDER BY mc.sort_order, count(DISTINCT u.family) DESC, mc.name LIMIT 32
        ),
        'module_tags', ARRAY(
            SELECT json_build_object('value', mt.slug, 'label', mt.label,
                'description', NULLIF(trim(mt.description), ''), 'count', count(DISTINCT u.family))
            FROM used_modules u
            JOIN catalog_module_tags cmt ON cmt.module_slug = u.slug
            JOIN module_tags mt ON mt.slug = cmt.tag
            WHERE module_category_ok
            GROUP BY mt.slug, mt.label, mt.description, mt.sort_order
            ORDER BY mt.sort_order, count(DISTINCT u.family) DESC, mt.label LIMIT 32
        )
    ) END AS stats
FROM (VALUES (1)) AS anchor(n) LEFT JOIN page ON TRUE
