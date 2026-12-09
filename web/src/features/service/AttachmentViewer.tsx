import { ActionIcon, Card, Group, Loader, Text, Tooltip } from '@mantine/core';
import { IconDownload, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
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

/** Lets a file list open a file in the request's viewer; absent, a click downloads it. */
export const AttachmentViewContext = createContext<((f: AttachmentView) => void) | null>(null);
export const useViewAttachment = () => useContext(AttachmentViewContext);

/** A signed link for one file (it expires, so it is fetched on each use). */
export function useDownload() {
  const { api } = useSession();
  return async (id: string) => {
    const { url } = await api.get<{ url: string }>(`/attachments/${id}/link`);
    window.location.assign(url);
  };
}

/** The file opened from the request's answers, shown in place of the approval area. */
export function AttachmentViewer({ file, onClose }: { file: AttachmentView; onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const download = useDownload();
  const kind = VIEWABLE[file.contentType];
  const blob = useQuery({
    queryKey: ['attachments', 'view', file.id],
    queryFn: async ({ signal }) => {
      const { url } = await api.get<{ url: string }>(`/attachments/${file.id}/link`);
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(t('files.viewFailed'));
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
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [file.id]);

  return (
    <Card ref={ref} tabIndex={-1} className={classes.viewer} padding={0} role="region" aria-label={t('files.viewing', { name: file.fileName })}>
      <Group justify="space-between" gap="sm" wrap="nowrap" className={classes.bar}>
        <Text fw={600} size="sm" truncate miw={0}>
          <bdi>{file.fileName}</bdi>
        </Text>
        <Group gap={4} wrap="nowrap">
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
            <Loader size="sm" m="auto" aria-label={t('files.loading')} />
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
