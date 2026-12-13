import { Loader, MultiSelect } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DirectoryUser } from '../../api/types';
import { useApi } from '../../app/session';
import { useUserNames } from '../../components/useUserNames';
import type { CtsUnit, Target } from './types';

const keyOf = (x: Target) => ('unitId' in x ? `u:${x.unitId}` : `p:${x.userId}`);
const targetOf = (k: string): Target => (k.startsWith('u:') ? { unitId: k.slice(2) } : { userId: k.slice(2) });

export function useCtsUnits() {
  const api = useApi();
  return useQuery({ queryKey: ['cts', 'units'], queryFn: () => api.get<CtsUnit[]>('/cts/units'), staleTime: 5 * 60_000 });
}

/**
 * Departments and people in one box: departments are listed straight away, people appear as
 * you type (name or email, at least 2 characters). Used for To and CC.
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
}: {
  value: Target[];
  onChange: (v: Target[]) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  required?: boolean;
  disabled?: boolean;
  exclude?: Target[];
  placeholder?: string;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const units = useCtsUnits();
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim(), 250);
  const people = useQuery({
    queryKey: ['directory', q],
    queryFn: () => api.get<DirectoryUser[]>('/directory/users', { q, limit: 10 }),
    enabled: q.length >= 2,
    staleTime: 60_000,
  });
  const chosen = value.map(keyOf);
  const nameOf = useUserNames(value.filter((x): x is { userId: string } => 'userId' in x).map((x) => x.userId));
  const skip = new Set(exclude.map(keyOf));
  const unitLabel = (u: CtsUnit) => (i18n.language === 'ar' && u.nameAr) || u.name;
  const unitItems = (units.data ?? []).map((u) => ({ value: `u:${u.id}`, label: unitLabel(u) })).filter((x) => !skip.has(x.value));
  const personItems = (people.data ?? []).map((p) => ({ value: `p:${p.id}`, label: p.displayName })).filter((x) => !skip.has(x.value));
  // People already chosen keep their names even when they are not in the current search.
  for (const k of chosen) {
    if (k.startsWith('p:') && !personItems.some((x) => x.value === k)) personItems.unshift({ value: k, label: nameOf(k.slice(2)) });
  }
  const needle = search.trim().toLowerCase();
  const data = [
    { group: t('cts.pick.departments'), items: unitItems.filter((x) => !needle || x.label.toLowerCase().includes(needle) || chosen.includes(x.value)) },
    { group: t('cts.pick.people'), items: personItems },
  ].filter((g) => g.items.length > 0);
  return (
    <MultiSelect
      label={label}
      description={description}
      required={required}
      disabled={disabled}
      data={data}
      value={chosen}
      onChange={(keys) => onChange(keys.map(targetOf))}
      searchable
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options }) => options}
      placeholder={value.length ? undefined : placeholder}
      nothingFoundMessage={q.length >= 2 && !people.isFetching ? t('cts.pick.nothing') : undefined}
      rightSection={people.isFetching ? <Loader size={14} /> : undefined}
      hidePickedOptions
      maxDropdownHeight={280}
    />
  );
}
