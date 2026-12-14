-- Up Migration
-- More brand colours (14 Dec 2026), and an organisation's own colour as #rrggbb. The web
-- makes the shades and keeps white text on buttons readable (darkening in the same hue).
ALTER TABLE app.tenant_settings
  DROP CONSTRAINT tenant_settings_accent_ck,
  ADD CONSTRAINT tenant_settings_accent_ck CHECK (
    accent IN ('masar', 'emerald', 'teal', 'blue', 'green', 'plum', 'indigo', 'slate',
               'navy', 'sky', 'cyan', 'forest', 'olive', 'violet', 'purple', 'magenta', 'bronze', 'charcoal')
    OR accent ~ '^#[0-9a-f]{6}$');

-- Down Migration
UPDATE app.tenant_settings SET accent = 'masar'
 WHERE accent NOT IN ('masar', 'emerald', 'teal', 'blue', 'green', 'plum', 'indigo', 'slate');
ALTER TABLE app.tenant_settings
  DROP CONSTRAINT tenant_settings_accent_ck,
  ADD CONSTRAINT tenant_settings_accent_ck CHECK (accent IN ('masar', 'emerald', 'teal', 'blue', 'green', 'plum', 'indigo', 'slate'));
