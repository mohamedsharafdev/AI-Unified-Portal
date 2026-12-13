import { MultiSelect, Select, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../app/session';
import classes from './RecipientPicker.module.css';
import type { CtsUnit, Target } from './types';

const keyOf = (x: Target) => ('unitId' in x ? `u:${x.unitId}` : `p:${x.userId}`);

export function useCtsUnits() {
  const api = useApi();
  return useQuery({ queryKey: ['cts', 'units'], queryFn: () => api.get<CtsUnit[]>('/cts/units'), staleTime: 5 * 60_000 });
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
 * To and CC: units of the organisation structure only (sectors, departments, sections), shown as
 * the tree with their short codes. The choices stay on one line; more than fit scroll sideways.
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
}) {
  const { t, i18n } = useTranslation();
  const units = useCtsUnits();
  const [search, setSearch] = useState('');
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
  const renderOption = ({ option }: { option: { value: string; label: string } }) => {
    const x = meta.get(option.value);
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
  return (
    <MultiSelect
      label={label}
      description={description}
      required={required}
      disabled={disabled}
      data={data}
      value={chosen.filter((k) => k.startsWith('u:'))}
      onChange={(keys) => onChange([...value.filter((x) => 'userId' in x), ...keys.map((k) => ({ unitId: k.slice(2) }))])}
      searchable
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options }) => options}
      placeholder={value.length ? undefined : placeholder}
      nothingFoundMessage={t('cts.pick.nothing')}
      hidePickedOptions
      maxDropdownHeight={300}
      classNames={{ pillsList: classes.oneLine, input: classes.input }}
      // Inside a popover the list stays in it, so picking does not close the popover.
      comboboxProps={inPopover ? { withinPortal: false } : undefined}
      renderOption={renderOption}
    />
  );
}
