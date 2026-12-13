import { Button, Card, Group, SegmentedControl, Text, Title } from '@mantine/core';
import { type ReactNode, useMemo, useState } from 'react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { type FormValues, SmartForm } from '../features/service/SmartForm';
import { normalizeForm, type RawForm } from './formModel';
import classes from './LivePreview.module.css';

/**
 * Live preview beside the designer: the form exactly as a requester will fill it, on a phone or
 * a desktop, in English or Arabic (right to left), changing as fields are added, moved or edited.
 * The selected field is outlined so the admin sees where it lands. Typing here tries conditions.
 */
export function LivePreview({
  form,
  name,
  prefix,
  selected,
  device: initialDevice = 'phone',
}: {
  form: RawForm;
  name: string;
  prefix?: string;
  selected: string | null;
  device?: 'phone' | 'desktop';
}) {
  const { t, i18n } = useTranslation();
  const [device, setDevice] = useState<'phone' | 'desktop'>(initialDevice);
  const [lang, setLang] = useState<'en' | 'ar'>(i18n.language === 'ar' ? 'ar' : 'en');
  const [values, setValues] = useState<FormValues>({});
  // Follows the page when its language changes; the button tries the other one.
  const [pageLang, setPageLang] = useState(i18n.language);
  if (pageLang !== i18n.language) {
    setPageLang(i18n.language);
    setLang(i18n.language === 'ar' ? 'ar' : 'en');
  }
  const schema = useMemo(() => normalizeForm(form), [form]);
  // The preview's own language, without changing the page's.
  const local = useMemo(() => i18n.cloneInstance({ lng: lang }), [i18n, lang]);
  const other = lang === 'ar' ? 'en' : 'ar';
  return (
    <Card className={classes.card} padding={0} component="section" aria-labelledby="live-preview">
      <Group className={classes.head} justify="space-between" wrap="nowrap">
        <Title order={2} size="h5" id="live-preview">
          {t('studio.form.livePreview')}
        </Title>
        <Group gap={6} wrap="nowrap">
          <div role="group" aria-label={t('studio.form.previewOn')}>
            <SegmentedControl
              size="xs"
              value={device}
              onChange={(v) => setDevice(v as 'phone' | 'desktop')}
              data={[
                { value: 'phone', label: t('studio.form.phone') },
                { value: 'desktop', label: t('studio.form.desktop') },
              ]}
            />
          </div>
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={() => setLang(other)}
            lang={other}
            title={t('studio.form.previewIn', { lang: other === 'ar' ? 'العربية' : 'English' })}
          >
            {other === 'ar' ? 'العربية' : 'English'}
          </Button>
        </Group>
      </Group>
      <div className={classes.stage} data-device={device}>
        <I18nextProvider i18n={local}>
          <Frame lang={lang} name={name} prefix={prefix} selected={selected}>
            {form.fields.length === 0 ? (
              <Text size="sm" c="var(--app-text-muted)">
                {local.t('studio.form.previewEmpty')}
              </Text>
            ) : (
              <SmartForm form={schema} values={values} onChange={setValues} errors={{}} />
            )}
          </Frame>
        </I18nextProvider>
      </div>
      <Group justify="space-between" className={classes.foot}>
        <Text size="xs" c="var(--app-text-muted)">
          {t('studio.form.previewHelp')}
        </Text>
        <Button size="compact-xs" variant="subtle" onClick={() => setValues({})}>
          {t('studio.form.clearPreview')}
        </Button>
      </Group>
    </Card>
  );
}

function Frame({ lang, name, prefix, selected, children }: { lang: 'en' | 'ar'; name: string; prefix?: string; selected: string | null; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className={classes.frame} dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
      <div className={classes.top}>
        <Text className={classes.eyebrow}>
          {t('studio.form.newRequest')}
          {prefix ? ` · ${prefix}` : ''}
        </Text>
        <Text className={classes.name}>
          <bdi>{name}</bdi>
        </Text>
      </div>
      <div className={classes.body}>
        {/* The field selected in the designer is outlined here. */}
        {selected && (
          <style>{`[data-preview-body] [data-field="${CSS.escape(selected)}"] { outline: 2px solid var(--mantine-color-brand-6); outline-offset: 6px; border-radius: 8px; }`}</style>
        )}
        <div data-preview-body>{children}</div>
      </div>
      <div className={classes.submit} aria-hidden>
        {t('service.submit')}
      </div>
    </div>
  );
}
