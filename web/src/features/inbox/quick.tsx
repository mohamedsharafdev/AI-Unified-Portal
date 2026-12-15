import { ActionIcon, Button, Group, Popover, Text, Textarea, Tooltip } from '@mantine/core';
import { IconArrowBackUp, IconCheck, IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import classes from './quick.module.css';

/*
 * Quick decisions, shared by the inbox and the home page: ✓ approves, ✗ asks for a reason and
 * rejects, "Mark done" completes a fulfilment task. Each is held for a few seconds with Undo,
 * then sent; leaving the page sends what is still held.
 */

export type Kind = 'approval' | 'task' | 'mine';

/** One row: a decision someone waits for, work assigned to you, or a request you sent. */
export interface Item {
  key: string;
  kind: Kind;
  /** The task class (each module's own type: a request, a fulfilment task, a ticket...). */
  sysClassName: string;
  /** The approval step to decide (decisions only). */
  stepId?: string;
  taskId: string;
  number: string;
  title: string;
  requestedBy: string;
  /** What is asked of you: the approval stage, or nothing for assigned work and your own requests. */
  ask: string | null;
  onBehalfOf: string | null;
  priority: number;
  state: string | null;
  at: string;
  /** What the row says is asked, when the module says it better (a memo for action, for information). */
  note?: string;
  /** Not opened since it reached me (marked in the list; Self portal counts these). */
  unread?: boolean;
  /** The decision's deadline (decisions only). */
  sla?: { slaStartedAt: string | null; slaWarningAt: string | null; slaDueAt: string | null } | null;
}

/** A quick decision waits this long before it is sent, so Undo really undoes it. */
export const UNDO_MS = 5_000;

export type QuickDecision = 'approve' | 'reject' | 'done';
export interface Pending {
  item: Item;
  decision: QuickDecision;
  comment: string;
  timer: number;
}

/** The type a row belongs to: a decision, or the module's own task class. New modules add a type here by registering a class. */
export const typeOf = (i: Item) => (i.kind === 'approval' ? 'approval' : i.sysClassName);
export const CASE = 'workflow_case';

/**
 * The modules work comes from, for the quick filter on the inbox and the lists. A module's task
 * classes start with its key (cts_memo, itsm_incident); everything else belongs to Case.
 * A module not built yet shows greyed, marked "Soon".
 */
export const MODULES = [
  { key: 'case', soon: false },
  { key: 'cts', soon: false },
  { key: 'itsm', soon: true },
] as const;
export type ModuleKey = (typeof MODULES)[number]['key'];
export const moduleOf = (sysClassName: string): ModuleKey => (sysClassName.startsWith('cts') ? 'cts' : sysClassName.startsWith('itsm') ? 'itsm' : 'case');
export const FULFILMENT = 'case_fulfilment';

/** Pending quick decisions (held for Undo) and the one ✗ whose reason box is open. */
export function useQuickDecisions() {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [pending, setPending] = useState<Map<string, Pending>>(new Map());
  const pendingRef = useRef(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);
  const [rejectKey, setRejectKey] = useState<string | null>(null);

  // Quick decisions: held for a few seconds (Undo), then sent; the row shows the outcome meanwhile.
  const commit = useCallback(
    async (p: Pending) => {
      const { item, decision, comment } = p;
      try {
        if (decision === 'done') {
          await api.post(`/case-workflow/fulfilment/${item.taskId}/complete`, { outcome: 'done', note: '' }, crypto.randomUUID());
        } else {
          await api.post(
            item.sysClassName === CASE ? `/case-workflow/cases/${item.taskId}/decisions` : `/workflows/${item.taskId}/decisions`,
            { stepId: item.stepId, decision, comment: comment.trim() || undefined },
            crypto.randomUUID(),
          );
        }
      } catch (e) {
        const needsPage = e instanceof ApiError && (e.fieldErrors.length > 0 || e.status === 400 || e.status === 422);
        notify(needsPage ? t('inbox.quick.needsPage', { number: item.number }) : t('inbox.quick.failed', { number: item.number }), 'red');
      } finally {
        setPending((m) => {
          const n = new Map(m);
          n.delete(item.key);
          return n;
        });
        await qc.invalidateQueries({ queryKey: ['tasks'] });
        await qc.invalidateQueries({ queryKey: ['counters'] });
        await qc.invalidateQueries({ queryKey: ['my-decisions'] });
      }
    },
    [api, qc, t],
  );
  const decide = useCallback(
    (items: Item[], decision: QuickDecision, comment = '') => {
      // Timers start outside the state update (an updater may run twice and must stay pure).
      const fresh = items
        .filter((item) => !pendingRef.current.has(item.key))
        .map((item) => {
          const p: Pending = { item, decision, comment, timer: 0 };
          p.timer = window.setTimeout(() => void commit(p), UNDO_MS);
          return p;
        });
      setPending((m) => {
        const n = new Map(m);
        for (const p of fresh) n.set(p.item.key, p);
        return n;
      });
    },
    [commit],
  );
  const undo = useCallback(
    (key: string) =>
      setPending((m) => {
        const p = m.get(key);
        if (p) window.clearTimeout(p.timer);
        const n = new Map(m);
        n.delete(key);
        return n;
      }),
    [],
  );
  // Leaving the page sends what is still waiting (the user did not undo it).
  useEffect(
    () => () => {
      for (const p of pendingRef.current.values()) {
        window.clearTimeout(p.timer);
        void commit(p);
      }
    },
    [commit],
  );
  return { pending, decide, undo, rejectKey, setRejectKey };
}

export interface QuickProps {
  pending: Map<string, Pending>;
  selected: Set<string>;
  rejectKey: string | null;
  setRejectKey: (k: string | null) => void;
  toggle: (k: string) => void;
  decide: (items: Item[], d: QuickDecision, comment?: string) => void;
  undo: (k: string) => void;
}

/** ✓ and ✗ for a decision (✗ asks for the reason first); "Mark done" for a fulfilment task. */
export function QuickActions({ item, quick }: { item: Item; quick: Pick<QuickProps, 'rejectKey' | 'setRejectKey' | 'decide'> }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  if (item.kind === 'task' && item.sysClassName === FULFILMENT)
    return (
      <Group justify="flex-end">
        <Button size="compact-sm" variant="light" color="gold.8" leftSection={<IconCheck size={14} />} onClick={() => quick.decide([item], 'done')}>
          {t('inbox.quick.done')}
        </Button>
      </Group>
    );
  if (item.kind !== 'approval') return null;
  const open = quick.rejectKey === item.key;
  return (
    <Group gap={6} justify="flex-end" wrap="nowrap">
      <Tooltip label={t('inbox.quick.approve')}>
        <ActionIcon
          variant="default"
          radius="xl"
          size={32}
          className={classes.qYes}
          aria-label={t('inbox.quick.approveOne', { number: item.number })}
          onClick={() => quick.decide([item], 'approve')}
        >
          <IconCheck size={16} stroke={2.4} />
        </ActionIcon>
      </Tooltip>
      <Popover opened={open} onChange={(o) => quick.setRejectKey(o ? item.key : null)} position="bottom-end" width={300} shadow="md" withArrow trapFocus>
        <Popover.Target>
          <ActionIcon
            variant="default"
            radius="xl"
            size={32}
            className={classes.qNo}
            aria-label={t('inbox.quick.rejectOne', { number: item.number })}
            onClick={() => quick.setRejectKey(open ? null : item.key)}
          >
            <IconX size={15} stroke={2.4} />
          </ActionIcon>
        </Popover.Target>
        <Popover.Dropdown onClick={(e) => e.stopPropagation()}>
          <Text fw={600} size="sm" mb={6}>
            {t('inbox.quick.rejectTitle', { number: item.number })}
          </Text>
          <Textarea
            size="sm"
            minRows={2}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            placeholder={t('inbox.quick.reason')}
            aria-label={t('inbox.quick.reason')}
          />
          <Group justify="flex-end" gap={8} mt="sm">
            <Button size="xs" variant="default" onClick={() => quick.setRejectKey(null)}>
              {t('app.cancel')}
            </Button>
            <Button
              size="xs"
              color="red"
              disabled={!reason.trim()}
              onClick={() => {
                quick.setRejectKey(null);
                quick.decide([item], 'reject', reason);
              }}
            >
              {t('inbox.quick.confirmReject')}
            </Button>
          </Group>
        </Popover.Dropdown>
      </Popover>
    </Group>
  );
}

/** A row just decided: what happened, and Undo until it is sent. */
export function Done({ p, onUndo }: { p: Pending; onUndo: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={classes.done} role="status">
      <span className={classes.doneIcon} data-decision={p.decision}>
        {p.decision === 'reject' ? <IconX size={14} stroke={2.6} /> : <IconCheck size={14} stroke={2.6} />}
      </span>
      <Text size="sm" fw={500}>
        {t(`inbox.quick.did.${p.decision}`, { number: p.item.number, title: p.item.title })}
      </Text>
      <Button variant="subtle" size="compact-sm" ms="auto" leftSection={<IconArrowBackUp size={16} />} onClick={onUndo}>
        {t('inbox.quick.undo')}
      </Button>
      <span className={classes.undoBar} aria-hidden style={{ animationDuration: `${UNDO_MS}ms` }} />
    </div>
  );
}

/** "3 days ago", "2 hours ago", "just now", in the reader's language. */
export function waited(ms: number, lng: string): string {
  const minutes = Math.round(ms / 60_000);
  const f = new Intl.RelativeTimeFormat(lng, { numeric: 'auto' });
  if (minutes < 60) return f.format(-Math.max(minutes, 0), 'minute');
  if (minutes < 60 * 24) return f.format(-Math.round(minutes / 60), 'hour');
  return f.format(-Math.floor(minutes / (60 * 24)), 'day');
}

/** "9 hours", "2 days", "35 minutes" in the reader's language. */
export function duration(ms: number, lng: string): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  const [n, unit] = m < 60 ? [m, 'minute'] : m < 60 * 24 ? [Math.round(m / 60), 'hour'] : [Math.round(m / 60 / 24), 'day'];
  return new Intl.NumberFormat(lng, { style: 'unit', unit, unitDisplay: 'long' }).format(n);
}
