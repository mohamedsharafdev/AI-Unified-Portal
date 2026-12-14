import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconClockHour4, IconCopy, IconFlag, IconPencil } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { EmptyState } from '../components/EmptyState';
import { errorMessage, QueryState } from '../components/QueryState';
import { useUserNames } from '../components/useUserNames';
import type { ApproverRule, SlaPolicy, StageSpec } from './api';
import { ApproverRulesEditor, useRuleText } from './components';
import classes from './Studio.module.css';

/** The named deadlines of the shared library; every Studio user reads them, for the stage pickers. */
export function useSlaPolicies(enabled = true) {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'sla-policies'], queryFn: () => api.get<SlaPolicy[]>('/studio/sla-policies'), enabled, staleTime: 60_000 });
}

/** "8 h", rounded to a tenth. */
export function hoursText(minutes: number, t: TFunction): string {
  return t('studio.flow.hoursShort', { n: Math.round((minutes / 60) * 10) / 10 });
}

/**
 * A stage's deadline in words: the named deadline ("Standard · 8 h"), a time of its own
 * ("6 h"), or null when the stage has none.
 */
export function useStageDeadline() {
  const { t, i18n } = useTranslation();
  const policies = useSlaPolicies();
  return (s: Pick<StageSpec, 'slaMinutes' | 'slaPolicyId'>, short = false): string | null => {
    if (s.slaPolicyId) {
      const p = policies.data?.find((x) => x.id === s.slaPolicyId);
      if (!p) return t('studio.sla.named');
      if (short) return hoursText(p.targetMinutes, t);
      return `${(i18n.language === 'ar' && p.nameAr) || p.name} · ${hoursText(p.targetMinutes, t)}`;
    }
    return s.slaMinutes ? hoursText(s.slaMinutes, t) : null;
  };
}

/** The Deadlines tab: each named deadline as a card with its time, warning and escalation. */
export function SlaPoliciesTab({ admin, creating, onCreated }: { admin: boolean; creating: boolean; onCreated: () => void }) {
  const { t, i18n } = useTranslation();
  const list = useSlaPolicies();
  const ruleText = useRuleText();
  const nameOf = useUserNames((list.data ?? []).flatMap((p) => (p.escalation ?? []).flatMap((r) => (r.type === 'user' ? [r.userId] : []))));
  const [editing, setEditing] = useState<{ policy?: SlaPolicy; copy?: boolean } | null>(null);
  const open = creating ? {} : editing;
  const close = () => {
    setEditing(null);
    if (creating) onCreated();
  };

  return (
    <QueryState isLoading={list.isLoading} error={list.error} retry={() => void list.refetch()}>
      {!!list.data?.length && <ByPriority admin={admin} policies={list.data} />}
      {list.data?.length === 0 ? (
        <EmptyState title={t('studio.sla.empty')} hint={t('studio.sla.emptyHint')} />
      ) : (
        <Stack gap="md">
          {list.data?.map((p) => {
            const name = (i18n.language === 'ar' && p.nameAr) || p.name;
            return (
              <Card key={p.id} className={classes.panel} component="section" aria-label={name} data-inactive={!p.active || undefined}>
                <Stack gap="md">
                  <Group justify="space-between" align="flex-start" gap="sm">
                    <Group gap="sm" wrap="nowrap" miw={0}>
                      <span className={classes.appIcon} aria-hidden>
                        <IconClockHour4 size={22} stroke={1.7} />
                      </span>
                      <Stack gap={2} miw={0}>
                        <Group gap={8}>
                          <Title order={2} size="h4">
                            <bdi>{name}</bdi>
                          </Title>
                          {!p.active && <Badge color="sand">{t('studio.sla.retired')}</Badge>}
                        </Group>
                        <Text size="sm" c="var(--app-text-muted)">
                          {p.usedBy.length ? t('studio.sla.usedBy', { count: p.usedBy.length }) : t('studio.sla.unused')}
                        </Text>
                      </Stack>
                    </Group>
                    {admin && (
                      <Group gap="xs">
                        <Button variant="default" leftSection={<IconCopy size={16} />} onClick={() => setEditing({ policy: p, copy: true })}>
                          {t('studio.scenarios.duplicate')}
                        </Button>
                        <Button variant="default" leftSection={<IconPencil size={16} />} onClick={() => setEditing({ policy: p })}>
                          {t('studio.scenarios.edit')}
                        </Button>
                      </Group>
                    )}
                  </Group>
                  <dl className={classes.slaFacts}>
                    <div>
                      <dt>{t('studio.sla.time')}</dt>
                      <dd>{t('studio.sla.workingHours', { count: Math.round((p.targetMinutes / 60) * 10) / 10 })}</dd>
                    </div>
                    <div>
                      <dt>{t('studio.sla.warnAt')}</dt>
                      <dd>{t('studio.sla.percentOfTime', { n: p.warningPercent })}</dd>
                    </div>
                    <div>
                      <dt>{t('studio.sla.escalateTo')}</dt>
                      <dd>{p.escalation ? ruleText(p.escalation, nameOf) : t('studio.sla.reminderOnly')}</dd>
                    </div>
                    <div>
                      <dt>{t('studio.sla.remindAgain')}</dt>
                      <dd>
                        {p.remindEveryMinutes
                          ? t('studio.sla.remindEvery', { every: hoursText(p.remindEveryMinutes, t), count: p.maxReminders })
                          : t('studio.sla.noReminders')}
                      </dd>
                    </div>
                  </dl>
                  {p.usedBy.length > 0 && (
                    <Text size="sm" c="var(--app-text-muted)">
                      {p.usedBy.map((u, i) => (
                        <span key={u.code}>
                          {i > 0 && ' · '}
                          <bdi>{u.name}</bdi>
                        </span>
                      ))}
                    </Text>
                  )}
                </Stack>
              </Card>
            );
          })}
        </Stack>
      )}
      <SlaPolicyModal
        key={open ? `${open.policy?.id ?? 'new'}-${open.copy ? 'c' : 'e'}` : 'closed'}
        opened={!!open}
        policy={open?.policy}
        copy={open?.copy}
        onClose={close}
      />
    </QueryState>
  );
}

