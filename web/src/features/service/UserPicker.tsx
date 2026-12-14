import { Group, Loader, Select, Text } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DirectoryUser } from '../../api/types';
import { useApi } from '../../app/session';
import { useUserNames } from '../../components/useUserNames';

/** People picker over the tenant directory (name or email, at least 2 characters). */
export function UserPicker({
  value,
  onChange,
  label,
  description,
  required,
  error,
  disabled,
  id,
  name,
  exclude = [],
  nameOnly = false,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  label: React.ReactNode;
  description?: string;
  required?: boolean;
  error?: string;
  disabled?: boolean;
  id?: string;
  name?: string;
  exclude?: string[];
  /** The field shows the name alone (the memo's designated person); the list adds the email to tell people apart. */
  nameOnly?: boolean;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim(), 250);
  const nameOf = useUserNames(value ? [value] : []);
  const results = useQuery({
    queryKey: ['directory', q],
    queryFn: () => api.get<DirectoryUser[]>('/directory/users', { q, limit: 20 }),
    enabled: q.length >= 2,
    staleTime: 60_000,
  });
  // The field always shows the name alone (it must not change when the search results do); the list adds the email to tell people apart.
  const emails = new Map((results.data ?? []).map((u) => [u.id, u.email]));
  const data = (results.data ?? [])
    .filter((u) => !exclude.includes(u.id))
    .map((u) => ({ value: u.id, label: nameOnly ? u.displayName : `${u.displayName} · ${u.email}` }));
  if (value && !data.some((d) => d.value === value)) data.unshift({ value, label: nameOf(value) });

  return (
    <Select
      id={id}
      name={name}
      label={label}
      description={description}
      required={required}
      error={error}
      disabled={disabled}
      searchable
      clearable
      data={data}
      value={value}
      onChange={onChange}
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options }) => options}
      renderOption={
        nameOnly
          ? ({ option }) => (
              <Group gap={8} wrap="nowrap" justify="space-between" w="100%">
                <Text size="sm" truncate="end">
                  <bdi>{option.label}</bdi>
                </Text>
                {emails.get(option.value) && (
                  <Text size="xs" c="var(--app-text-muted)" truncate="end" data-ltr-number>
                    {emails.get(option.value)}
                  </Text>
                )}
              </Group>
            )
          : undefined
      }
      placeholder={t('form.userPlaceholder')}
      nothingFoundMessage={q.length >= 2 && !results.isFetching ? '—' : undefined}
      rightSection={results.isFetching ? <Loader size={14} /> : undefined}
    />
  );
}
