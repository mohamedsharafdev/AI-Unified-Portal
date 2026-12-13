import { Badge, Card, Group, Stack, Switch, Text, Title } from '@mantine/core';
import { IconScan } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ScanSettings } from '../api/types';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { errorMessage } from '../components/QueryState';
import classes from './Studio.module.css';

/** Scan to fill for one service: offer it to requesters, and whether sure readings send by themselves. */
export function ScanSettingsCard({ code, canEdit }: { code: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ['service', code, 'scan'],
    queryFn: () => api.get<ScanSettings>(`/catalog/services/${encodeURIComponent(code)}/scan`),
  });
  const s = q.data;
  const save = async (next: { enabled: boolean; autoSend: boolean }) => {
    if (!s) return;
    setBusy(true);
    try {
      const r = await api.put<ScanSettings>(`/studio/services/${encodeURIComponent(code)}/scan`, { ...next, version: s.version });
      qc.setQueryData(['service', code, 'scan'], r);
      notify(t('studio.scan.saved'));
    } catch (e) {
      notify(errorMessage(e, t), 'red');
      void q.refetch();
    } finally {
      setBusy(false);
    }
  };
  if (!s) return null;
  return (
    <Card className={classes.panel} component="section" aria-labelledby="scan-title">
      <Group justify="space-between" align="flex-start" mb="sm" wrap="nowrap">
        <Group gap="xs" wrap="nowrap">
          <IconScan size={20} aria-hidden color="var(--mantine-color-brand-6)" />
          <Title order={2} size="h4" id="scan-title">
            {t('studio.scan.title')}
          </Title>
        </Group>
        {!s.aiReady && (
          <Badge variant="light" color="yellow" tt="none">
            {t('studio.scan.aiOff')}
          </Badge>
        )}
      </Group>
      <Stack gap="md">
        <Switch
          label={t('studio.scan.enabled')}
          description={t('studio.scan.enabledHelp')}
          checked={s.enabled}
          disabled={!canEdit || busy}
          onChange={(e) => void save({ enabled: e.currentTarget.checked, autoSend: s.autoSend && e.currentTarget.checked })}
        />
        <Switch
          label={t('studio.scan.autoSend')}
          description={t('studio.scan.autoSendHelp')}
          checked={s.autoSend}
          disabled={!canEdit || busy || !s.enabled}
          onChange={(e) => void save({ enabled: s.enabled, autoSend: e.currentTarget.checked })}
        />
        {!canEdit && (
          <Text size="xs" c="var(--app-text-muted)">
            {t('studio.scan.adminOnly')}
          </Text>
        )}
      </Stack>
    </Card>
  );
}
