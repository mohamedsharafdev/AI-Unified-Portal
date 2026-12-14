import { ActionIcon, Badge, Button, Chip, Drawer, Group, Menu, Select, Stack, Text, TextInput } from '@mantine/core';
import { useDisclosure, useMediaQuery } from '@mantine/hooks';
import { IconAdjustmentsHorizontal, IconBookmark, IconBookmarkPlus, IconTrash, IconX } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { notify } from '../../app/notify';
import { activeCount, type InboxFilter, type Since, type Sort, useInboxFilter, useSavedViews, viewQuery } from './inboxFilters';
import classes from './InboxPage.module.css';
import type { Item } from './quick';

const PRIORITIES = [1, 2, 3, 4, 5];

/**
 * The inbox's filter button (with how many filters are on) and saved views. The panel opens
 * from the side on a wide screen and from the bottom on a phone.
 */
export function InboxFilterButton({ items, nameOf }: { items: Item[]; nameOf: (id: string) => string }) {
  const { t } = useTranslation();
  // At the end of the line (Mantine mirrors right to left in Arabic).
  const wide = useMediaQuery('(min-width: 48em)', true, { getInitialValueInEffect: false });
  const [opened, { toggle, close }] = useDisclosure(false);
  const { filter } = useInboxFilter();
  const n = activeCount(filter);
  const button = (
    <Button
      variant={n ? 'light' : 'default'}
      size="sm"
      leftSection={<IconAdjustmentsHorizontal size={16} aria-hidden />}
      rightSection={
        n ? (
          <Badge size="xs" circle>
            {n}
          </Badge>
        ) : undefined
      }
      onClick={toggle}
      aria-expanded={opened}
    >
      {t('inbox.filters.button')}
    </Button>
  );
  const panel = <FilterPanel items={items} nameOf={nameOf} onDone={close} />;
  return (
    <Group gap="xs" wrap="nowrap">
      {button}
      <Drawer
        opened={opened}
        onClose={close}
        position={wide ? 'right' : 'bottom'}
        size={wide ? 380 : 'auto'}
        title={t('inbox.filters.title')}
        radius={wide ? 0 : 'md'}
      >
        {panel}
      </Drawer>
      <ViewsMenu />
    </Group>
  );
}

function FilterPanel({ items, nameOf, onDone }: { items: Item[]; nameOf: (id: string) => string; onDone: () => void }) {
  const { t } = useTranslation();
  const { filter, set, clear } = useInboxFilter();
  const stages = [...new Set(items.map((i) => i.ask).filter((a): a is string => !!a))].sort();
  const people = [...new Set(items.map((i) => i.requestedBy))].map((id) => ({ value: id, label: nameOf(id) })).sort((a, b) => a.label.localeCompare(b.label));
  return (
    <Stack gap="sm">
      <Field label={t('inbox.filters.due')}>
        <Chip.Group multiple={false} value={filter.due ?? ''} onChange={(v) => set({ due: v || null })}>
          <Group gap={6}>
            <Chip value="" size="xs">
              {t('inbox.filters.any')}
            </Chip>
            {(['overdue', 'near', 'onTime'] as const).map((d) => (
              <Chip key={d} value={d} size="xs">
                {t(`inbox.due.${d}`)}
              </Chip>
            ))}
          </Group>
        </Chip.Group>
      </Field>
      <Field label={t('inbox.filters.priority')}>
        <Chip.Group multiple value={filter.priorities.map(String)} onChange={(v) => set({ pri: v.length ? [...v].sort().join(',') : null })}>
          <Group gap={6}>
            {PRIORITIES.map((p) => (
              <Chip key={p} value={String(p)} size="xs">
                {t(`inbox.priority.${p}`)}
              </Chip>
            ))}
          </Group>
        </Chip.Group>
      </Field>
      <Select
        size="sm"
        label={t('inbox.filters.stage')}
        placeholder={t('inbox.filters.anyStage')}
        data={stages}
        value={filter.stage}
        onChange={(v) => set({ stage: v })}
        clearable
        searchable
        comboboxProps={{ withinPortal: true }}
      />
      <Select
        size="sm"
        label={t('inbox.filters.from')}
        placeholder={t('inbox.filters.anyone')}
        data={people}
        value={filter.from}
        onChange={(v) => set({ from: v })}
        clearable
        searchable
        comboboxProps={{ withinPortal: true }}
      />
      <Field label={t('inbox.filters.since')}>
        <Chip.Group multiple={false} value={filter.since ?? ''} onChange={(v) => set({ since: v || null })}>
          <Group gap={6}>
            {(['', 'today', '7d', '30d'] as ('' | Since)[]).map((s) => (
              <Chip key={s || 'any'} value={s} size="xs">
                {t(`inbox.filters.sinceOption.${s || 'any'}`)}
              </Chip>
            ))}
          </Group>
        </Chip.Group>
      </Field>
      <Select
        size="sm"
        label={t('inbox.filters.sort')}
        data={(['urgent', 'oldest', 'newest', 'priority'] as Sort[]).map((s) => ({ value: s, label: t(`inbox.filters.sortOption.${s}`) }))}
        value={filter.sort}
        onChange={(v) => set({ sort: v && v !== 'urgent' ? v : null })}
        allowDeselect={false}
        comboboxProps={{ withinPortal: true }}
      />
      <Group justify="space-between" mt={4}>
        <Button variant="subtle" size="sm" onClick={clear} disabled={!activeCount(filter) && filter.sort === 'urgent'}>
          {t('inbox.filters.clearAll')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('inbox.filters.done')}
        </Button>
      </Group>
    </Stack>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Stack gap={4} role="group" aria-label={label}>
      <Text size="sm" fw={500}>
        {label}
      </Text>
      {children}
    </Stack>
  );
}

