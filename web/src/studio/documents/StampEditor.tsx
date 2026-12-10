import { Badge, Button, Divider, FileButton, Group, Stack, Text } from '@mantine/core';
import { IconRubberStamp, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePortalName } from '../../app/branding';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { errorMessage } from '../../components/QueryState';
import type { StampInfo } from '../../features/documents/api';
import classes from '../../features/documents/Documents.module.css';
import { useApiImage } from '../../features/documents/useApiImage';
import { makeStamp } from './stamp';

export const useStamps = () => {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'stamps'], queryFn: () => api.get<StampInfo[]>('/studio/documents/stamps') });
};

/**
 * A department's stamp, printed next to the signature of its people on approved documents.
 * Made from the department's names, or a scanned stamp uploaded as an image.
 */
export function StampEditor({ unit }: { unit: { id: string; name: string; nameAr: string | null } }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const portalName = usePortalName();
  const stamps = useStamps();
  const info = stamps.data?.find((s) => s.orgUnitId === unit.id);
  const saved = useApiImage(`/studio/documents/stamps/${unit.id}/image`, info?.updatedAt);
  const [draft, setDraft] = useState<{ blob: Blob; url: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (draft) URL.revokeObjectURL(draft.url);
    },
    [draft],
  );

  const generate = async () => {
    setBusy('make');
    try {
      const blob = await makeStamp({ nameEn: unit.name, nameAr: unit.nameAr ?? '', org: portalName });
      setDraft({ blob, url: URL.createObjectURL(blob) });
    } finally {
      setBusy(null);
    }
  };
  const save = async (blob: Blob, source: 'generated' | 'uploaded') => {
    setBusy('save');
    try {
      const list = await api.putFile<StampInfo[]>(`/studio/documents/stamps/${unit.id}?source=${source}`, blob);
      qc.setQueryData(['studio', 'stamps'], list);
      setDraft(null);
      notify(t('documents.stamp.saved'), 'green');
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    await api.delete(`/studio/documents/stamps/${unit.id}`);
    await qc.invalidateQueries({ queryKey: ['studio', 'stamps'] });
    notify(t('documents.stamp.removed'));
  };

  const shown = draft?.url ?? saved;
  return (
    <>
      <Divider my="xs" />
      <Group justify="space-between" align="flex-start">
        <Stack gap={2}>
          <Text fw={600}>{t('documents.stamp.title')}</Text>
          <Text size="xs" c="var(--app-text-muted)">
            {t('documents.stamp.hint')}
          </Text>
        </Stack>
        {info && !draft && (
          <Badge variant="light" color="green">
            {t(`documents.stamp.source.${info.source}`)}
          </Badge>
        )}
        {draft && (
          <Badge variant="light" color="yellow">
            {t('documents.stamp.notSaved')}
          </Badge>
        )}
      </Group>
      <div className={classes.stampPreview}>
        {shown ? (
          <img src={shown} alt={t('documents.stamp.alt', { name: unit.nameAr || unit.name })} />
        ) : (
          <Stack align="center" gap={4} c="var(--app-text-muted)">
            <IconRubberStamp size={28} stroke={1.4} aria-hidden />
            <Text size="sm">{t('documents.stamp.none')}</Text>
          </Stack>
        )}
      </div>
      <Group gap="sm">
        {draft ? (
          <>
            <Button onClick={() => void save(draft.blob, 'generated')} loading={busy === 'save'}>
              {t('documents.stamp.use')}
            </Button>
            <Button variant="default" onClick={() => setDraft(null)}>
              {t('app.cancel')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="default" leftSection={<IconRubberStamp size={16} />} onClick={() => void generate()} loading={busy === 'make'}>
              {info ? t('documents.stamp.remake') : t('documents.stamp.make')}
            </Button>
            <FileButton accept="image/png,image/jpeg" onChange={(f) => f && void save(f, 'uploaded')}>
              {(props) => (
                <Button {...props} variant="default" leftSection={<IconUpload size={16} />} loading={busy === 'save'}>
                  {t('documents.stamp.upload')}
                </Button>
              )}
            </FileButton>
            {info && (
              <ConfirmAction
                label={t('documents.stamp.remove')}
                title={t('documents.stamp.removeTitle')}
                message={t('documents.stamp.removeMessage')}
                confirmLabel={t('documents.stamp.remove')}
                cancelLabel={t('app.cancel')}
                onConfirm={remove}
                buttonProps={{ variant: 'subtle' }}
              />
            )}
          </>
        )}
      </Group>
    </>
  );
}
