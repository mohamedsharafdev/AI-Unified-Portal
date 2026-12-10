import { Anchor, Button, Card, FileButton, Group, Loader, Stack, Text } from '@mantine/core';
import { IconAlertCircle, IconFileText, IconScan, IconUpload } from '@tabler/icons-react';
import { type DragEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ScanResult } from '../../api/types';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from './ScanFill.module.css';

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
const MAX = 10 * 1024 * 1024;

/**
 * The start of a service with "Scan to fill": drop or pick a document, or take a photo
 * of it with the phone's camera; the AI reads it and the form comes back filled.
 * "Fill the form by hand" skips it.
 */
export function ScanStart({ serviceCode, onRead, onManual }: { serviceCode: string; onRead: (file: File, result: ScanResult) => void; onManual: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const [busy, setBusy] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  const read = async (file: File | null) => {
    if (!file) return;
    setError(null);
    if (!ACCEPT.split(',').includes(file.type)) return setError(t('form.scan.badType'));
    if (file.size > MAX) return setError(t('form.scan.tooLarge'));
    setBusy(file);
    try {
      const result = await api.postFile<ScanResult>(`/catalog/services/${encodeURIComponent(serviceCode)}/scan`, file);
      if (!Object.keys(result.fields).length) {
        setError(t('form.scan.nothing'));
        return;
      }
      onRead(file, result);
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(null);
    }
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void read(e.dataTransfer.files[0] ?? null);
  };

  return (
    <Card className={classes.start} padding="lg">
      <div
        className={classes.drop}
        data-over={over || undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        {busy ? (
          <Stack align="center" gap="sm" role="status">
            <Loader />
            <Text fw={600}>{t('form.scan.reading', { name: busy.name })}</Text>
            <Text size="sm" c="var(--app-text-muted)">
              {t('form.scan.readingHint')}
            </Text>
          </Stack>
        ) : (
          <Stack align="center" gap="sm">
            <IconScan size={40} stroke={1.5} className={classes.icon} aria-hidden />
            <Text fw={700} size="lg" ta="center">
              {t('form.scan.title')}
            </Text>
            <Text size="sm" c="var(--app-text-muted)" ta="center">
              {t('form.scan.hint')}
            </Text>
            <Group gap="sm" justify="center" mt="xs">
              <FileButton onChange={(f) => void read(f)} accept={ACCEPT}>
                {(props) => (
                  <Button {...props} leftSection={<IconUpload size={18} />}>
                    {t('form.scan.upload')}
                  </Button>
                )}
              </FileButton>
              <Button component="label" variant="default" leftSection={<IconScan size={18} />} className={classes.camera}>
                {t('form.scan.camera')}
                <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => void read(e.currentTarget.files?.[0] ?? null)} />
              </Button>
            </Group>
          </Stack>
        )}
      </div>
      {error && (
        <Group gap="xs" mt="md" justify="center" c="var(--app-danger)" role="alert" wrap="nowrap">
          <IconAlertCircle size={16} aria-hidden />
          <Text size="sm">{error}</Text>
        </Group>
      )}
      <Text size="sm" ta="center" mt="md" c="var(--app-text-muted)">
        {t('form.scan.or')}{' '}
        <Anchor component="button" type="button" fw={600} onClick={onManual}>
          {t('form.scan.byHand')}
        </Anchor>
      </Text>
    </Card>
  );
}

/** The scanned document beside the form, so each value can be compared with the original. */
export function ScanDocument({ file, url }: { file: File; url: string }) {
  const { t } = useTranslation();
  const pdf = file.type === 'application/pdf';
  return (
    <Card className={classes.doc} padding={0} component="section" aria-label={t('form.scan.document', { name: file.name })}>
      <Group gap="xs" className={classes.docBar} wrap="nowrap">
        <IconFileText size={18} aria-hidden />
        <Text size="sm" fw={600} truncate>
          <bdi>{file.name}</bdi>
        </Text>
      </Group>
      <div className={classes.docBody}>
        {pdf ? <iframe src={url} title={file.name} className={classes.frame} /> : <img src={url} alt={file.name} className={classes.image} />}
      </div>
    </Card>
  );
}