/** Saved views: the current filters under a name, on this device. */
function ViewsMenu() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [views, setViews] = useSavedViews();
  const [naming, setNaming] = useState<string | null>(null);
  const current = viewQuery(params);
  const save = () => {
    const name = (naming ?? '').trim();
    if (!name || !current) return;
    setViews([...views.filter((v) => v.name !== name), { name, query: current }]);
    setNaming(null);
    notify(t('inbox.views.saved', { name }), 'green');
  };
  const apply = (query: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(query);
        for (const k of ['open', 'show', 'dir']) {
          const v = p.get(k);
          if (v) next.set(k, v);
        }
        return next;
      },
      { replace: true },
    );
  return (
    <Menu position="bottom-end" width={260} closeOnItemClick={false} onClose={() => setNaming(null)}>
      <Menu.Target>
        <ActionIcon variant="default" size={36} aria-label={t('inbox.views.title')}>
          <IconBookmark size={18} aria-hidden />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{t('inbox.views.title')}</Menu.Label>
        {views.length === 0 && (
          <Text size="sm" c="var(--app-text-muted)" px="sm" py={6}>
            {t('inbox.views.none')}
          </Text>
        )}
        {views.map((v) => (
          <Menu.Item
            key={v.name}
            onClick={() => apply(v.query)}
            data-active={v.query === current || undefined}
            rightSection={
              <ActionIcon
                component="span"
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={t('inbox.views.delete', { name: v.name })}
                onClick={(e) => {
                  e.stopPropagation();
                  setViews(views.filter((x) => x.name !== v.name));
                }}
              >
                <IconTrash size={14} aria-hidden />
              </ActionIcon>
            }
          >
            <bdi>{v.name}</bdi>
          </Menu.Item>
        ))}
        <Menu.Divider />
        {naming === null ? (
          <Menu.Item leftSection={<IconBookmarkPlus size={16} aria-hidden />} disabled={!current} onClick={() => setNaming('')}>
            {t('inbox.views.saveCurrent')}
          </Menu.Item>
        ) : (
          <Group gap={6} px="xs" py={6} wrap="nowrap">
            <TextInput
              size="xs"
              autoFocus
              aria-label={t('inbox.views.name')}
              placeholder={t('inbox.views.name')}
              value={naming}
              onChange={(e) => setNaming(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && save()}
              maxLength={40}
              style={{ flex: 1 }}
            />
            <Button size="xs" onClick={save} disabled={!naming.trim()}>
              {t('inbox.views.save')}
            </Button>
          </Group>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/** The filters that are on, each removable, with how many rows remain. */
export function ActiveFilters({ filter, shown, nameOf }: { filter: InboxFilter; shown: number; nameOf: (id: string) => string }) {
  const { t } = useTranslation();
  const { set, clear } = useInboxFilter();
  const chips: { key: string; label: string; remove: () => void }[] = [];
  if (filter.due) chips.push({ key: 'due', label: t(`inbox.due.${filter.due}`), remove: () => set({ due: null }) });
  for (const p of filter.priorities)
    chips.push({
      key: `pri${p}`,
      label: t(`inbox.priority.${p}`),
      remove: () => set({ pri: filter.priorities.filter((x) => x !== p).join(',') || null }),
    });
  if (filter.stage) chips.push({ key: 'stage', label: filter.stage, remove: () => set({ stage: null }) });
  if (filter.from) chips.push({ key: 'from', label: t('inbox.filters.fromName', { name: nameOf(filter.from) }), remove: () => set({ from: null }) });
  if (filter.since) chips.push({ key: 'since', label: t(`inbox.filters.sinceOption.${filter.since}`), remove: () => set({ since: null }) });
  if (filter.sort !== 'urgent') chips.push({ key: 'sort', label: t(`inbox.filters.sortOption.${filter.sort}`), remove: () => set({ sort: null }) });
  if (chips.length === 0) return null;
  return (
    <Group gap="xs" className={classes.activeFilters} aria-label={t('inbox.filters.active')} role="group">
      {chips.map((c) => (
        <Button
          key={c.key}
          size="compact-sm"
          variant="light"
          radius="xl"
          rightSection={<IconX size={14} aria-hidden />}
          onClick={c.remove}
          aria-label={t('inbox.filters.remove', { name: c.label })}
        >
          <bdi>{c.label}</bdi>
        </Button>
      ))}
      <Text size="sm" c="var(--app-text-muted)" aria-live="polite">
        {t('inbox.filters.showing', { count: shown })}
      </Text>
      {chips.length > 1 && (
        <Button size="compact-sm" variant="subtle" onClick={clear}>
          {t('inbox.filters.clearAll')}
        </Button>
      )}
    </Group>
  );
}
