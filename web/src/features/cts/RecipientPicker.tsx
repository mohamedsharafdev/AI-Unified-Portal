import { Loader, MultiSelect, Select, Text } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DirectoryUser } from '../../api/types';
import { useApi } from '../../app/session';
import { useUserNames } from '../../components/useUserNames';
import classes from './RecipientPicker.module.css';
import type { CtsParty, CtsUnit, Target } from './types';

const keyOf = (x: Target) => ('unitId' in x ? `u:${x.unitId}` : 'partyId' in x ? `x:${x.partyId}` : `p:${x.userId}`);
const fromKey = (k: string): Target => (k.startsWith('p:') ? { userId: k.slice(2) } : k.startsWith('x:') ? { partyId: k.slice(2) } : { unitId: k.slice(2) });

export function useCtsUnits() {
  const api = useApi();
  return useQuery({ queryKey: ['cts', 'units'], queryFn: () => api.get<CtsUnit[]>('/cts/units'), staleTime: 5 * 60_000 });
}

export function useCtsParties(enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: ['cts', 'parties'], queryFn: () => api.get<CtsParty[]>('/cts/parties'), staleTime: 5 * 60_000, enabled });
}

/** The organisation tree, flattened in order (parent, then its units), with each unit's depth. */
function treeOrder(units: CtsUnit[]): { u: CtsUnit; depth: number }[] {
  const ids = new Set(units.map((u) => u.id));
  const kids = new Map<string | null, CtsUnit[]>();
  for (const u of units) {
    const p = u.parentId && ids.has(u.parentId) ? u.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), u]);
  }
  const out: { u: CtsUnit; depth: number }[] = [];
  const walk = (p: string | null, depth: number) => {
    for (const u of kids.get(p) ?? []) {
      out.push({ u, depth });
      walk(u.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/**
 * To and CC: units of the organisation structure (sectors, departments, sections), shown as the tree
 * with their short codes. With `people`, employees can be chosen too (found by typing two letters of
 * their name or email); that is for copies. The choices stay on one line; more than fit scroll sideways.
 * A person who must act is chosen in "Designated person".
 */
export function RecipientPicker({
  value,
  onChange,
  label,
  description,
  required,
  disabled,
  exclude = [],
  placeholder,
  single,
  onPick,
  inPopover,
  people,
  parties: withParties,
  partiesOnly,
}: {
  value: Target[];
  onChange: (v: Target[]) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  required?: boolean;
  disabled?: boolean;
  exclude?: Target[];
  placeholder?: string;
  /** One unit only (the recipient); onChange then also gets the unit, for its manager. */
  single?: boolean;
  onPick?: (unit: CtsUnit | null) => void;
  inPopover?: boolean;
  /** Employees can be chosen as well as units (copies). */
  people?: boolean;
  /** External parties can be chosen too (outgoing memos). */
  parties?: boolean;
  /** Only external parties (the To of an outgoing memo). */
  partiesOnly?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const units = useCtsUnits();
  const api = useApi();
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim(), 250);
  const found = useQuery({
    queryKey: ['directory', q],
    queryFn: () => api.get<DirectoryUser[]>('/directory/users', { q, limit: 20 }),
    enabled: !!people && q.length >= 2,
    staleTime: 60_000,
  });
  const partyList = useCtsParties(!!withParties || !!partiesOnly);
  const chosenPeople = value.flatMap((x) => ('userId' in x ? [x.userId] : []));
  const nameOfPerson = useUserNames(people ? chosenPeople : []);
  const chosen = value.map(keyOf);
  const skip = new Set(exclude.map(keyOf));
  const name = (u: CtsUnit) => (i18n.language === 'ar' && u.nameAr) || u.name;
  const tree = useMemo(() => treeOrder(units.data ?? []), [units.data]);
  const meta = new Map(tree.map(({ u, depth }) => [`u:${u.id}`, { u, depth }]));
  const needle = search.trim().toLowerCase();
  const data = tree
    .filter(({ u }) => !skip.has(`u:${u.id}`))
    .filter(
      ({ u }) => single || !needle || [u.name, u.nameAr ?? '', u.shortCode ?? ''].some((s) => s.toLowerCase().includes(needle)) || chosen.includes(`u:${u.id}`),
    )
    .map(({ u }) => ({ value: `u:${u.id}`, label: name(u) }));
  const personData = people
    ? [
        ...chosenPeople.map((id) => ({ value: `p:${id}`, label: nameOfPerson(id) })),
        ...(found.data ?? [])
          .filter((u) => !chosenPeople.includes(u.id) && !skip.has(`p:${u.id}`))
          .map((u) => ({ value: `p:${u.id}`, label: `${u.displayName} · ${u.email}` })),
      ]
    : [];
  const partyName = (p: CtsParty) => (i18n.language === 'ar' && p.nameAr) || p.name;
  const partyData =
    withParties || partiesOnly
      ? (partyList.data ?? [])
          .filter((p) => !skip.has(`x:${p.id}`))
          .filter((p) => !needle || [p.name, p.nameAr ?? '', p.shortCode ?? ''].some((s) => s.toLowerCase().includes(needle)) || chosen.includes(`x:${p.id}`))
          .map((p) => ({ value: `x:${p.id}`, label: partyName(p) }))
      : [];
  const renderOption = ({ option }: { option: { value: string; label: string } }) => {
    const x = meta.get(option.value);
    if (option.value.startsWith('p:') || option.value.startsWith('x:')) {
      return (
        <Text size="sm" truncate="end">
          <bdi>{option.label}</bdi>
        </Text>
      );
    }
    return (
      <div className={classes.option} style={{ paddingInlineStart: `${(x?.depth ?? 0) * 16}px` }}>
        <Text size="sm" fw={x?.depth ? 400 : 600} truncate="end">
          {option.label}
        </Text>
      </div>
    );
  };
  if (single) {
    const current = chosen.find((k) => k.startsWith('u:')) ?? null;
    return (
      <Select
        label={label}
        description={description}
        required={required}
        disabled={disabled}
        data={data}
        value={current}
        onChange={(k) => {
          onChange(k ? [{ unitId: k.slice(2) }] : []);
          onPick?.(k ? (meta.get(k)?.u ?? null) : null);
        }}
        searchable
        placeholder={placeholder}
        nothingFoundMessage={t('cts.pick.nothing')}
        maxDropdownHeight={300}
        renderOption={renderOption}
      />
    );
  }
  const groups = partiesOnly
    ? partyData
    : [
        { group: t('cts.pick.departments'), items: data },
        ...(personData.length ? [{ group: t('cts.pick.people'), items: personData }] : []),
        ...(partyData.length ? [{ group: t('cts.pick.parties'), items: partyData }] : []),
      ];
  // Without people, a person already chosen elsewhere (the designated person) is kept as is.
  const shownKinds = (k: string) =>
    partiesOnly ? k.startsWith('x:') : k.startsWith('u:') || (people && k.startsWith('p:')) || (withParties && k.startsWith('x:'));
  return (
    <MultiSelect
      label={label}
      description={description}
      required={required}
      disabled={disabled}
      data={partiesOnly || personData.length || partyData.length ? groups : data}
      value={chosen.filter(shownKinds)}
      onChange={(keys) => onChange([...value.filter((x) => !shownKinds(keyOf(x))), ...keys.map(fromKey)])}
      searchable
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options }) => options}
      placeholder={value.length ? undefined : placeholder}
      nothingFoundMessage={t('cts.pick.nothing')}
      hidePickedOptions
      rightSection={found.isFetching ? <Loader size={14} /> : undefined}
      maxDropdownHeight={300}
      classNames={{ pillsList: classes.oneLine, input: classes.input }}
      // Inside a popover the list stays in it, so picking does not close the popover.
      comboboxProps={inPopover ? { withinPortal: false } : undefined}
      renderOption={renderOption}
    />
  );
}
