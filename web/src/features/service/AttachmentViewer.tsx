import { ActionIcon, Card, Group, Loader, Text, Tooltip } from '@mantine/core';
import { IconChevronLeft, IconChevronRight, IconDownload, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { createContext, type KeyboardEvent, useContext, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { AttachmentView } from '../../api/types';
import { useSession } from '../../app/session';
import { QueryState } from '../../components/QueryState';
import classes from './AttachmentViewer.module.css';

/**
 * Files shown inside the portal. Only types that cannot run code: pictures, PDF and plain text.
 * The file is shown with the type from this list, never the one the uploader declared.
 */
const VIEWABLE: Record<string, 'image' | 'pdf' | 'text'> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'application/pdf': 'pdf',
  'text/plain': 'text',
};

export function canView(f: AttachmentView): boolean {
  return f.status === 'clean' && f.contentType in VIEWABLE;
}

/** Lets a file list open a file (and step through the list's other viewable files) in the request's viewer; absent, a click downloads it. */
export const AttachmentViewContext = createContext<((f: AttachmentView, files: AttachmentView[]) => void) | null>(null);
export const useViewAttachment = () => useContext(AttachmentViewContext);

/** The file's link answered but the file could not be read: say so, not "cannot reach the server". */
export class ViewFailed extends Error {
  override name = 'ViewFailed';
}

/** A signed link for one file (it expires, so it is fetched on each use). */
export function useDownload() {
  const { api } = useSession();
  return async (id: string) => {
    const { url } = await api.get<{ url: string }>(`/attachments/${id}/link`);
    window.location.assign(url);
  };
}

/** The file opened from the request's answers, with arrows (and arrow keys) to the request's other viewable files. */
export function AttachmentViewer({
  file,
  files = [file],
  onMove,
  onClose,
  fill,
}: {
  file: AttachmentView;
  files?: AttachmentView[];
  onMove?: (f: AttachmentView) => void;
  onClose: () => void;
  /** Fill the height it is given (the side panel's place) instead of a fixed reading height. */
  fill?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const rtl = i18n.dir() === 'rtl';
  const at = files.findIndex((f) => f.id === file.id);
  const prev = at > 0 ? files[at - 1] : null;
  const next = at >= 0 && at < files.length - 1 ? files[at + 1] : null;
  // Arrow keys follow the reading direction: in Arabic the next file is to the left.
  const onKeyDown = (e: KeyboardEvent) => {
    if (!onMove || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const forward = (e.key === 'ArrowRight') !== rtl;
    const to = forward ? next : prev;
    if (to) {
      e.preventDefault();
      onMove(to);
    }
  };
  const Back = rtl ? IconChevronRight : IconChevronLeft;
  const Forward = rtl ? IconChevronLeft : IconChevronRight;
  const { api } = useSession();
  const download = useDownload();
  const kind = VIEWABLE[file.contentType];
  const blob = useQuery({
    queryKey: ['attachments', 'view', file.id],
    queryFn: async ({ signal }) => {
      const { url } = await api.get<{ url: string }>(`/attachments/${file.id}/link`);
      const res = await fetch(url, { signal });
      if (!res.ok) throw new ViewFailed(t('files.viewFailed'));
      return new Blob([await res.arrayBuffer()], { type: file.contentType });
    },
    enabled: !!kind,
    gcTime: 0,
    staleTime: Infinity,
  });
  const src = useMemo(() => (blob.data ? URL.createObjectURL(blob.data) : null), [blob.data]);
  useEffect(() => () => void (src && URL.revokeObjectURL(src)), [src]);
  // Opened from the answers further down (or on a phone, further up): bring the viewer into sight.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    if (!fill) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [file.id, fill]);

  return (
    <Card
      ref={ref}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className={classes.viewer}
      data-fill={fill || undefined}
      padding={0}
      role="region"
      aria-label={t('files.viewing', { name: file.fileName })}
    >
      <Group justify="space-between" gap="sm" wrap="nowrap" className={classes.bar}>
        <Text fw={600} size="sm" truncate miw={0}>
          <bdi>{file.fileName}</bdi>
        </Text>
        <Group gap={4} wrap="nowrap">
          {onMove && files.length > 1 && (
            <>
              <Tooltip label={t('files.previous')}>
                <ActionIcon variant="subtle" color="sand.7" disabled={!prev} onClick={() => prev && onMove(prev)} aria-label={t('files.previous')}>
                  <Back size={18} />
                </ActionIcon>
              </Tooltip>
              <Text size="sm" c="var(--app-text-muted)" className={classes.position} aria-live="polite">
                {t('files.position', { n: at + 1, total: files.length })}
              </Text>
              <Tooltip label={t('files.next')}>
                <ActionIcon variant="subtle" color="sand.7" disabled={!next} onClick={() => next && onMove(next)} aria-label={t('files.next')}>
                  <Forward size={18} />
                </ActionIcon>
              </Tooltip>
            </>
          )}
          <Tooltip label={t('files.download', { name: file.fileName })}>
            <ActionIcon variant="subtle" color="sand.7" onClick={() => void download(file.id)} aria-label={t('files.download', { name: file.fileName })}>
              <IconDownload size={18} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={t('files.closeViewer')}>
            <ActionIcon variant="subtle" color="sand.7" onClick={onClose} aria-label={t('files.closeViewer')}>
              <IconX size={18} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
      <div className={classes.body} data-kind={kind}>
        <QueryState isLoading={false} error={blob.error} retry={() => void blob.refetch()}>
          {!src ? (
            <Loader size="sm" m="auto" role="status" aria-label={t('files.loading')} />
          ) : kind === 'image' ? (
            <img src={src} alt={file.fileName} className={classes.image} />
          ) : (
            // Plain text gets an empty sandbox; the browser's PDF viewer does not run inside one.
            <iframe src={src} title={file.fileName} className={classes.frame} sandbox={kind === 'text' ? '' : undefined} />
          )}
        </QueryState>
      </div>
    </Card>
  );
}
