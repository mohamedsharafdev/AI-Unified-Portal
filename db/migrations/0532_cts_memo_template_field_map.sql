-- Up Migration
-- Field mapping for memo templates: which memo field each Word bookmark of the template holds
-- ({"DocumentSender": "from", "Creator": "author", ...}), set in Studio > Memo templates.
-- Bookmarks left out are not used; {{marks}} typed in the template need no mapping.
ALTER TABLE app.cts_memo_template ADD COLUMN field_map jsonb NOT NULL DEFAULT '{}'
  CONSTRAINT cts_memo_template_field_map_ck CHECK (jsonb_typeof(field_map) = 'object');

-- Down Migration
ALTER TABLE app.cts_memo_template DROP COLUMN field_map;
