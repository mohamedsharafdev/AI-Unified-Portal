import { Badge, Button, Card, Grid, Group, SimpleGrid, Stack, Text, Textarea, TextInput, Title } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Delegation } from '../../api/types';
import { formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { useUserNames } from '../../components/useUserNames';
import { UserPicker } from '../service/UserPicker';
import classes from './DelegationPage.module.css';

type Status = 'active' | 'scheduled' | 'ended' | 'revokedState';
const STATUS_COLOR: Record<Status, string> = {
  active: 'green',
  scheduled: 'brand',
  ended: 'sand',
  revokedState: 'sand',
};

function statusOf(d: Delegation, now = Date.now()): Status {
  if (d.revokedAt) return 'revokedState';
  if (Date.parse(d.validTo) <= now) return 'ended';
  return Date.parse(d.validFrom) > now ? 'scheduled' : 'active';
}

/** Local date-time for <input type="datetime-local">, rounded to the minute. */
function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function DelegationPage() {
  const { t, i18n } = useTranslation();
  const { api, me } = useSession();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['delegations'],
    queryFn: () => api.get<Delegation[]>('/delegations'),
  });
  const all = list.data ?? [];
  const given = all.filter((d) => d.delegatorId === me.id);
  const received = all.filter((d) => d.delegateId === me.id);
  const nameOf = useUserNames(all.flatMap((d) => [d.delegatorId, d.delegateId]));

  const revoke = async (id: string) => {
    await api.delete(`/delegations/${id}`);
    notify(t('delegation.revoked'));
    await qc.invalidateQueries({ queryKey: ['delegations'] });
  };

  const row = (d: Delegation, other: string, canRevoke: boolean) => {
    const st = statusOf(d);
    return (
      <Card key={d.id} padding="md" className={classes.item} component="li">
        <Group justify="space-between" align="flex-start" gap="sm" wrap="nowrap">
          <Stack gap={2} miw={0}>
            <Text fw={500} truncate>
              {nameOf(other)}
            </Text>
            <Text size="sm" c="var(--app-text-muted)">
              {formatDateTime(d.validFrom, i18n.language)} – {formatDateTime(d.validTo, i18n.language)}
            </Text>
            {d.reason && (
              <Text size="sm" c="var(--app-text-muted)" lineClamp={2}>
                {d.reason}
              </Text>
            )}
          </Stack>
          <Stack gap="xs" align="flex-end">
            <Badge color={STATUS_COLOR[st]}>{t(`delegation.${st}`)}</Badge>
            {canRevoke && (st === 'active' || st === 'scheduled') && (
              <ConfirmAction
                label={t('delegation.revoke')}
                title={t('delegation.revokeConfirmTitle')}
                message={t('delegation.revokeConfirm', { name: nameOf(other) })}
                confirmLabel={t('delegation.revoke')}
                cancelLabel={t('lists.cancel')}
                onConfirm={() => revoke(d.id)}
                buttonProps={{ size: 'compact-sm' }}
              />
            )}
          </Stack>
        </Group>
      </Card>
    );
  };

  return (
    <>
      <PageHeader back={{ to: '/tasks/inbox', label: t('nav.inbox') }} title={t('delegation.title')} subtitle={t('delegation.subtitle')} />
      <Grid gap="lg">
        <Grid.Col span={{ base: 12, md: 5 }}>
          <NewDelegation onCreated={() => qc.invalidateQueries({ queryKey: ['delegations'] })} />
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <QueryState isLoading={list.isLoading} error={list.error} retry={() => void list.refetch()}>
            <Stack gap="xl">
              <section aria-labelledby="del-given">
                <Title order={2} size="h3" mb="sm" id="del-given">
                  {t('delegation.given')}
                </Title>
                {given.length ? (
                  <Stack component="ul" gap="sm" className={classes.list}>
                    {given.map((d) => row(d, d.delegateId, true))}
                  </Stack>
                ) : (
                  <Card className={classes.item}>
                    <EmptyState title={t('delegation.emptyGiven')} />
                  </Card>
                )}
              </section>
              <section aria-labelledby="del-received">
                <Title order={2} size="h3" mb="sm" id="del-received">
                  {t('delegation.received')}
                </Title>
                {received.length ? (
                  <Stack component="ul" gap="sm" className={classes.list}>
                    {received.map((d) => row(d, d.delegatorId, false))}
                  </Stack>
                ) : (
                  <Card className={classes.item}>
                    <EmptyState title={t('delegation.emptyReceived')} />
                  </Card>
                )}
              </section>
            </Stack>
          </QueryState>
        </Grid.Col>
      </Grid>
    </>
  );
}

function NewDelegation({ onCreated }: { onCreated: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const now = new Date();
  const [delegateId, setDelegateId] = useState<string | null>(null);
  const [from, setFrom] = useState(toLocalInput(now));
  const [to, setTo] = useState(toLocalInput(new Date(now.getTime() + 7 * 86_400_000)));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!delegateId) return setError(t('form.required', { label: t('delegation.delegate') }));
    const validFrom = new Date(from);
    const validTo = new Date(to);
    if (!(validTo > validFrom)) return setError(t('delegation.invalidRange'));
    setBusy(true);
    try {
      await api.post('/delegations', {
        delegateId,
        validFrom: validFrom.toISOString(),
        validTo: validTo.toISOString(),
        reason: reason.trim() || undefined,
      });
      notify(t('delegation.created'), 'green');
      setDelegateId(null);
      setReason('');
      await onCreated();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={classes.item} component="form" onSubmit={submit} noValidate aria-labelledby="del-new">
      <Stack gap="md">
        <Title order={2} size="h3" id="del-new">
          {t('delegation.new')}
        </Title>
        <UserPicker label={t('delegation.delegate')} value={delegateId} onChange={setDelegateId} required exclude={[me.id]} />
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          <TextInput type="datetime-local" label={t('delegation.from')} value={from} onChange={(e) => setFrom(e.currentTarget.value)} required />
          <TextInput type="datetime-local" label={t('delegation.to')} value={to} onChange={(e) => setTo(e.currentTarget.value)} required />
        </SimpleGrid>
        <Textarea label={t('delegation.reason')} value={reason} onChange={(e) => setReason(e.currentTarget.value)} maxLength={500} minRows={2} />
        {error && (
          <Text c="red" size="sm" role="alert">
            {error}
          </Text>
        )}
        <Button type="submit" leftSection={<IconPlus size={18} />} loading={busy}>
          {t('delegation.create')}
        </Button>
      </Stack>
    </Card>
  );
}
