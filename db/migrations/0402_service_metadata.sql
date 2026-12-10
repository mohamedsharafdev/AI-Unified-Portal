-- Up Migration
-- Service metadata for both languages and for finding a service by its meaning:
--   description_ar, category_ar  Arabic description and category (English stays the fallback)
--   keywords                     {"en": [...], "ar": [...]}: words and synonyms people use for the
--                                service. Catalog search matches them now; the Phase 6 assistant
--                                uses them to recommend the right service.
ALTER TABLE app.service_version
  ADD COLUMN description_ar text,
  ADD COLUMN category_ar    text,
  ADD COLUMN keywords       jsonb NOT NULL DEFAULT '{"en": [], "ar": []}'::jsonb,
  ADD CONSTRAINT service_version_keywords_ck CHECK (
    jsonb_typeof(keywords) = 'object'
    AND jsonb_typeof(coalesce(keywords -> 'en', '[]'::jsonb)) = 'array'
    AND jsonb_typeof(coalesce(keywords -> 'ar', '[]'::jsonb)) = 'array');

-- Down Migration
ALTER TABLE app.service_version
  DROP CONSTRAINT service_version_keywords_ck,
  DROP COLUMN keywords,
  DROP COLUMN category_ar,
  DROP COLUMN description_ar;
