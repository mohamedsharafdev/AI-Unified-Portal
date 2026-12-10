import { Alert, Badge, Button, Card, FileButton, Group, SegmentedControl, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconInfoCircle, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import type { DocLocale, SignatureInfo } from './api';
import classes from './Documents.module.css';
import { SignaturePad } from './SignaturePad';
import { useApiImage } from './useApiImage';

/**
 * My signature: one in Arabic and one in English, drawn here or uploaded as an image.
 * It is printed on the documents of requests I approve, in the document's language.
 */
export function SignaturePage() {
  const { t } = useTranslation();
  const { api } = useSession();
  const q = useQuery({ queryKey: ['signatures'], queryFn: () => api.get<SignatureInfo[]>('/me/signatures') });
  return (
    <>
      <PageHeader back={{ to: '/', label: t('nav.home') }} title={t('documents.signature.title')} subtitle={t('documents.signature.subtitle')} />
      <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        <Stack gap="lg">
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
            {(['ar', 'en'] as const).map((l) => (
              <SignatureCard key={l} locale={l} info={q.data?.find((s) => s.locale === l)} />
            ))}
          </SimpleGrid>
          <Alert variant="light" color="brand" icon={<IconInfoCircle size={18} />}>
            {t('documents.signature.privacy')}
          </Alert>
        </Stack>
      </QueryState>
    </>
  );
}

function SignatureCard({ locale, info }: { locale: DocLocale; info?: SignatureInfo }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'draw' | 'upload'>('draw');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = useApiImage(`/me/signatures/${locale}/image`, info?.updatedAt);
  const title = t(`documents.signature.${locale}`);

  const save = async (file: Blob, source: 'drawn' | 'uploaded') => {
    setBusy(true);
    try {
      const list = await api.putFile<SignatureInfo[]>(`/me/signatures/${locale}?source=${source}`, file);
      qc.setQueryData(['signatures'], list);
      setEditing(false);
      notify(t('documents.signature.saved', { which: title }), 'green');
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    await api.delete(`/me/signatures/${locale}`);
    await qc.invalidateQueries({ queryKey: ['signatures'] });
    notify(t('documents.signature.removed', { which: title }));
  };

  const showEditor = editing || !info;
  return (
    <Card className={classes.card} padding="lg" withBorder>
      <Group justify="space-between" mb="sm" wrap="nowrap">
        <Stack gap={2}>
          <Title order={2} size="h4">
            {title}
          </Title>
          <Text size="sm" c="var(--app-text-muted)">
            {t(`documents.signature.${locale}Hint`)}
          </Text>
        </Stack>
        {info ? (
          <Badge color="green" variant="light">
            {t('documents.signature.ready')}
          </Badge>
        ) : (
          <Badge color="sand" variant="light">
            {t('documents.signature.missing')}
          </Badge>
        )}
      </Group>
      {info && !editing && (
        <>
          <div className={classes.preview}>{url && <img src={url} alt={t('documents.signature.alt', { which: title })} />}</div>
          <Text size="xs" c="var(--app-text-muted)" mt={6}>
            {t(`documents.signature.source.${info.source}`)} · {formatDateTime(info.updatedAt, i18n.language)}
          </Text>
          <Group mt="md" gap="sm">
            <Button variant="default" onClick={() => setEditing(true)}>
              {t('documents.signature.change')}
            </Button>
            <ConfirmAction
              label={t('documents.signature.remove')}
              title={t('documents.signature.removeTitle')}
              message={t('documents.signature.removeMessage')}
              confirmLabel={t('documents.signature.remove')}
              cancelLabel={t('app.cancel')}
              onConfirm={remove}
              buttonProps={{ variant: 'subtle' }}
            />
          </Group>
        </>
      )}
      {showEditor && (
        <Stack gap="sm">
          <SegmentedControl
            value={mode}
            onChange={(v) => setMode(v as 'draw' | 'upload')}
            data={[
              { value: 'draw', label: t('documents.signature.draw') },
              { value: 'upload', label: t('documents.signature.upload') },
            ]}
          />
          {mode === 'draw' ? (
            <SignaturePad label={t('documents.signature.padLabel', { which: title })} busy={busy} onSave={(b) => void save(b, 'drawn')} />
          ) : (
            <div className={classes.drop}>
              <IconUpload size={22} stroke={1.6} aria-hidden />
              <Stack gap={2} style={{ flex: 1 }}>
                <Text size="sm" fw={500}>
                  {t('documents.signature.uploadTitle')}
                </Text>
                <Text size="xs" c="var(--app-text-muted)">
                  {t('documents.signature.uploadHint')}
                </Text>
              </Stack>
              <FileButton accept="image/png,image/jpeg" onChange={(f) => f && void save(f, 'uploaded')}>
                {(props) => (
                  <Button {...props} variant="default" loading={busy}>
                    {t('documents.signature.chooseImage')}
                  </Button>
                )}
              </FileButton>
            </div>
          )}
          {info && (
            <Button variant="subtle" color="gray" onClick={() => setEditing(false)} style={{ alignSelf: 'flex-start' }}>
              {t('app.cancel')}
            </Button>
          )}
        </Stack>
      )}
    </Card>
  );
}
