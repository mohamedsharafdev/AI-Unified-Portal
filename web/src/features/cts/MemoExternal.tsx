import { Badge, Button, Card, Group, Modal, Select, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { IconBuildingEstate, IconCircleCheck, IconInbox, IconSend } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate, formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from './MemoExternal.module.css';
import { DISPATCH_METHODS, type DispatchMethod, type MemoRecipient, type MemoView } from './types';

/** An incoming letter: who sent it, with their own reference and date. */
export function IncomingFrom({ m }: { m: MemoView }) {
  const { t, i18n } = useTranslation();
  if (!m.external) return null;
  const lng = i18n.language;
  return (
    <Card className={classes.card} padding="sm">
      <Group gap="sm" wrap="nowrap" align="flex-start">
        <span className={classes.icon} aria-hidden>
          <IconInbox size={18} />
        </span>
        <div className={classes.grow}>
          <Text fw={600}>{t('cts.external.from', { name: (lng === 'ar' && m.external.nameAr) || m.external.name })}</Text>
          <Text size="sm" c="dimmed">
            {[
              m.external.ref && t('cts.external.theirRef', { ref: m.external.ref }),
              m.external.date && t('cts.external.theirDate', { date: formatDate(m.external.date, lng) }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </div>
      </Group>
    </Card>
  );
}

/**
 * An outgoing memo once sent: each external party, whether its copy went out, and how.
 * The author (or a correspondence clerk) records each dispatch; the memo closes when all have it.
 */
export function Dispatches({ m }: { m: MemoView }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState<MemoRecipient | null>(null);
  const parties = m.recipients.filter((r) => r.partyId);
  if (m.direction !== 'outgoing' || !['sent', 'closed'].includes(m.ctsState) || parties.length === 0) return null;
  const lng = i18n.language;
  const name = (r: MemoRecipient) => (lng === 'ar' && r.nameAr) || r.name;
  const waiting = parties.filter((r) => !r.dispatch).length;
  return (
    <Card className={classes.card} padding="sm" component="section" aria-labelledby="dispatch-title">
      <Stack gap="xs">
        <Group justify="space-between" gap="sm">
          <Group gap="sm" wrap="nowrap">
            <span className={classes.icon} aria-hidden>
              <IconSend size={18} />
            </span>
            <div>
              <Text fw={600} id="dispatch-title">
                {t('cts.external.dispatchTitle')}
              </Text>
              <Text size="sm" c="dimmed">
                {waiting ? t('cts.external.waiting', { count: waiting }) : t('cts.external.allSent')}
              </Text>
            </div>
          </Group>
        </Group>
        <ul className={classes.list}>
          {parties.map((r) => (
            <li key={r.partyId} className={classes.row}>
              <IconBuildingEstate size={16} className={classes.muted} aria-hidden />
              <div className={classes.grow}>
                <Text size="sm" fw={500}>
                  <bdi>{name(r)}</bdi>{' '}
                  <Text span size="xs" c="dimmed">
                    {t(`cts.kind.${r.kind}`)}
                  </Text>
                </Text>
                {r.dispatch && (
                  <Text size="xs" c="dimmed">
                    {t('cts.external.sentBy', {
                      method: t(`cts.external.methods.${r.dispatch.method}`),
                      when: formatDateTime(r.dispatch.at, lng),
                      name: r.dispatch.byName,
                    })}
                    {r.dispatch.note && ` · ${r.dispatch.note}`}
                  </Text>
                )}
              </div>
              {r.dispatch ? (
                <Badge variant="light" color="green" leftSection={<IconCircleCheck size={12} />}>
                  {t('cts.external.sent')}
                </Badge>
              ) : m.canDispatch ? (
                <Button size="compact-sm" variant="light" onClick={() => setOpen(r)} aria-label={t('cts.external.recordFor', { name: name(r) })}>
                  {t('cts.external.record')}
                </Button>
              ) : (
                <Badge variant="light" color="yellow">
                  {t('cts.external.notYet')}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      </Stack>
      {open && <DispatchDialog m={m} party={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function DispatchDialog({ m, party, onClose }: { m: MemoView; party: MemoRecipient; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [method, setMethod] = useState<DispatchMethod>('email');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = (i18n.language === 'ar' && party.nameAr) || party.name;
  const today = new Date().toISOString().slice(0, 10);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Today: the moment it is recorded; an earlier day: noon of that day.
      const at = date === today ? undefined : new Date(`${date}T12:00:00`).toISOString();
      const v = await api.post<MemoView>(`/cts/letters/${m.id}/dispatch`, { partyId: party.partyId, method, note: note.trim(), ...(at ? { at } : {}) });
      qc.setQueryData(['cts', 'memo', m.id], v);
      notify(t('cts.external.recorded', { name }), 'green');
      onClose();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={t('cts.external.recordTitle', { name })} closeButtonProps={{ 'aria-label': t('app.close') }}>
      <Stack gap="sm">
        <Select
          label={t('cts.external.method')}
          data={DISPATCH_METHODS.map((x) => ({ value: x, label: t(`cts.external.methods.${x}`) }))}
          value={method}
          onChange={(v) => v && setMethod(v as DispatchMethod)}
          allowDeselect={false}
        />
        <TextInput type="date" label={t('cts.external.on')} value={date} max={today} onChange={(e) => setDate(e.currentTarget.value || today)} />
        <Textarea
          label={t('cts.external.note')}
          placeholder={t('cts.external.notePlaceholder')}
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
          maxLength={500}
          autosize
          minRows={2}
        />
        {error && (
          <Text c="red" size="sm" role="alert">
            {error}
          </Text>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void save()} loading={busy}>
            {t('cts.external.record')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
