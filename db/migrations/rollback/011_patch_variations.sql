-- Rollback 011_patch_variations.sql
-- Refuses to run while variations exist, because SQL cannot rebuild their text.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM documents WHERE original_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Some patches are stored as variations and need the API to rebuild them';
    END IF;
END $$;

DROP INDEX IF EXISTS idx_documents_original;
ALTER TABLE documents
    DROP CONSTRAINT IF EXISTS documents_variation_is_a_patch,
    DROP COLUMN IF EXISTS original_id;
