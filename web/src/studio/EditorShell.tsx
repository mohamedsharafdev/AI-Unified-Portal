import { Alert, Anchor, Button, Group, Text } from '@mantine/core';
import { IconAlertTriangle, IconDeviceFloppy } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { PageHeader } from '../components/PageHeader';
import { errorMessage, QueryState } from '../components/QueryState';
import { can, type ChangeItem, type ChangeRequest, type ItemKind } from './api';
import { changeRef } from './AppPage';
import { useChange } from './ChangePage';
import { VersionBadge } from './components';
import { useStudioMe } from './StudioHome';

export interface EditorContext {
  change: ChangeRequest;
  item: ChangeItem;
  editable: boolean;
}

/** Problems the server found in a draft, by JSON path (e.g. fields.2.label). */
export type PathIssues = { path: string; message: string }[];

/**
 * Frame of every Studio editor: loads the change and the item being edited,
 * shows where it belongs, and saves the draft back into the change.
 */
export function EditorShell({
  kind,
  title,
  children,
}: {
  kind: ItemKind;
  title: (item: ChangeItem) => ReactNode;
  children: (ctx: EditorContext) => ReactNode;
}) {
  const { t } = useTranslation();
  const { id = '', versionId = '' } = useParams();
  const q = useChange(id);
  const me = useStudioMe();
  const c = q.data;
  const item = c?.items.find((i) => i.kind === kind && i.versionId === versionId);
  const editable = !!c && c.status === 'draft' && can(me.data, 'designer', c.appCode);
  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('studio.change.notFound')}>
      {c && !item && <Alert color="yellow">{t('studio.editor.itemGone')}</Alert>}
      {c && item && (
        <>
          <PageHeader
            eyebrow={
              <Group gap="sm" component="span">
                <Anchor component={Link} to={`/studio/changes/${c.id}`} size="sm">
                  {t('studio.editor.backToChange', { ref: changeRef(c.id) })}
                </Anchor>
                <VersionBadge status={item.status} versionNo={item.versionNo} />
              </Group>
            }
            title={title(item)}
            subtitle={
              <Text span ff="monospace" size="sm">
                {item.code}
              </Text>
            }
          />
          {!editable && (
            <Alert color="blue" mb="md">
              {t('studio.editor.readOnly')}
            </Alert>
          )}
          {children({ change: c, item, editable })}
        </>
      )}
    </QueryState>
  );
}

/** Save button and server-side problems for one draft. */
export function useSaveDraft(ctx: EditorContext) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<PathIssues>([]);
  const save = async (body: unknown) => {
    setBusy(true);
    setError(null);
    setIssues([]);
    try {
      const next = await api.put<ChangeRequest>(`/studio/changes/${ctx.change.id}/items/${ctx.item.kind}/${ctx.item.versionId}`, body);
      qc.setQueryData(['studio', 'change', ctx.change.id], next);
      notify(t('studio.editor.saved'), 'green');
      return true;
    } catch (e) {
      const details = e instanceof ApiError && Array.isArray(e.details) ? (e.details as PathIssues).filter((d) => d && typeof d.path === 'string') : [];
      setIssues(details);
      setError(errorMessage(e, t));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { save, busy, error, issues, clearError: () => setError(null) };
}

export function SaveBar({
  dirty,
  busy,
  onSave,
  error,
  issues,
  onDismiss,
}: {
  dirty: boolean;
  busy: boolean;
  onSave: () => void;
  error: string | null;
  issues: PathIssues;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {error && (
        <Alert color="red" icon={<IconAlertTriangle size={18} />} role="alert" withCloseButton onClose={onDismiss} mb="md">
          <Text size="sm">{error}</Text>
          {issues.length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingInlineStart: 18 }}>
              {issues.slice(0, 10).map((i, n) => (
                <li key={n}>
                  <Text span size="sm" ff="monospace" dir="ltr">
                    {i.path}
                  </Text>{' '}
                  <Text span size="sm">
                    {i.message}
                  </Text>
                </li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      <Group justify="flex-end" gap="sm" mb="md">
        {dirty && (
          <Text size="sm" c="var(--app-text-muted)" aria-live="polite">
            {t('studio.editor.unsaved')}
          </Text>
        )}
        <Button leftSection={<IconDeviceFloppy size={18} />} onClick={onSave} loading={busy} disabled={!dirty}>
          {t('studio.editor.save')}
        </Button>
      </Group>
    </>
  );
}

/** What a guided step needs from the editor inside it: whether it has unsaved edits, and how to save them. */
export interface GuidedEditor {
  dirty: boolean;
  save: () => Promise<boolean>;
}

/** Set by the guided service page: an editor inside it reports here so moving to another step saves first. */
export const GuidedEditorContext = createContext<RefObject<GuidedEditor | null> | null>(null);

export function useGuidedEditor(dirty: boolean, save: () => Promise<boolean>) {
  const ref = useContext(GuidedEditorContext);
  useEffect(() => {
    if (!ref) return;
    ref.current = { dirty, save };
    return () => {
      ref.current = null;
    };
  });
}
