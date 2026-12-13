import { ActionIcon, Anchor, Badge, Button, FileButton, Group, Input, Stack, Text } from '@mantine/core';
import { IconDownload, IconPaperclip, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiClient } from '../../api/client';
import type { AttachmentView } from '../../api/types';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from './AttachmentField.module.css';
import { canView, useDownload, useViewAttachment } from './AttachmentViewer';

interface FilesTarget {
  taskId: string | null;
  ensureTask?: () => Promise<string>;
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

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function size(bytes: number, lng: string): string {
  if (bytes < 1024) return `${formatNumber(bytes, lng)} B`;
  if (bytes < 1024 * 1024) return `${formatNumber(Math.round(bytes / 1024), lng)} KB`;
  return `${formatNumber(Math.round((bytes / 1024 / 1024) * 10) / 10, lng)} MB`;
}

/** Uploads one file to a saved request: register, PUT to storage, complete. Returns the attachment id. */
export async function uploadFile(api: ApiClient, file: File, taskId: string): Promise<string> {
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

  const upload = (file: File, taskId: string) => uploadFile(api, file, taskId);

  // Several files in one go, one after another (each is checked and scanned on its own).
  const uploadAll = async (picked: File[]) => {
    if (picked.length === 0 || (!files.taskId && !files.ensureTask)) return;
    const batch = picked.slice(0, room);
    setUploadError(picked.length > room ? t('files.tooMany', { count: maxFiles }) : null);
    setBusy(true);
    let ids = value;
    let taskId = files.taskId;
    try {
      // A new request is saved quietly the first time; the person stays on the form.
      taskId ??= await files.ensureTask!();
      for (const file of batch) {
        const id = await upload(file, taskId);
        ids = [...ids, id];
        onChange(ids);
        onFile?.(file);
      }
    } catch (e) {
      setUploadError(e instanceof Error && e.message.startsWith('upload') ? t('files.uploadFailed') : errorMessage(e, t));
    } finally {
      setBusy(false);
      if (taskId) await qc.invalidateQueries({ queryKey: ['attachments', taskId] });
    }
  };

  return (
    // The label is not tied to one control: the field is a list of files plus an action, each with its own name.
    <Input.Wrapper label={label} description={description} required={required} error={error ?? uploadError} labelElement="div" role="group" aria-label={label}>
      <Stack gap="xs" mt={6} id={id} tabIndex={-1}>
        {chosen.length > 0 && (
          <FileRows files={chosen} onRemove={disabled ? undefined : (fid) => onChange(value.filter((v) => v !== fid))} lng={i18n.language} />
        )}
        {files.taskId || files.ensureTask ? (
          room > 0 && (
            <Group gap="sm" className={classes.saveFirst}>
              <FileButton multiple onChange={(f) => void uploadAll(f)} disabled={disabled || busy}>
                {(props) => (
                  <Button {...props} variant="default" leftSection={<IconPaperclip size={16} />} loading={busy} className={classes.add}>
                    {maxFiles > 1 ? t('files.addMany') : t('files.add')}
                  </Button>
                )}
              </FileButton>
              <Text size="xs" c="var(--app-text-muted)" style={{ flex: '1 1 12rem' }}>
                {maxFiles > 1 ? t('files.roomLeft', { count: room }) : ''}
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
