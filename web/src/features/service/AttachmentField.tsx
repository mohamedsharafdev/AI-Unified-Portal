import { ActionIcon, Anchor, Badge, Button, FileButton, Group, Input, Stack, Text } from '@mantine/core';
import { IconDownload, IconPaperclip, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AttachmentView } from '../../api/types';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from './AttachmentField.module.css';
import { canView, useDownload, useViewAttachment } from './AttachmentViewer';

interface FilesTarget {
  taskId: string | null;
  saveFirst?: () => void;
}

const STATUS_COLOR: Record<string, string> = { clean: 'green', scanning: 'yellow', awaiting_upload: 'sand', infected: 'red', scan_error: 'red' };

/** The request's files, refreshed while any is still being scanned. */
export function useAttachments(taskId: string | null) {
  const { api } = useSession();
  return useQuery({
    queryKey: ['attachments', taskId],
    queryFn: () => api.get<AttachmentView[]>(`/tasks/${taskId}/attachments`),
    enabled: !!taskId,
    refetchInterval: (q) => (q.state.data?.some((a) => a.status === 'scanning' || a.status === 'awaiting_upload') ? 2000 : false),
  });
}

/**
 * Files picked on a request that is not saved yet. Picking saves the draft, the draft page opens
 * with the same form, and its field takes the files from here and uploads them (keyed by field).
 */
const waitingFiles = new Map<string, File[]>();

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function size(bytes: number, lng: string): string {
  if (bytes < 1024) return `${formatNumber(bytes, lng)} B`;
  if (bytes < 1024 * 1024) return `${formatNumber(Math.round(bytes / 1024), lng)} KB`;
  return `${formatNumber(Math.round((bytes / 1024 / 1024) * 10) / 10, lng)} MB`;
}

/**
 * A file field. Files belong to a saved request (they are virus-scanned before
 * anyone can open them), so a new request is saved as a draft first. Upload goes
 * straight to storage through a short-lived signed link.
 */
export function AttachmentField({
  label,
  description,
  required,
  error,
  disabled,
  id,
  value,
  maxFiles,
  files,
  onChange,
  onFile,
  note,
}: {
  label: string;
  description?: string;
  required: boolean;
  error?: string;
  disabled?: boolean;
  id: string;
  value: string[];
  maxFiles: number;
  files: FilesTarget;
  onChange: (ids: string[]) => void;
  /** Called with each file once it is uploaded (e.g. to read an invoice). */
  onFile?: (file: File) => void;
  /** Shown under the files (e.g. what was read from an invoice). */
  note?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const list = useAttachments(files.taskId);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const chosen = value.map((v) => list.data?.find((a) => a.id === v)).filter((a): a is AttachmentView => !!a);

  const room = Math.max(0, maxFiles - value.length);

  async function upload(file: File, taskId: string): Promise<string> {
    const contentType = /^[a-z]+\/[a-z0-9.+-]+$/.test(file.type) ? file.type : 'application/octet-stream';
    const req = await api.post<{ attachment: AttachmentView; uploadUrl: string }>(`/tasks/${taskId}/attachments`, {
      fileName: file.name,
      contentType,
      sizeBytes: file.size,
      sha256: await sha256Hex(file),
    });
    const put = await fetch(req.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': contentType } });
    if (!put.ok) throw new Error(`upload ${put.status}`);
    await api.post(`/attachments/${req.attachment.id}/complete`);
    return req.attachment.id;
  }

  // Several files in one go, one after another (each is checked and scanned on its own).
  const uploadAll = async (picked: File[]) => {
    if (!files.taskId || picked.length === 0) return;
    const batch = picked.slice(0, room);
    setUploadError(picked.length > room ? t('files.tooMany', { count: maxFiles }) : null);
    setBusy(true);
    let ids = value;
    try {
      for (const file of batch) {
        const id = await upload(file, files.taskId);
        ids = [...ids, id];
        onChange(ids);
        onFile?.(file);
      }
    } catch (e) {
      setUploadError(e instanceof Error && e.message.startsWith('upload') ? t('files.uploadFailed') : errorMessage(e, t));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ['attachments', files.taskId] });
    }
  };

  // Files picked before the request was saved: upload them once this field belongs to the saved draft.
  useEffect(() => {
    if (!files.taskId || !waitingFiles.has(id)) return;
    // Next tick, so the upload's progress state is not set while this render commits.
    const timer = setTimeout(() => {
      const queued = waitingFiles.get(id);
      waitingFiles.delete(id);
      if (queued) void uploadAll(queued);
    });
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the saved draft's field first appears
  }, [files.taskId, id]);

  const pickBeforeSave = (picked: File[]) => {
    if (!picked.length || !files.saveFirst) return;
    waitingFiles.set(id, picked);
    files.saveFirst();
  };

  return (
    // The label is not tied to one control: the field is a list of files plus an action, each with its own name.
    <Input.Wrapper label={label} description={description} required={required} error={error ?? uploadError} labelElement="div" role="group" aria-label={label}>
      <Stack gap="xs" mt={6} id={id} tabIndex={-1}>
        {chosen.length > 0 && (
          <FileRows files={chosen} onRemove={disabled ? undefined : (fid) => onChange(value.filter((v) => v !== fid))} lng={i18n.language} />
        )}
        {files.taskId || files.saveFirst ? (
          room > 0 && (
            <Group gap="sm" className={classes.saveFirst}>
              <FileButton multiple onChange={(f) => (files.taskId ? void uploadAll(f) : pickBeforeSave(f))} disabled={disabled || busy}>
                {(props) => (
                  <Button {...props} variant="default" leftSection={<IconPaperclip size={16} />} loading={busy} className={classes.add}>
                    {maxFiles > 1 ? t('files.addMany') : t('files.add')}
                  </Button>
                )}
              </FileButton>
              <Text size="xs" c="var(--app-text-muted)" style={{ flex: '1 1 12rem' }}>
                {files.taskId ? (maxFiles > 1 ? t('files.roomLeft', { count: room }) : '') : t('files.savesDraft')}
              </Text>
            </Group>
          )
        ) : (
          <Text size="sm" c="var(--app-text-muted)">
            {t('files.saveFirst')}
          </Text>
        )}
        {note}
      </Stack>
    </Input.Wrapper>
  );
}

