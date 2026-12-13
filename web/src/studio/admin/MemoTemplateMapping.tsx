import { Alert, Badge, Button, Code, Group, Modal, Select, Stack, Text, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconAlertTriangle, IconBookmark } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../app/session';
import { QueryState } from '../../components/QueryState';
import { PdfPages } from '../../features/cts/MemoPreview';
import classes from '../Studio.module.css';

/** The memo fields a template place can hold ("body" is where the memo is written). */
export const MEMO_FIELDS = ['from', 'to', 'date', 'reference', 'subject', 'author', 'designated', 'body'] as const;
export type MemoField = (typeof MEMO_FIELDS)[number];
export type FieldMap = Record<string, MemoField>;

interface Slot {
  name: string;
  part: 'body' | 'header' | 'footer';
  label: string;
  suggested: MemoField | null;
}

interface Places {
  slots: Slot[];
  marks: string[];
  fieldMap: FieldMap;
}

/** ① to ⑳, as the server writes them on the preview. */
const circled = (n: number) => (n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : `(${n})`);
const NONE = 'none';

/**
 * Field mapping: the places a template's Word file marks with bookmarks, each with the memo field
 * it holds, beside the template itself with every place numbered (the one being set stands out).
 */
export function MemoTemplateMapping({
  templateId,
  name,
  onClose,
  onSave,
  saving,
}: {
  templateId: string;
  name: string;
  onClose: () => void;
  onSave: (fieldMap: FieldMap) => void;
  saving: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const phone = useMediaQuery('(max-width: 48em)');
  const places = useQuery({
    queryKey: ['cts', 'memo-templates', templateId, 'places'],
    queryFn: () => api.get<Places>(`/cts/memo-templates/${templateId}/places`),
  });
  const [edited, setEdited] = useState<FieldMap | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const saved = places.data?.fieldMap;
  const map = useMemo(() => edited ?? saved ?? {}, [edited, saved]);
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const slots = places.data?.slots ?? [];

  const preview = useQuery({
    queryKey: ['cts', 'memo-templates', templateId, 'preview', map, focus, lang],
    queryFn: async () =>
      (
        await api.file(
          `/cts/memo-templates/${templateId}/preview?map=${encodeURIComponent(JSON.stringify(map))}&lang=${lang}${focus ? `&focus=${encodeURIComponent(focus)}` : ''}`,
        )
      ).blob.arrayBuffer(),
    enabled: !!places.data && slots.length > 0,
    staleTime: Infinity,
    retry: 1,
    placeholderData: keepPreviousData,
  });

  const fieldName = (f: MemoField | typeof NONE) => t(`studio.memoTemplates.fields.${f}`);
  const data = [...MEMO_FIELDS.map((f) => ({ value: f, label: fieldName(f) })), { value: NONE, label: fieldName(NONE) }];
  const twice = useMemo(() => {
    const seen = new Map<string, number>();
    for (const f of Object.values(map)) seen.set(f, (seen.get(f) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([f]) => f as MemoField);
  }, [map]);
  const set = (slot: string, value: string | null) => {
    const next = { ...map };
    if (!value || value === NONE) delete next[slot];
    else next[slot] = value as MemoField;
    setEdited(next);
    setFocus(slot);
  };
  const marks = places.data?.marks ?? [];
  const mapped = Object.values(map);
  // Where the memo is written, as the server will decide it.
  const bodyAt = marks.includes('body')
    ? 'mark'
    : mapped.includes('body')
      ? 'bookmark'
      : mapped.some((f) => f !== 'author' && f !== 'designated') || marks.some((m) => ['from', 'to', 'date', 'reference', 'subject'].includes(m))
        ? 'page'
        : 'added';

  return (
    <Modal opened onClose={onClose} title={t('studio.memoTemplates.mappingTitle', { name })} size="min(1280px, 96vw)" fullScreen={phone}>
      <QueryState isLoading={places.isLoading} error={places.error} retry={() => void places.refetch()}>
        {places.data &&
          (slots.length === 0 ? (
            <Stack>
              <Alert color="gray" icon={<IconBookmark size={18} />}>
                {t('studio.memoTemplates.noPlaces', { mark: '{{from}}' })}
              </Alert>
              {marks.length > 0 && <MarksFound marks={marks} />}
              <Group justify="flex-end">
                <Button variant="default" onClick={onClose}>
                  {t('app.close')}
                </Button>
              </Group>
            </Stack>
          ) : (
            <div className={classes.mapGrid}>
              <Stack gap="sm" className={classes.mapSide}>
                <Text size="sm" c="dimmed">
                  {t('studio.memoTemplates.mappingHint')}
                </Text>
                <ol className={classes.mapList} aria-label={t('studio.memoTemplates.mapping')}>
                  {slots.map((s, i) => (
                    <li key={s.name} className={classes.mapRow} data-focus={focus === s.name || undefined} onFocusCapture={() => setFocus(s.name)}>
                      <UnstyledButton
                        className={classes.mapNo}
                        data-mapped={!!map[s.name] || undefined}
                        onClick={() => setFocus(s.name)}
                        aria-label={t('studio.memoTemplates.showPlace', { n: i + 1 })}
                      >
                        {circled(i + 1)}
                      </UnstyledButton>
                      <Stack gap={2} miw={0} style={{ flex: 1 }}>
                        <Group gap={6} wrap="nowrap" miw={0}>
                          <Text size="sm" fw={600} truncate="end" dir="ltr">
                            {s.name}
                          </Text>
                          <Badge size="xs" variant="light" color="gray">
                            {t(`studio.memoTemplates.part.${s.part}`)}
                          </Badge>
                        </Group>
                        {s.label && (
                          <Text size="xs" c="dimmed" truncate="end">
                            {t('studio.memoTemplates.beside')} <bdi>{s.label}</bdi>
                          </Text>
                        )}
                      </Stack>
                      <Select
                        aria-label={t('studio.memoTemplates.fieldFor', { n: i + 1, name: s.name })}
                        data={data}
                        value={map[s.name] ?? NONE}
                        onChange={(v) => set(s.name, v)}
                        allowDeselect={false}
                        w={150}
                        size="xs"
                        comboboxProps={{ withinPortal: true }}
                      />
                    </li>
                  ))}
                </ol>
                {twice.length > 0 && (
                  <Alert color="yellow" icon={<IconAlertTriangle size={18} />} py={6}>
                    {t('studio.memoTemplates.twice', { fields: twice.map((f) => fieldName(f)).join('، ') })}
                  </Alert>
                )}
                <Text size="sm">{t(`studio.memoTemplates.bodyAt.${bodyAt}`, { body: '{{body}}' })}</Text>
                {marks.length > 0 && <MarksFound marks={marks} />}
                <Group justify="space-between" mt="auto">
                  <Text size="sm" c="dimmed">
                    {t('studio.memoTemplates.mappedCount', { count: Object.keys(map).length, total: slots.length })}
                  </Text>
                  <Group gap="xs">
                    <Button variant="default" onClick={onClose}>
                      {t('app.cancel')}
                    </Button>
                    <Button loading={saving} onClick={() => onSave(map)}>
                      {t('studio.common.save')}
                    </Button>
                  </Group>
                </Group>
              </Stack>
              <div className={classes.mapPreview}>
                <PdfPages
                  data={preview.data}
                  loading={preview.isLoading}
                  updating={preview.isPlaceholderData || preview.isFetching}
                  error={preview.isError && !preview.data}
                  fit="width"
                />
              </div>
            </div>
          ))}
      </QueryState>
    </Modal>
  );
}

function MarksFound({ marks }: { marks: string[] }) {
  const { t } = useTranslation();
  return (
    <div>
      <Text size="sm" c="dimmed" mb={4}>
        {t('studio.memoTemplates.marksFound')}
      </Text>
      <Group gap={6} dir="ltr">
        {marks.map((m) => (
          <Code key={m}>{`{{${m}}}`}</Code>
        ))}
      </Group>
    </div>
  );
}
