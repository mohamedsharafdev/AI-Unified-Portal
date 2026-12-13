import { ActionIcon, Button, Group, Loader, Popover, Text, TextInput, UnstyledButton } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconFileDescription, IconLink, IconPaperclip, IconSearch, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SearchResult, TaskView } from '../../api/types';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import classes from './MemoAttachments.module.css';

const size = (n: number, lng: string) =>
  n < 1024 * 1024 ? `${formatNumber(Math.max(1, Math.round(n / 1024)), lng)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * Attachments (several files at once) and links to other memos or cases already in the portal,
 * in one compact block under the details.
 */
export function MemoAttachments({
  editable,
  files,
  onFiles,
  viewing,
  onOpen,
}: {
  editable: boolean;
  files: File[];
  onFiles: (f: File[]) => void;
  /** The attachment shown in the preview now (-1: the memo). */
  viewing: number;
  onOpen: (i: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const { api } = useSession();
  const input = useRef<HTMLInputElement>(null);
  const [links, setLinks] = useState<TaskView[]>([]);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debounced] = useDebouncedValue(q.trim(), 250);
  const found = useQuery({
    queryKey: ['search', 'link', debounced],
    queryFn: () => api.get<SearchResult>('/search', { q: debounced, limit: 6 }),
    enabled: open && debounced.length >= 2,
  });
  const hits = (found.data?.tasks.items ?? []).filter((x) => !links.some((l) => l.id === x.id));

  return (
    <div className={classes.block}>
      <Group justify="space-between" gap="xs">
        <Text size="sm" fw={500}>
          {t('cts.attach.title')}
        </Text>
        {editable && (
          <Group gap={6}>
            <Button size="xs" variant="default" leftSection={<IconPaperclip size={14} />} onClick={() => input.current?.click()}>
              {t('cts.attach.files')}
            </Button>
            <Popover opened={open} onChange={setOpen} position="bottom-end" width={360} shadow="md" withinPortal trapFocus>
              <Popover.Target>
                <Button size="xs" variant="default" leftSection={<IconLink size={14} />} onClick={() => setOpen((o) => !o)}>
                  {t('cts.attach.link')}
                </Button>
              </Popover.Target>
              <Popover.Dropdown p="xs">
                <TextInput
                  size="sm"
                  data-autofocus
                  leftSection={<IconSearch size={15} />}
                  rightSection={found.isFetching ? <Loader size={14} /> : undefined}
                  placeholder={t('cts.attach.searchHint')}
                  value={q}
                  onChange={(e) => setQ(e.currentTarget.value)}
                  aria-label={t('cts.attach.link')}
                />
                <div className={classes.hits} role="listbox">
                  {hits.map((h) => (
                    <UnstyledButton
                      key={h.id}
                      className={classes.hit}
                      role="option"
                      onClick={() => {
                        setLinks((l) => [...l, h]);
                        setOpen(false);
                        setQ('');
                      }}
                    >
                      <IconFileDescription size={16} aria-hidden />
                      <span className={classes.num}>{h.number}</span>
                      <Text size="sm" truncate="end">
                        <bdi>{h.shortDescription}</bdi>
                      </Text>
                    </UnstyledButton>
                  ))}
                  {debounced.length >= 2 && !found.isFetching && hits.length === 0 && (
                    <Text size="sm" c="dimmed" p="xs">
                      {t('cts.attach.nothing')}
                    </Text>
                  )}
                </div>
              </Popover.Dropdown>
            </Popover>
          </Group>
        )}
      </Group>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const picked = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = '';
          onFiles([...files, ...picked]);
        }}
      />
      {files.length + links.length === 0 ? (
        <Text size="xs" c="var(--app-text-muted)">
          {t('cts.attach.none')}
        </Text>
      ) : (
        <ul className={classes.list}>
          {files.map((f, i) => (
            <li key={`f${i}`} className={classes.item} data-active={viewing === i || undefined}>
              <IconPaperclip size={15} aria-hidden />
              <UnstyledButton className={classes.name} onClick={() => onOpen(i)} aria-current={viewing === i || undefined}>
                <Text size="sm" truncate="end">
                  <bdi>{f.name}</bdi>
                </Text>
              </UnstyledButton>
              <span className={classes.meta}>{size(f.size, lng)}</span>
              {editable && (
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-label={t('cts.attach.remove')}
                  onClick={() => onFiles(files.filter((_, j) => j !== i))}
                >
                  <IconTrash size={14} />
                </ActionIcon>
              )}
            </li>
          ))}
          {links.map((l) => (
            <li key={l.id} className={classes.item} data-link>
              <IconLink size={15} aria-hidden />
              <span className={classes.num}>{l.number}</span>
              <Text size="sm" truncate="end" className={classes.name}>
                <bdi>{l.shortDescription}</bdi>
              </Text>
              {editable && (
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-label={t('cts.attach.remove')}
                  onClick={() => setLinks((x) => x.filter((y) => y.id !== l.id))}
                >
                  <IconTrash size={14} />
                </ActionIcon>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
