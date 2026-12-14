import { ActionIcon, Badge, Button, Checkbox, Group, Modal, MultiSelect, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { IconPencil, IconPlus, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { errorMessage, QueryState } from '../../components/QueryState';
import { UserPicker } from '../../features/service/UserPicker';
import { useUnits } from './AdminShared';
import classes from './OtherHours.module.css';
import { treeOrder, unitName } from './peopleApi';

type Day = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
const DAYS: Day[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

interface OtherCalendar {
  id: string;
  name: string;
  timezone: string;
  workingHours: Partial<Record<Day, [string, string][]>>;
  units: { id: string; name: string; nameAr: string | null }[];
  users: { id: string; name: string }[];
  version: number;
}

const KEY = ['studio', 'settings', 'calendars'];

/**
 * Other working hours (a shift, a branch abroad, Ramadan): given to departments (their
 * sub-departments follow) or to people (who win over their department). Deadlines count on the
 * hours of the person who must act; the main week's public holidays apply to all.
 */
export function OtherHours({ zones, defaultZone }: { zones: string[]; defaultZone: string }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: KEY, queryFn: () => api.get<OtherCalendar[]>('/studio/settings/calendars') });
  const [open, setOpen] = useState<{ cal?: OtherCalendar } | null>(null);

  const summary = (c: OtherCalendar) => {
    const days = DAYS.filter((d) => c.workingHours[d]?.length);
    const first = days.length ? c.workingHours[days[0]!]![0]! : null;
    return [days.map((d) => t(`studio.settings.days.${d}`)).join(i18n.language === 'ar' ? '، ' : ', '), first ? `${first[0]}–${first[1]}` : '', c.timezone]
      .filter(Boolean)
      .join(' · ');
  };

  const remove = async (c: OtherCalendar) => {
    try {
      await api.delete(`/studio/settings/calendars/${c.id}`);
      await qc.invalidateQueries({ queryKey: KEY });
      notify(t('studio.settings.hours.removed', { name: c.name }));
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    }
  };

  return (
    <QueryState isLoading={list.isLoading} error={list.error} retry={() => void list.refetch()}>
      {list.data && list.data.length > 0 && (
        <ul className={classes.list}>
          {list.data.map((c) => (
            <li key={c.id} className={classes.item} aria-label={c.name}>
              <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
                <Stack gap={4} miw={0}>
                  <Text fw={600} size="sm">
                    <bdi>{c.name}</bdi>
                  </Text>
                  <Text size="sm" c="var(--app-text-muted)" dir="auto">
                    {summary(c)}
                  </Text>
                </Stack>
                <Group gap={4} wrap="nowrap">
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    onClick={() => setOpen({ cal: c })}
                    aria-label={t('studio.settings.hours.editIt', { name: c.name })}
                  >
                    <IconPencil size={17} />
                  </ActionIcon>
                  <ConfirmAction
                    label={t('studio.settings.hours.remove')}
                    title={t('studio.settings.hours.removeTitle', { name: c.name })}
                    message={t('studio.settings.hours.removeMessage')}
                    confirmLabel={t('studio.settings.hours.remove')}
                    cancelLabel={t('app.cancel')}
                    onConfirm={() => remove(c)}
                    buttonProps={{ variant: 'subtle', size: 'compact-sm' }}
                  />
                </Group>
              </Group>
              <div className={classes.targets}>
                {c.units.map((u) => (
                  <Badge key={u.id} variant="light" radius="sm">
                    <bdi>{unitName(u, i18n.language)}</bdi>
                  </Badge>
                ))}
                {c.users.map((u) => (
                  <Badge key={u.id} variant="outline" color="gray" radius="sm">
                    <bdi>{u.name}</bdi>
                  </Badge>
                ))}
                {!c.units.length && !c.users.length && (
                  <Text size="xs" c="var(--app-text-muted)">
                    {t('studio.settings.hours.nobody')}
                  </Text>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Group justify="flex-end">
        <Button variant="default" leftSection={<IconPlus size={16} />} onClick={() => setOpen({})}>
          {t('studio.settings.hours.add')}
        </Button>
      </Group>
      <HoursModal
        key={open ? (open.cal?.id ?? 'new') : 'closed'}
        opened={!!open}
        cal={open?.cal}
        zones={zones}
        defaultZone={defaultZone}
        onClose={() => setOpen(null)}
        onSaved={(next) => {
          qc.setQueryData(KEY, next);
          setOpen(null);
        }}
      />
    </QueryState>
  );
}

function HoursModal({
  opened,
  cal,
  zones,
  defaultZone,
  onClose,
  onSaved,
}: {
  opened: boolean;
  cal?: OtherCalendar;
  zones: string[];
  defaultZone: string;
  onClose: () => void;
  onSaved: (next: OtherCalendar[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const units = useUnits();
  const wh = cal?.workingHours ?? {};
  const first = Object.values(wh).find((r) => r && r.length)?.[0] ?? ['09:00', '15:00'];
  const [name, setName] = useState(cal?.name ?? '');
  const [days, setDays] = useState<Day[]>(cal ? DAYS.filter((d) => wh[d]?.length) : ['sun', 'mon', 'tue', 'wed', 'thu']);
  const [from, setFrom] = useState(first[0]);
  const [to, setTo] = useState(first[1]);
  const [tz, setTz] = useState(cal?.timezone ?? defaultZone);
  const [unitIds, setUnitIds] = useState<string[]>(cal?.units.map((u) => u.id) ?? []);
  const [people, setPeople] = useState<{ id: string; name: string }[]>(cal?.users ?? []);
  const [busy, setBusy] = useState(false);
  const badRange = !(from < to);
  const valid = !!name.trim() && days.length > 0 && !badRange;
  const unitOptions = treeOrder(units.data ?? []).map((u) => ({ value: u.id, label: `${'  '.repeat(u.depth)}${unitName(u, i18n.language)}` }));

  const save = async () => {
    setBusy(true);
    const body = {
      name: name.trim(),
      timezone: tz,
      workingHours: Object.fromEntries(days.map((d) => [d, [[from, to]]])),
      unitIds,
      userIds: people.map((p) => p.id),
    };
    try {
      const next = cal
        ? await api.put<OtherCalendar[]>(`/studio/settings/calendars/${cal.id}`, body)
        : await api.post<OtherCalendar[]>('/studio/settings/calendars', body);
      notify(t('studio.settings.saved'), 'green');
      onSaved(next);
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={cal ? t('studio.settings.hours.editIt', { name: cal.name }) : t('studio.settings.hours.add')}
      centered
      size="lg"
      closeButtonProps={{ 'aria-label': t('app.close') }}
    >
      <Stack gap="md">
        <TextInput
          label={t('studio.settings.hours.name')}
          placeholder={t('studio.settings.hours.namePlaceholder')}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          required
          data-autofocus
        />
        <Checkbox.Group label={t('studio.settings.workingDays')} value={days} onChange={(v) => setDays(DAYS.filter((d) => v.includes(d)))}>
          <Group gap="sm" mt={6}>
            {DAYS.map((d) => (
              <Checkbox key={d} value={d} label={t(`studio.settings.days.${d}`)} />
            ))}
          </Group>
        </Checkbox.Group>
        <SimpleGrid cols={{ base: 2 }} spacing="sm">
          <TextInput type="time" label={t('studio.settings.from')} value={from} onChange={(e) => setFrom(e.currentTarget.value)} />
          <TextInput
            type="time"
            label={t('studio.settings.to')}
            value={to}
            onChange={(e) => setTo(e.currentTarget.value)}
            error={badRange ? t('studio.settings.badRange') : undefined}
          />
        </SimpleGrid>
        <Select label={t('studio.settings.timezone')} data={zones} value={tz} onChange={(v) => v && setTz(v)} searchable allowDeselect={false} dir="ltr" />
        <MultiSelect
          label={t('studio.settings.hours.units')}
          description={t('studio.settings.hours.unitsHelp')}
          data={unitOptions}
          value={unitIds}
          onChange={setUnitIds}
          searchable
          clearable
          clearButtonProps={{ 'aria-label': t('studio.settings.hours.clearUnits') }}
          nothingFoundMessage={t('studio.departments.noMatch')}
          comboboxProps={{ withinPortal: true }}
        />
        <Stack gap={6}>
          <UserPicker
            label={t('studio.settings.hours.people')}
            description={t('studio.settings.hours.peopleHelp')}
            value={null}
            exclude={people.map((p) => p.id)}
            onChange={(id) => {
              if (id && !people.some((p) => p.id === id)) setPeople((ps) => [...ps, { id, name: '' }]);
            }}
          />
          {people.length > 0 && <PeopleChips people={people} onRemove={(id) => setPeople((ps) => ps.filter((p) => p.id !== id))} />}
        </Stack>
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={!valid}>
            {t('studio.common.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** The people given these hours, each with a button to take them off. Names come from the directory. */
function PeopleChips({ people, onRemove }: { people: { id: string; name: string }[]; onRemove: (id: string) => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const ids = people.map((p) => p.id).sort();
  const names = useQuery({
    queryKey: ['users', ids],
    queryFn: () => api.get<{ id: string; displayName: string }[]>('/directory/users/by-ids', { ids: ids.join(',') }),
    staleTime: 10 * 60_000,
  });
  const nameOf = (p: { id: string; name: string }) => p.name || names.data?.find((u) => u.id === p.id)?.displayName || '…';
  return (
    <div className={classes.targets} role="list" aria-label={t('studio.settings.hours.people')}>
      {people.map((p) => (
        <span key={p.id} className={classes.person} role="listitem">
          <bdi>{nameOf(p)}</bdi>
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            onClick={() => onRemove(p.id)}
            aria-label={t('studio.settings.hours.takeOff', { name: nameOf(p) })}
          >
            <IconX size={14} />
          </ActionIcon>
        </span>
      ))}
    </div>
  );
}
