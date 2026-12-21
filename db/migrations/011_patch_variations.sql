-- Store a tweaked patch as a variation of the patch it was made from.
--
-- original_id points at the original, and body then holds only the lines that
-- differ from it. An original is always a whole patch that belongs to an item,
-- never another variation.

ALTER TABLE documents
    ADD COLUMN original_id UUID REFERENCES documents(id),
    ADD CONSTRAINT documents_variation_is_a_patch
        CHECK (original_id IS NULL OR (kind_code = 1 AND original_id <> id));

CREATE INDEX idx_documents_original ON documents (original_id) WHERE original_id IS NOT NULL;
