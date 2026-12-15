import { ActionIcon, Badge, Button, Group, Loader, Popover, Text, TextInput, UnstyledButton } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconBriefcase, IconExternalLink, IconFileText, IconLink, IconPaperclip, IconSearch, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatNumber } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from './MemoAttachments.module.css';

/** A memo or case linked to this memo (both ways), as the API gives it. */
export interface MemoLink {
  taskId: string;
  kind: 'memo' | 'case';
  direction: 'to' | 'from';
  number: string | null;
  referenceNo: string | null;
  title: string;
  state: string;
  linkedBy: string;
  linkedAt: string;
}

const isMemo = (sysClassName: string) => sysClassName === 'cts_correspondence' || sysClassName === 'cts_delivery';

const size = (n: number, lng: string) =>
  n < 1024 * 1024 ? `${formatNumber(Math.max(1, Math.round(n / 1024)), lng)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * Attachments (several files at once) and links to other memos or cases already in the portal,
 * in one compact block under the details.
 */
export function MemoAttachments({
  memoId,
  editable,
  canLink,
  files,
  scanning,
  onAdd,
  viewing,
  onOpen,
  showingLink,
  onShowLink,
}: {
  memoId: string;
  editable: boolean;
  /** Only the memo's author links other memos or cases. */
  canLink: boolean;
  files: File[];
  /** Files still being scanned (they appear once clean). */
  scanning: number;
  /** Files picked to attach: they are saved with the memo. */
  onAdd: (f: File[]) => void | Promise<void>;
  /** The attachment shown in the preview now (-1: the memo). */
  viewing: number;
  onOpen: (i: number) => void;
  /** The linked memo shown in the preview now, if any. */
  showingLink: string | null;
  onShowLink: (l: MemoLink) => void;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const { api } = useSession();
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const linksKey = ['cts', 'links', memoId];
  const linksQ = useQuery({ queryKey: linksKey, queryFn: () => api.get<MemoLink[]>(`/cts/letters/${memoId}/links`) });
  const links = linksQ.data ?? [];
  const [linking, setLinking] = useState<string | null>(null);
  const change = async (key: string, fn: () => Promise<MemoLink[]>) => {
    setLinking(key);
    try {
      qc.setQueryData(linksKey, await fn());
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setLinking(null);
    }
  };
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debounced] = useDebouncedValue(q.trim(), 250);
  const found = useQuery({
    queryKey: ['cts', 'link-search', debounced, memoId],
    // Any part of the number, the reference or the title finds it.
    queryFn: () =>
      api.get<{ id: string; number: string; sysClassName: string; shortDescription: string }[]>('/cts/link-search', { q: debounced, memo: memoId }),
    enabled: open && debounced.length >= 2,
  });
  const hits = (found.data ?? []).filter((x) => x.id !== memoId && !links.some((l) => l.taskId === x.id));

  return (
    <div className={classes.block}>
      <Group justify="space-between" gap="xs">
        <Text size="sm" fw={500}>
          {t('cts.attach.title')}
        </Text>
        <Group gap={6}>
          {editable && (
            <Button size="xs" variant="default" leftSection={<IconPaperclip size={14} />} onClick={() => input.current?.click()}>
              {t('cts.attach.files')}
            </Button>
          )}
          {canLink && (
            <Popover opened={open} onChange={setOpen} position="bottom-end" width={360} shadow="md" withinPortal trapFocus>
              <Popover.Target>
                <Button size="xs" variant="default" leftSection={<IconLink size={14} />} onClick={() => setOpen((o) => !o)} loading={linking === 'add'}>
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
                        setOpen(false);
                        setQ('');
                        void change('add', () => api.post<MemoLink[]>(`/cts/letters/${memoId}/links`, { taskId: h.id }));
                      }}
                    >
                      {isMemo(h.sysClassName) ? <IconFileText size={16} aria-hidden /> : <IconBriefcase size={16} aria-hidden />}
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
          )}
        </Group>
      </Group>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const picked = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = '';
          void onAdd(picked);
        }}
      />
      {files.length + links.length + scanning === 0 ? (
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
            </li>
          ))}
          {scanning > 0 && (
            <li className={classes.item}>
              <Text size="xs" c="var(--app-text-muted)">
                {t('cts.attach.scanning', { count: scanning })}
              </Text>
            </li>
          )}
          {links.map((l) => {
            const label = (
              <>
                {l.kind === 'memo' ? <IconFileText size={15} aria-hidden /> : <IconBriefcase size={15} aria-hidden />}
                <span className={classes.num}>{l.referenceNo ?? l.number ?? t('cts.attach.draft')}</span>
                <Text size="sm" truncate="end" className={classes.name}>
                  <bdi>{l.title}</bdi>
                </Text>
              </>
            );
            return (
              <li key={l.taskId} className={classes.item} data-link data-active={showingLink === l.taskId || undefined}>
                {l.kind === 'memo' ? (
                  <UnstyledButton
                    className={classes.linkBtn}
                    onClick={() => onShowLink(l)}
                    aria-current={showingLink === l.taskId || undefined}
                    title={t('cts.attach.showLinked')}
                  >
                    {label}
                  </UnstyledButton>
                ) : (
                  <UnstyledButton component={Link} to={`/requests/${l.taskId}`} className={classes.linkBtn} title={t('cts.attach.openCase')}>
                    {label}
                    <IconExternalLink size={13} aria-hidden />
                  </UnstyledButton>
                )}
                {l.direction === 'from' && (
                  <Badge size="xs" variant="light" color="gray" title={t('cts.attach.linkedFromHint')}>
                    {t('cts.attach.linkedFrom')}
                  </Badge>
                )}
                {l.direction === 'to' && (
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="sm"
                    aria-label={t('cts.attach.unlink', { name: l.referenceNo ?? l.number ?? l.title })}
                    loading={linking === l.taskId}
                    onClick={() =>
                      void change(l.taskId, async () => {
                        await api.delete(`/cts/letters/${memoId}/links/${l.taskId}`);
                        return api.get<MemoLink[]>(`/cts/letters/${memoId}/links`);
                      })
                    }
                  >
                    <IconTrash size={14} />
                  </ActionIcon>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