function FileRows({ files, onRemove, lng }: { files: AttachmentView[]; onRemove?: (id: string) => void; lng: string }) {
  const { t } = useTranslation();
  const download = useDownload();
  // On a request page a picture, PDF or text file opens in the page's viewer; anything else downloads.
  const view = useViewAttachment();
  const open = (f: AttachmentView) => (view && canView(f) ? view(f, files.filter(canView)) : void download(f.id));
  return (
    <ul className={classes.list}>
      {files.map((f) => (
        <li key={f.id} className={classes.row}>
          <IconPaperclip size={16} aria-hidden className={classes.icon} />
          <div className={classes.name}>
            {f.status === 'clean' ? (
              <Anchor component="button" type="button" onClick={() => open(f)} size="sm">
                <bdi>{f.fileName}</bdi>
              </Anchor>
            ) : (
              <Text size="sm">
                <bdi>{f.fileName}</bdi>
              </Text>
            )}
            <Text size="xs" c="var(--app-text-muted)">
              {size(f.sizeBytes, lng)}
            </Text>
          </div>
          {f.status !== 'clean' && (
            <Badge color={STATUS_COLOR[f.status] ?? 'sand'} size="sm">
              {t(`files.status.${f.status}`)}
            </Badge>
          )}
          {f.status === 'clean' && !onRemove && (
            <ActionIcon variant="subtle" color="sand.7" onClick={() => void download(f.id)} aria-label={t('files.download', { name: f.fileName })}>
              <IconDownload size={16} />
            </ActionIcon>
          )}
          {onRemove && (
            <ActionIcon variant="subtle" color="red" onClick={() => onRemove(f.id)} aria-label={t('files.remove', { name: f.fileName })}>
              <IconTrash size={16} />
            </ActionIcon>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Read-only list of a request's files (answers on the request page). */
export function AttachmentList({ taskId, ids }: { taskId: string; ids: string[] }) {
  const { i18n } = useTranslation();
  const list = useAttachments(taskId);
  const files = ids.map((v) => list.data?.find((a) => a.id === v)).filter((a): a is AttachmentView => !!a);
  if (!files.length) return null;
  return <FileRows files={files} lng={i18n.language} />;
}
