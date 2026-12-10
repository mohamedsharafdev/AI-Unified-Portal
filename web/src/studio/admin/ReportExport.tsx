import { closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ActionIcon,
  Box,
  Button,
  Checkbox,
  Drawer,
  Group,
  Kbd,
  ScrollArea,
  SegmentedControl,
  Stack,
  Table,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { IconDeviceFloppy, IconDownload, IconGripVertical, IconPencil, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { COMMON_COLUMNS, cellValue, type ExportColumn, type ExportOptions, exportReport, type ReportData, type RequestList } from './reportExport';
import classes from './ReportExport.module.css';

interface Layout {
  name: string;
  format: 'xlsx' | 'docx';
  sections: { summary: boolean; list: boolean };
  columns: ExportColumn[];
}

const layoutsKey = (userId: string, app: string) => `masar.report-layouts.${userId}.${app}`;

/**
 * Export a report to Excel or Word: the file type, which sections, which columns of
 * the request list (the common ones and each service's form fields), in what order and
 * under what heading, in which language and calendar. Layouts can be saved and reused.
 * The file is built in the browser from the same data as the screen.
 */
export function ReportExport({
  opened,
  onClose,
  app,
  appName,
  days,
  report,
}: {
  opened: boolean;
  onClose: () => void;
  app: string;
  appName: string;
  days: string;
  report: ReportData;
}) {
  const { t, i18n } = useTranslation();
  const { api, me } = useSession();
  const list = useQuery({
    queryKey: ['studio', 'insights', 'requests', app, days],
    queryFn: () => api.get<RequestList>(`/studio/insights/reports/${app}/requests?days=${days}`),
    enabled: opened,
  });
  const [format, setFormat] = useState<'xlsx' | 'docx'>('xlsx');
  const [lang, setLang] = useState<'en' | 'ar'>(i18n.language === 'ar' ? 'ar' : 'en');
  const [calendar, setCalendar] = useState<'gregory' | 'islamic'>('gregory');
  const [sections, setSections] = useState({ summary: true, list: true });
  const [custom, setCustom] = useState<ExportColumn[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [layouts, setLayouts] = useState<Layout[]>(() => JSON.parse(localStorage.getItem(layoutsKey(me.id, app)) ?? '[]') as Layout[]);
  const [layoutName, setLayoutName] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const lng = lang;

  // Columns: the common ones on, then every form field (off until chosen). Headings follow the file's language.
  const fresh = useMemo<ExportColumn[]>(() => {
    const common: ExportColumn[] = COMMON_COLUMNS.map((k) => ({
      key: k,
      kind: 'common',
      label: t(`studio.export.col.${k}`, { lng }),
      on: k !== 'stage' && k !== 'hoursToClose',
    }));
    const form: ExportColumn[] = (list.data?.fields ?? []).map((f) => ({
      key: f.key,
      kind: 'form',
      label: (lng === 'ar' && f.label.ar) || f.label.en,
      on: false,
    }));
    return [...common, ...form];
  }, [list.data, lng, t]);
  // The user's arrangement once they change anything; until then the defaults (which follow the language).
  const freshLabel = useMemo(() => new Map(fresh.map((c) => [c.key, c.label])), [fresh]);
  const columns = (custom ?? fresh).map((c) => (c.renamed ? c : { ...c, label: freshLabel.get(c.key) ?? c.label }));
  const setColumns = (next: ExportColumn[] | ((cs: ExportColumn[]) => ExportColumn[])) =>
    setCustom((prev) => (typeof next === 'function' ? next(prev ?? fresh) : next));

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    setColumns((cs) =>
      arrayMove(
        cs,
        cs.findIndex((c) => c.key === e.active.id),
        cs.findIndex((c) => c.key === e.over!.id),
      ),
    );
  };
  const patch = (key: string, p: Partial<ExportColumn>) => setColumns((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));

  const saveLayouts = (next: Layout[]) => {
    setLayouts(next);
    localStorage.setItem(layoutsKey(me.id, app), JSON.stringify(next));
  };
  const saveLayout = () => {
    const name = layoutName.trim();
    if (!name) return;
    saveLayouts([...layouts.filter((l) => l.name !== name), { name, format, sections, columns }]);
    setActive(name);
    setLayoutName('');
    notify(t('studio.export.layoutSaved', { name }), 'green');
  };
  const applyLayout = (l: Layout) => {
    setActive(l.name);
    setFormat(l.format);
    setSections(l.sections);
    // Keep the saved order and headings; add form fields that appeared since, switched off.
    const known = new Set(l.columns.map((c) => c.key));
    setColumns([...l.columns, ...fresh.filter((c) => !known.has(c.key)).map((c) => ({ ...c, on: false }))]);
  };

  const on = columns.filter((c) => c.on);
  const rows = list.data?.rows ?? [];
  const words: ExportOptions['words'] = {
    service: t('studio.insights.service', { lng }),
    total: t('studio.insights.total', { lng }),
    summary: t('studio.export.sheetSummary', { lng }),
    list: t('studio.export.sheetList', { lng }),
    yes: t('form.yes', { lng }),
    no: t('form.no', { lng }),
    generated: t('studio.export.generated', { lng, at: new Date().toLocaleString(lng === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB') }),
    state: Object.fromEntries(
      ['awaiting_approval', 'returned', 'fulfilment', 'closed', 'cancelled', 'approved', 'rejected'].map((s) => [s, t(`studio.export.state.${s}`, { lng })]),
    ),
  };
  const options: ExportOptions = {
    format,
    lang,
    calendar,
    sections,
    columns,
    title: `${appName} · ${(lng === 'ar' && report.title.ar) || report.title.en}`,
    subtitle: t('studio.export.subtitle', { lng, days, n: rows.length }),
    words,
  };
  const fieldMap = useMemo(() => new Map((list.data?.fields ?? []).map((f) => [f.key, f])), [list.data]);
  const nothing = !sections.summary && !(sections.list && on.length);

  const run = async () => {
    setBusy(true);
    try {
      await exportReport(report, sections.list ? (list.data ?? null) : null, options, `masar-${app}-${new Date().toISOString().slice(0, 10)}`);
      notify(t('studio.export.done'), 'green');
      onClose();
    } catch {
      notify(t('studio.export.failed'), 'red');
    } finally {
      setBusy(false);
    }
  };

  const commonCols = columns.filter((c) => c.kind === 'common');
  const formCols = columns.filter((c) => c.kind === 'form');

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position={i18n.dir() === 'rtl' ? 'left' : 'right'}
      size={560}
      padding={0}
      title={
        <Box>
          <Text fw={600} size="lg">
            {t('studio.export.title')}
          </Text>
          <Text size="sm" c="dimmed">
            {t('studio.export.uses', { days })}
          </Text>
        </Box>
      }
      classNames={{ header: classes.header, body: classes.body }}
      transitionProps={{ duration: 220, timingFunction: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }}
    >
      <ScrollArea className={classes.scroll} type="auto">
        <Stack gap="lg" p="lg">
          <section>
            <Text className={classes.label}>{t('studio.export.fileType')}</Text>
            <div className={classes.formats} role="radiogroup" aria-label={t('studio.export.fileType')}>
              {(['xlsx', 'docx'] as const).map((f) => (
                <UnstyledButton
                  key={f}
                  role="radio"
                  aria-checked={format === f}
                  className={classes.format}
                  data-on={format === f || undefined}
                  onClick={() => setFormat(f)}
                >
                  <span className={classes.fileIcon} data-f={f}>
                    {f.toUpperCase()}
                  </span>
                  <span>
                    <Text fw={600}>{t(`studio.export.${f}`)}</Text>
                    <Text size="xs" c="dimmed">
                      {t(`studio.export.${f}Hint`)}
                    </Text>
                  </span>
                  <span className={classes.radio} aria-hidden />
                </UnstyledButton>
              ))}
            </div>
          </section>

          <section>
            <Group justify="space-between" mb={8}>
              <Text className={classes.label} mb={0}>
                {t('studio.export.layouts')}
              </Text>
            </Group>
            <Group gap={8}>
              {layouts.map((l) => (
                <Group key={l.name} gap={0} className={classes.layout} data-on={active === l.name || undefined}>
                  <UnstyledButton onClick={() => applyLayout(l)} className={classes.layoutName}>
                    {l.name}
                  </UnstyledButton>
                  <ActionIcon
                    size="sm"
                    variant="transparent"
                    color="inherit"
                    aria-label={t('studio.export.deleteLayout', { name: l.name })}
                    onClick={() => saveLayouts(layouts.filter((x) => x.name !== l.name))}
                  >
                    <IconTrash size={13} />
                  </ActionIcon>
                </Group>
              ))}
              {!layouts.length && (
                <Text size="sm" c="dimmed">
                  {t('studio.export.noLayouts')}
                </Text>
              )}
            </Group>
            <Group gap={8} mt="sm" wrap="nowrap">
              <TextInput
                size="sm"
                style={{ flex: 1 }}
                value={layoutName}
                onChange={(e) => setLayoutName(e.currentTarget.value)}
                placeholder={t('studio.export.layoutName')}
                aria-label={t('studio.export.layoutName')}
              />
              <Button size="sm" variant="light" leftSection={<IconDeviceFloppy size={16} />} disabled={!layoutName.trim()} onClick={saveLayout}>
                {t('studio.export.saveLayout')}
              </Button>
            </Group>
          </section>

          <section>
            <Text className={classes.label}>{t('studio.export.sections')}</Text>
            <Stack gap={8}>
              <Checkbox
                label={t('studio.export.sectionSummary')}
                checked={sections.summary}
                onChange={(e) => setSections({ ...sections, summary: e.currentTarget.checked })}
              />
              <Checkbox
                label={t('studio.export.sectionList', { n: rows.length })}
                checked={sections.list}
                onChange={(e) => setSections({ ...sections, list: e.currentTarget.checked })}
              />
            </Stack>
          </section>

          {sections.list && (
            <section>
              <Group justify="space-between" mb={8}>
                <Text className={classes.label} mb={0}>
                  {t('studio.export.columns')}
                </Text>
                <Button variant="subtle" size="compact-sm" onClick={() => setColumns((cs) => cs.map((c) => ({ ...c, on: true })))}>
                  {t('studio.export.selectAll')}
                </Button>
              </Group>
              <div className={classes.cols}>
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                  <SortableContext items={columns.map((c) => c.key)} strategy={verticalListSortingStrategy}>
                    {commonCols.map((c) => (
                      <ColumnRow key={c.key} c={c} editing={editing === c.key} setEditing={setEditing} patch={patch} />
                    ))}
                    {formCols.length > 0 && <div className={classes.group}>{t('studio.export.formFields')}</div>}
                    {formCols.map((c) => (
                      <ColumnRow
                        key={c.key}
                        c={c}
                        editing={editing === c.key}
                        setEditing={setEditing}
                        patch={patch}
                        hint={fieldMap.get(c.key)?.services.join(', ')}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              </div>
              <Text size="xs" c="dimmed" mt={6}>
                {t('studio.export.columnsHint')}
              </Text>
            </section>
          )}

          <section>
            <Text className={classes.label}>{t('studio.export.options')}</Text>
            <Group justify="space-between" mb={8}>
              <Text size="sm">{t('studio.export.language')}</Text>
              <SegmentedControl
                size="xs"
                value={lang}
                onChange={(v) => setLang(v as 'en' | 'ar')}
                data={[
                  { value: 'en', label: 'English' },
                  { value: 'ar', label: 'العربية' },
                ]}
              />
            </Group>
            <Group justify="space-between">
              <Text size="sm">{t('studio.export.dates')}</Text>
              <SegmentedControl
                size="xs"
                value={calendar}
                onChange={(v) => setCalendar(v as 'gregory' | 'islamic')}
                data={[
                  { value: 'gregory', label: t('studio.export.gregorian') },
                  { value: 'islamic', label: t('studio.export.hijri') },
                ]}
              />
            </Group>
          </section>

          {sections.list && on.length > 0 && rows.length > 0 && (
            <section>
              <Text className={classes.label}>{t('studio.export.preview')}</Text>
              <div className={classes.preview} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
                <Table.ScrollContainer minWidth={on.length * 120}>
                  <Table withColumnBorders fz="xs" className={classes.previewTable}>
                    <Table.Thead>
                      <Table.Tr>
                        {on.map((c) => (
                          <Table.Th key={c.key}>{c.label}</Table.Th>
                        ))}
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {rows.slice(0, 4).map((r) => (
                        <Table.Tr key={r.number}>
                          {on.map((c) => (
                            <Table.Td key={c.key}>{cellValue(r, c, fieldMap, options)}</Table.Td>
                          ))}
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              </div>
            </section>
          )}
        </Stack>
      </ScrollArea>
      <div className={classes.footer}>
        <Text size="sm" c="dimmed">
          <b>{t('studio.export.count', { n: rows.length })}</b>
          {sections.list ? ` · ${t('studio.export.colCount', { n: on.length })}` : ''}
        </Text>
        <Group gap={8} ms="auto">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button
            leftSection={<IconDownload size={17} />}
            rightSection={<Kbd size="xs">Enter</Kbd>}
            onClick={() => void run()}
            loading={busy || list.isLoading}
            disabled={nothing}
          >
            {t(`studio.export.download.${format}`)}
          </Button>
        </Group>
      </div>
    </Drawer>
  );
}

function ColumnRow({
  c,
  editing,
  setEditing,
  patch,
  hint,
}: {
  c: ExportColumn;
  editing: boolean;
  setEditing: (k: string | null) => void;
  patch: (k: string, p: Partial<ExportColumn>) => void;
  hint?: string;
}) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: c.key });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={classes.col}
      data-off={!c.on || undefined}
      data-dragging={isDragging || undefined}
    >
      <ActionIcon
        variant="transparent"
        color="gray"
        size="sm"
        className={classes.grip}
        aria-label={t('studio.export.move', { name: c.label })}
        {...attributes}
        {...listeners}
      >
        <IconGripVertical size={15} />
      </ActionIcon>
      <Checkbox size="xs" checked={c.on} onChange={(e) => patch(c.key, { on: e.currentTarget.checked })} aria-label={c.label} />
      {editing ? (
        <TextInput
          size="xs"
          autoFocus
          className={classes.rename}
          value={c.label}
          onChange={(e) => patch(c.key, { label: e.currentTarget.value, renamed: true })}
          onBlur={() => setEditing(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setEditing(null);
            }
          }}
          aria-label={t('studio.export.rename', { name: c.label })}
        />
      ) : (
        <Text size="sm" className={classes.colName}>
          {c.label}
        </Text>
      )}
      {hint && (
        <Text size="xs" c="dimmed" className={classes.colHint}>
          {hint}
        </Text>
      )}
      <ActionIcon
        variant="subtle"
        color="gray"
        size="sm"
        aria-label={t('studio.export.rename', { name: c.label })}
        onClick={() => setEditing(editing ? null : c.key)}
      >
        <IconPencil size={14} />
      </ActionIcon>
    </div>
  );
}
