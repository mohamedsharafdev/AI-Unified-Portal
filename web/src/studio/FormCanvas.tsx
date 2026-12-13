import { closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ActionIcon, Badge, Button, Group, JsonInput, Modal, Popover, ScrollArea, SegmentedControl, Stack, Text, Tooltip } from '@mantine/core';
import { IconBraces, IconCopy, IconGripVertical, IconLock, IconScan, IconSettings, IconTrash, IconX } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FormAccess } from '../api/types';
import { localized } from '../app/format';
import { FieldControl } from '../features/service/SmartForm';
import { normalizeField, type RawField } from './formModel';
import classes from './FormCanvas.module.css';

export type FieldWidth = 'full' | 'half' | 'third';

/**
 * The form as the requester will see it on a desktop, fields side by side by their width.
 * Hovering a field shows its tools: settings (a floating panel beside it), drag to move,
 * its JSON, clone and remove.
 */
export function FormCanvas({
  fields,
  access,
  selected,
  onSelect,
  onMove,
  onClone,
  onRemove,
  onReplace,
  onWidth,
  settings,
  panel,
  onPanel,
  readOnly,
  title,
  prefix,
}: {
  /** The form's name and the service's reference prefix, on top of the page as the requester sees it. */
  title: string;
  prefix?: string;
  fields: RawField[];
  access: FormAccess | undefined;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onMove: (from: number, to: number) => void;
  onClone: (key: string) => void;
  onRemove: (key: string) => void;
  onReplace: (key: string, next: RawField) => string | null;
  onWidth: (key: string, w: FieldWidth) => void;
  /** The selected field's settings, shown in the floating panel. */
  settings: ReactNode;
  /** The field whose settings panel is open (a new field opens with it). */
  panel: string | null;
  onPanel: (key: string | null) => void;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const [json, setJson] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    onMove(
      fields.findIndex((f) => f.key === e.active.id),
      fields.findIndex((f) => f.key === e.over!.id),
    );
  };
  const jsonField = fields.find((f) => f.key === json);

  return (
    <div className={classes.page}>
      <div className={classes.head}>
        <Text size="xs" fw={600} c="var(--mantine-color-brand-7)">
          {t('studio.canvas.newRequest')}
          {prefix ? ` · ${prefix}` : ''}
        </Text>
        <Text fw={700} size="lg">
          {title || t('studio.kind.form')}
        </Text>
      </div>
      {fields.length === 0 ? (
        <Text c="var(--app-text-muted)" ta="center" py="xl">
          {t('studio.canvas.empty')}
        </Text>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={fields.map((f) => f.key)} strategy={rectSortingStrategy}>
            <div className={classes.grid}>
              {fields.map((f) => (
                <CanvasField
                  key={f.key}
                  field={f}
                  approverOnly={!!access?.submit?.hidden?.includes(f.key)}
                  selected={selected === f.key}
                  panelOpen={panel === f.key}
                  readOnly={readOnly}
                  onSelect={() => onSelect(f.key)}
                  onSettings={() => {
                    onSelect(f.key);
                    onPanel(panel === f.key ? null : f.key);
                  }}
                  onClosePanel={() => onPanel(null)}
                  onJson={() => setJson(f.key)}
                  onClone={() => onClone(f.key)}
                  onRemove={() => {
                    onPanel(null);
                    onRemove(f.key);
                  }}
                  onWidth={(w) => onWidth(f.key, w)}
                  settings={panel === f.key ? settings : null}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}
      {jsonField && <FieldJson field={jsonField} readOnly={readOnly} onClose={() => setJson(null)} onApply={(next) => onReplace(jsonField.key, next)} />}
    </div>
  );
}

function CanvasField({
  field,
  approverOnly,
  selected,
  panelOpen,
  readOnly,
  onSelect,
  onSettings,
  onClosePanel,
  onJson,
  onClone,
  onRemove,
  onWidth,
  settings,
}: {
  field: RawField;
  approverOnly: boolean;
  selected: boolean;
  panelOpen: boolean;
  readOnly: boolean;
  onSelect: () => void;
  onSettings: () => void;
  onClosePanel: () => void;
  onJson: () => void;
  onClone: () => void;
  onRemove: () => void;
  onWidth: (w: FieldWidth) => void;
  settings: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: field.key, disabled: readOnly });
  const label = localized(field.label, i18n.language) || field.key;
  const spec = normalizeField(field);
  const width = field.width ?? 'full';

  const tool = (name: string, icon: ReactNode, onClick: () => void, extra: Record<string, unknown> = {}) => (
    <Tooltip label={name} withinPortal>
      <ActionIcon variant="subtle" color="gray" size={30} aria-label={name} onClick={onClick} {...extra}>
        {icon}
      </ActionIcon>
    </Tooltip>
  );

  return (
    <Popover
      opened={panelOpen}
      onChange={(o) => !o && onClosePanel()}
      position={i18n.dir() === 'rtl' ? 'left-start' : 'right-start'}
      width={400}
      shadow="lg"
      withArrow
      offset={14}
      closeOnClickOutside={false}
      middlewares={{ flip: true, shift: { padding: 16 } }}
      // The target is the field's whole cell (not a button); the Settings tool carries the state.
      withRoles={false}
    >
      <Popover.Target>
        <div
          ref={setNodeRef}
          style={{ transform: CSS.Translate.toString(transform), transition }}
          className={classes.cell}
          data-width={width}
          data-selected={selected || undefined}
          data-dragging={isDragging || undefined}
          data-field={field.key}
        >
          {/* The field as the requester sees it; a click selects it. */}
          <div className={classes.control} onClick={onSelect} onDoubleClick={onSettings} aria-hidden>
            <FieldControl
              field={spec}
              label={label}
              description={field.help ? localized(field.help, i18n.language) : undefined}
              required={!!field.required}
              value={field.default}
              disabled
              onChange={() => undefined}
            />
          </div>
          <Group gap={4} className={classes.badges}>
            {approverOnly && (
              <Badge size="xs" variant="light" color="blue">
                {t('studio.form.approverOnlyShort')}
              </Badge>
            )}
            {field.prefill && <IconLock size={13} aria-label={t('studio.form.prefilled')} />}
            {field.fromInvoice && <IconScan size={13} aria-label={t('studio.invoice.badge')} />}
          </Group>
          {/* The tools, over the field's top corner on hover (and while selected). */}
          {!readOnly && (
            <div className={classes.tools} role="toolbar" aria-label={t('studio.canvas.tools', { name: label })}>
              {tool(t('studio.canvas.settings'), <IconSettings size={16} />, onSettings, { 'data-active': panelOpen || undefined })}
              <Tooltip label={t('studio.canvas.drag')} withinPortal>
                <ActionIcon
                  ref={setActivatorNodeRef}
                  variant="subtle"
                  color="gray"
                  size={30}
                  className={classes.grab}
                  aria-label={t('studio.form.dragField', { name: label })}
                  {...attributes}
                  {...listeners}
                >
                  <IconGripVertical size={16} />
                </ActionIcon>
              </Tooltip>
              {tool(t('studio.canvas.json'), <IconBraces size={16} />, onJson)}
              {tool(t('studio.canvas.clone'), <IconCopy size={16} />, onClone)}
              {tool(t('studio.canvas.remove'), <IconTrash size={16} />, onRemove, { color: 'red' })}
            </div>
          )}
        </div>
      </Popover.Target>
      <Popover.Dropdown className={classes.panel} data-panel={field.key}>
        <Group justify="space-between" mb="sm" wrap="nowrap">
          <Text fw={600} size="sm" truncate="end">
            {label}
          </Text>
          <ActionIcon variant="subtle" color="gray" size="sm" aria-label={t('app.close')} onClick={onClosePanel}>
            <IconX size={14} />
          </ActionIcon>
        </Group>
        <Stack gap={4} mb="md">
          <Text size="sm" fw={500}>
            {t('studio.canvas.width')}
          </Text>
          <SegmentedControl
            fullWidth
            size="xs"
            value={width}
            onChange={(v) => onWidth(v as FieldWidth)}
            disabled={readOnly}
            data={(['full', 'half', 'third'] as const).map((w) => ({ value: w, label: t(`studio.canvas.w.${w}`) }))}
          />
        </Stack>
        <ScrollArea.Autosize mah="min(62vh, 640px)" type="auto" offsetScrollbars>
          {settings}
        </ScrollArea.Autosize>
      </Popover.Dropdown>
    </Popover>
  );
}

/** One field's definition as JSON: read, or edit and apply (checked before it replaces the field). */
function FieldJson({
  field,
  readOnly,
  onClose,
  onApply,
}: {
  field: RawField;
  readOnly: boolean;
  onClose: () => void;
  onApply: (next: RawField) => string | null;
}) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState(() => JSON.stringify(field, null, 2));
  const [error, setError] = useState<string | null>(null);
  const apply = () => {
    let next: unknown;
    try {
      next = JSON.parse(text);
    } catch {
      setError(t('studio.canvas.jsonBad'));
      return;
    }
    if (!next || typeof next !== 'object' || Array.isArray(next) || typeof (next as RawField).key !== 'string' || typeof (next as RawField).type !== 'string') {
      setError(t('studio.canvas.jsonShape'));
      return;
    }
    const problem = onApply(next as RawField);
    if (problem) setError(problem);
    else onClose();
  };
  return (
    <Modal opened onClose={onClose} size="lg" title={t('studio.canvas.jsonTitle', { name: localized(field.label, i18n.language) || field.key })}>
      <Stack>
        <JsonInput
          value={text}
          onChange={(v) => (setText(v), setError(null))}
          autosize
          minRows={10}
          maxRows={24}
          formatOnBlur
          readOnly={readOnly}
          error={error}
          dir="ltr"
          aria-label={t('studio.canvas.json')}
          classNames={{ input: classes.mono }}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          {!readOnly && <Button onClick={apply}>{t('studio.canvas.jsonApply')}</Button>}
        </Group>
      </Stack>
    </Modal>
  );
}
