import { DateTime } from 'luxon';
import { z } from 'zod';

const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/);
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export const workingHoursSchema = z
  .partialRecord(z.enum(DAYS), z.array(z.tuple([hhmm, hhmm])).max(6))
  .superRefine((wh, ctx) => {
    for (const [day, ranges] of Object.entries(wh)) {
      let last = -1;
      for (const [a, b] of ranges ?? []) {
        const s = toMinutes(a);
        const e = toMinutes(b);
        if (e <= s) ctx.addIssue({ code: 'custom', path: [day], message: `${a}-${b} ends before it starts` });
        if (s < last) ctx.addIssue({ code: 'custom', path: [day], message: 'ranges overlap or are not sorted' });
        last = e;
      }
    }
    if (Object.values(wh).every((r) => !r || r.length === 0)) ctx.addIssue({ code: 'custom', message: 'calendar has no working time' });
  });
export type WorkingHours = z.infer<typeof workingHoursSchema>;

function toMinutes(s: string): number {
  const [h, m] = s.split(':').map(Number);
  return h! * 60 + m!;
}

/** Guard against calendars that would loop for years (e.g. every day a holiday). */
const MAX_DAYS = 3 * 366;

/**
 * Business-time arithmetic in a calendar's own time zone (DST-safe: working
 * hours are wall-clock times converted per day).
 */
export class BusinessCalendar {
  private readonly ranges: Map<number, [number, number][]>;

  constructor(
    readonly timezone: string,
    workingHours: WorkingHours,
    private readonly holidays: ReadonlySet<string>,
  ) {
    if (!DateTime.local().setZone(timezone).isValid) throw new Error(`Unknown time zone ${timezone}`);
    const parsed = workingHoursSchema.parse(workingHours);
    this.ranges = new Map(
      DAYS.map((d, i) => [i + 1, (parsed[d] ?? []).map(([a, b]) => [toMinutes(a), toMinutes(b)] as [number, number])]),
    );
  }

  /** Working intervals (UTC instants) of the local day containing `day`. */
  private intervals(day: DateTime): [number, number][] {
    if (this.holidays.has(day.toISODate()!)) return [];
    // Wall-clock times: set hour/minute on the local day (absolute minute offsets drift on DST days).
    const at = (m: number) =>
      m === 1440
        ? day.startOf('day').plus({ days: 1 }).toMillis()
        : day.set({ hour: Math.floor(m / 60), minute: m % 60, second: 0, millisecond: 0 }).toMillis();
    return (this.ranges.get(day.weekday) ?? []).map(([s, e]) => [at(s), at(e)]);
  }

  /** Instant reached after `seconds` of business time from `from`. */
  addBusinessSeconds(from: Date, seconds: number): Date {
    if (seconds < 0) throw new Error('seconds must be >= 0');
    let remaining = seconds * 1000;
    let cursor = from.getTime();
    let day = DateTime.fromMillis(cursor, { zone: this.timezone });
    for (let i = 0; i < MAX_DAYS; i++) {
      for (const [s, e] of this.intervals(day)) {
        if (e <= cursor) continue;
        const begin = Math.max(s, cursor);
        const available = e - begin;
        if (remaining <= available) return new Date(begin + remaining);
        remaining -= available;
        cursor = e;
      }
      day = day.plus({ days: 1 }).startOf('day');
      cursor = Math.max(cursor, day.toMillis());
    }
    throw new Error('Business calendar has no working time within three years');
  }

  /** Business seconds between two instants (0 if to <= from). */
  businessSecondsBetween(from: Date, to: Date): number {
    if (to <= from) return 0;
    const a = from.getTime();
    const b = to.getTime();
    let total = 0;
    let day = DateTime.fromMillis(a, { zone: this.timezone }).startOf('day');
    for (let i = 0; i < MAX_DAYS && day.toMillis() < b; i++) {
      for (const [s, e] of this.intervals(day)) {
        const lo = Math.max(s, a);
        const hi = Math.min(e, b);
        if (hi > lo) total += hi - lo;
      }
      day = day.plus({ days: 1 });
    }
    return Math.floor(total / 1000);
  }
}