/** Create a named deadline, change one (it applies to requests that reach the stage from now on) or start from a copy. */
function SlaPolicyModal({ opened, policy, copy, onClose }: { opened: boolean; policy?: SlaPolicy; copy?: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const editing = !!policy && !copy;
  const [name, setName] = useState(policy ? (copy ? t('studio.scenarios.copyName', { name: policy.name }) : policy.name) : '');
  const [nameAr, setNameAr] = useState(policy?.nameAr ? (copy ? t('studio.scenarios.copyName', { name: policy.nameAr }) : policy.nameAr) : '');
  const [hours, setHours] = useState<number | string>(policy ? policy.targetMinutes / 60 : 8);
  const [warn, setWarn] = useState<number | string>(policy?.warningPercent ?? 75);
  const [escalation, setEscalation] = useState<ApproverRule[] | null>(policy?.escalation ?? null);
  const [active, setActive] = useState(policy?.active ?? true);
  const [remind, setRemind] = useState(!!policy?.remindEveryMinutes);
  const [every, setEvery] = useState<number | string>(policy?.remindEveryMinutes ? policy.remindEveryMinutes / 60 : 4);
  const [times, setTimes] = useState<number | string>(policy?.maxReminders || 3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const minutes = Math.round(Number(hours) * 60);
  const everyMinutes = Math.round(Number(every) * 60);
  const remindOk = !remind || (everyMinutes >= 15 && everyMinutes <= 10_080 && Number(times) >= 1 && Number(times) <= 10);
  const valid = !!name.trim() && minutes >= 1 && Number(warn) >= 1 && Number(warn) <= 99 && remindOk;

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    setError(null);
    const body = {
      name: name.trim(),
      nameAr: nameAr.trim() || null,
      targetMinutes: minutes,
      warningPercent: Math.round(Number(warn)),
      escalation,
      remindEveryMinutes: remind ? everyMinutes : null,
      maxReminders: remind ? Math.round(Number(times)) : 0,
      active,
    };
    try {
      if (editing) await api.put(`/studio/sla-policies/${policy.id}`, body);
      else await api.post('/studio/sla-policies', body);
      await qc.invalidateQueries({ queryKey: ['studio', 'sla-policies'] });
      notify(t('studio.sla.saved'));
      onClose();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={editing ? t('studio.sla.editTitle', { name: policy.name }) : t('studio.sla.newTitle')} centered size="lg">
      <Stack gap="md">
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <TextInput
            label={`${t('studio.scenarios.name')} (${t('studio.common.english')})`}
            placeholder={t('studio.sla.namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            required
            dir="ltr"
            lang="en"
            data-autofocus
          />
          <TextInput
            label={`${t('studio.scenarios.name')} (${t('studio.common.arabic')})`}
            value={nameAr}
            onChange={(e) => setNameAr(e.currentTarget.value)}
            dir="rtl"
            lang="ar"
          />
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <NumberInput
            label={t('studio.sla.time')}
            description={t('studio.flow.slaHelp')}
            value={hours}
            onChange={setHours}
            min={0.25}
            step={1}
            decimalScale={2}
            suffix={` ${t('studio.sla.hoursUnit')}`}
            required
          />
          <NumberInput
            label={t('studio.sla.warnAt')}
            description={t('studio.sla.warnHelp')}
            value={warn}
            onChange={setWarn}
            min={1}
            max={99}
            step={5}
            suffix="%"
            required
          />
        </SimpleGrid>
        <Stack gap="xs">
          <Text size="sm" fw={500} id="sla-when-late">
            {t('studio.sla.whenLate')}
          </Text>
          <SegmentedControl
            aria-labelledby="sla-when-late"
            value={escalation ? 'escalate' : 'remind'}
            onChange={(v) => setEscalation(v === 'escalate' ? [{ type: 'manager_of_requester' }] : null)}
            data={[
              { value: 'remind', label: t('studio.sla.reminderOnly') },
              { value: 'escalate', label: t('studio.flow.escalate') },
            ]}
          />
          {escalation && <ApproverRulesEditor label={t('studio.flow.escalateTo')} value={escalation} onChange={setEscalation} />}
        </Stack>
        <Stack gap="xs">
          <Switch
            label={t('studio.sla.remindAgainLabel')}
            description={t('studio.sla.remindAgainHelp')}
            checked={remind}
            onChange={(e) => setRemind(e.currentTarget.checked)}
          />
          {remind && (
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <NumberInput
                label={t('studio.sla.every')}
                value={every}
                onChange={setEvery}
                min={0.25}
                max={168}
                step={1}
                decimalScale={2}
                suffix={` ${t('studio.sla.hoursPlain')}`}
                required
              />
              <NumberInput label={t('studio.sla.times')} value={times} onChange={setTimes} min={1} max={10} step={1} required />
            </SimpleGrid>
          )}
        </Stack>
        {editing && (
          <Switch
            label={t('studio.sla.active')}
            description={t('studio.sla.activeHelp')}
            checked={active}
            onChange={(e) => setActive(e.currentTarget.checked)}
          />
        )}
        {editing && policy.usedBy.length > 0 && <Alert color="yellow">{t('studio.sla.liveNote', { count: policy.usedBy.length })}</Alert>}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={!valid}>
            {t('studio.sla.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const PRIORITIES = [1, 2, 3, 4, 5] as const;
const NONE = 'none';

/**
 * "By priority": the deadline each priority takes when an approval stage (or a memo copy sent
 * for action) has no time of its own. Admins pick one per priority; others read the table.
 */
function ByPriority({ admin, policies }: { admin: boolean; policies: SlaPolicy[] }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const current = useQuery({
    queryKey: ['studio', 'sla-policies', 'by-priority'],
    queryFn: () => api.get<{ priority: number; slaPolicyId: string }[]>('/studio/sla-policies/by-priority'),
  });
  const saved = Object.fromEntries((current.data ?? []).map((x) => [x.priority, x.slaPolicyId])) as Record<number, string | undefined>;
  const [draft, setDraft] = useState<Record<number, string | null>>({});
  const [busy, setBusy] = useState(false);
  const value = (p: number) => (p in draft ? draft[p] : (saved[p] ?? null));
  const changed = PRIORITIES.filter((p) => p in draft && draft[p] !== (saved[p] ?? null));
  const nameOf = (p?: SlaPolicy) => (p ? `${(i18n.language === 'ar' && p.nameAr) || p.name} · ${hoursText(p.targetMinutes, t)}` : '');
  const options = policies.filter((p) => p.active).map((p) => ({ value: p.id, label: nameOf(p) }));

  const save = async () => {
    setBusy(true);
    try {
      await api.put(
        '/studio/sla-policies/by-priority',
        changed.map((p) => ({ priority: p, slaPolicyId: draft[p] ?? null })),
      );
      await qc.invalidateQueries({ queryKey: ['studio', 'sla-policies', 'by-priority'] });
      setDraft({});
      notify(t('studio.sla.byPrioritySaved'));
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={classes.panel} component="section" aria-labelledby="sla-by-priority" mb="md">
      <Stack gap="md">
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <span className={classes.appIcon} aria-hidden>
            <IconFlag size={22} stroke={1.7} />
          </span>
          <Stack gap={2} miw={0}>
            <Title order={2} size="h4" id="sla-by-priority">
              {t('studio.sla.byPriority')}
            </Title>
            <Text size="sm" c="var(--app-text-muted)">
              {t('studio.sla.byPriorityHint')}
            </Text>
          </Stack>
        </Group>
        <QueryState isLoading={current.isLoading} error={current.error} retry={() => void current.refetch()}>
          <div className={classes.priorityRows}>
            {PRIORITIES.map((p) => {
              const label = t(`studio.priority.${p}`);
              return admin ? (
                <Select
                  key={p}
                  label={label}
                  data={[{ value: NONE, label: t('studio.sla.noneShort') }, ...options]}
                  value={value(p) ?? NONE}
                  onChange={(v) => setDraft((d) => ({ ...d, [p]: v && v !== NONE ? v : null }))}
                  allowDeselect={false}
                  comboboxProps={{ withinPortal: true }}
                />
              ) : (
                <div key={p} className={classes.priorityRead}>
                  <Text size="sm" fw={600}>
                    {label}
                  </Text>
                  <Text size="sm" c="var(--app-text-muted)">
                    {nameOf(policies.find((x) => x.id === saved[p])) || t('studio.sla.noneShort')}
                  </Text>
                </div>
              );
            })}
          </div>
          {admin && (
            <Group justify="flex-end">
              <Button onClick={() => void save()} loading={busy} disabled={!changed.length}>
                {t('studio.sla.save')}
              </Button>
            </Group>
          )}
        </QueryState>
      </Stack>
    </Card>
  );
}
