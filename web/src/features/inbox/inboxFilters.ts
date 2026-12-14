import { useLocalStorage } from '@mantine/hooks';
import { useSearchParams } from 'react-router';
import { type Urgency, urgencyOf } from './InboxFigures';
import type { Item } from './quick';

/**
 * The inbox's filters and order, all in the address (so a filtered list can be shared or
 * saved as a view): deadline, priority, stage, who asked, when it arrived, and the order.
 */
export type Since = 'today' | '7d' | '30d';
export type Sort = 'urgent' | 'oldest' | 'newest' | 'priority';

export interface InboxFilter {
  due: Urgency | null;
  priorities: number[];
  stage: string | null;
  from: string | null;
  since: Since | null;
  sort: Sort;
}

const DUES: Urgency[] = ['overdue', 'near', 'onTime'];
const SINCES: Since[] = ['today', '7d', '30d'];
const SORTS: Sort[] = ['urgent', 'oldest', 'newest', 'priority'];
/** The address keys the filters own (a saved view keeps these only). */
export const FILTER_KEYS = ['due', 'pri', 'stage', 'from', 'since', 'sort', 'q'] as const;

const pick = <T extends string>(v: string | null, of: readonly T[]): T | null => (v && (of as readonly string[]).includes(v) ? (v as T) : null);

export function readFilter(p: URLSearchParams): InboxFilter {
  return {
    due: pick(p.get('due'), DUES),
    priorities: (p.get('pri') ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 5),
    stage: p.get('stage') || null,
    from: p.get('from') || null,
    since: pick(p.get('since'), SINCES),
    sort: pick(p.get('sort'), SORTS) ?? 'urgent',
  };
}

/** How many filters narrow the list (the order is not one). */
export const activeCount = (f: InboxFilter) => [f.due, f.priorities.length > 0, f.stage, f.from, f.since].filter(Boolean).length;

const DAY = 86_400_000;
export function sinceStart(s: Since, now: number) {
  if (s === 'today') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  return now - (s === '7d' ? 7 : 30) * DAY;
}

export function matches(i: Item, f: InboxFilter, now: number) {
  if (f.due && (i.sla ? urgencyOf(i.sla, now) : 'onTime') !== f.due) return false;
  if (f.priorities.length && !f.priorities.includes(i.priority ?? 4)) return false;
  if (f.stage && i.ask !== f.stage) return false;
  if (f.from && i.requestedBy !== f.from) return false;
  if (f.since && Date.parse(i.at) < sinceStart(f.since, now)) return false;
  return true;
}

/** Items in the chosen order; "urgent" keeps the list's own order (deadline bands). */
export function ordered(items: Item[], sort: Sort) {
  if (sort === 'urgent') return items;
  const list = [...items];
  if (sort === 'oldest') return list.sort((a, b) => a.at.localeCompare(b.at));
  if (sort === 'newest') return list.sort((a, b) => b.at.localeCompare(a.at));
  return list.sort((a, b) => (a.priority ?? 4) - (b.priority ?? 4) || a.at.localeCompare(b.at));
}

/** Reads and writes the filters in the address. */
export function useInboxFilter() {
  const [params, setParams] = useSearchParams();
  const filter = readFilter(params);
  const set = (patch: Partial<Record<(typeof FILTER_KEYS)[number], string | null>>) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        for (const [k, v] of Object.entries(patch)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        return next;
      },
      { replace: true },
    );
  const clear = () => set(Object.fromEntries(FILTER_KEYS.filter((k) => k !== 'q').map((k) => [k, null])));
  return { filter, params, set, clear };
}

export interface SavedView {
  name: string;
  /** The filter part of the address, e.g. "due=overdue&pri=1,2". */
  query: string;
}

/** Views kept on this device, by name. */
export function useSavedViews() {
  return useLocalStorage<SavedView[]>({ key: 'portal.inbox.views', defaultValue: [] });
}

export const viewQuery = (p: URLSearchParams) => {
  const out = new URLSearchParams();
  for (const k of FILTER_KEYS) {
    const v = p.get(k);
    if (v) out.set(k, v);
  }
  return out.toString();
};
