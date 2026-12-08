import { describe, expect, it } from 'vitest';
import { BusinessCalendar } from '../../src/platform/sla/business-time';

// Sunday-Thursday 08:00-16:00, Riyadh (UTC+3, no DST).
const gulf = new BusinessCalendar(
  'Asia/Riyadh',
  { sun: [['08:00', '16:00']], mon: [['08:00', '16:00']], tue: [['08:00', '16:00']], wed: [['08:00', '16:00']], thu: [['08:00', '16:00']] },
  new Set(['2026-12-02']),
);
const h = 3600;

describe('business time', () => {
  it('adds within the same day', () => {
    // Sun 2026-12-06 09:00 local = 06:00Z
    expect(gulf.addBusinessSeconds(new Date('2026-12-06T06:00:00Z'), 2 * h).toISOString()).toBe('2026-12-06T08:00:00.000Z');
  });

  it('rolls over the end of day and the weekend', () => {
    // Thu 2026-12-10 15:00 local (12:00Z) + 2h -> 1h Thu, then Sun 08:00 + 1h = Sun 09:00 local (06:00Z)
    expect(gulf.addBusinessSeconds(new Date('2026-12-10T12:00:00Z'), 2 * h).toISOString()).toBe('2026-12-13T06:00:00.000Z');
  });

  it('starts at the next opening when created out of hours', () => {
    // Fri 2026-12-11 (weekend) -> Sun 08:00 local + 1h
    expect(gulf.addBusinessSeconds(new Date('2026-12-11T10:00:00Z'), h).toISOString()).toBe('2026-12-13T06:00:00.000Z');
  });

  it('skips holidays', () => {
    // Tue 2026-12-01 15:00 local + 2h: 1h Tue, Wed is a holiday, 1h Thu -> Thu 09:00 local (06:00Z)
    expect(gulf.addBusinessSeconds(new Date('2026-12-01T12:00:00Z'), 2 * h).toISOString()).toBe('2026-12-03T06:00:00.000Z');
  });

  it('counts business seconds between instants', () => {
    expect(gulf.businessSecondsBetween(new Date('2026-12-10T12:00:00Z'), new Date('2026-12-13T06:00:00Z'))).toBe(2 * h);
    expect(gulf.businessSecondsBetween(new Date('2026-12-11T00:00:00Z'), new Date('2026-12-12T23:00:00Z'))).toBe(0);
  });

  it('handles daylight saving (wall-clock hours)', () => {
    const london = new BusinessCalendar('Europe/London', { sun: [['09:00', '17:00']], mon: [['09:00', '17:00']] }, new Set());
    // 2026-03-29 is the spring-forward Sunday; 09:00 BST = 08:00Z. Start Sun 16:00 BST (15:00Z) + 2h -> Mon 10:00 BST (09:00Z).
    expect(london.addBusinessSeconds(new Date('2026-03-29T15:00:00Z'), 2 * h).toISOString()).toBe('2026-03-30T09:00:00.000Z');
  });

  it('rejects invalid calendars', () => {
    expect(() => new BusinessCalendar('Mars/Base', { mon: [['08:00', '16:00']] }, new Set())).toThrow(/time zone/);
    expect(() => new BusinessCalendar('UTC', { mon: [['16:00', '08:00']] }, new Set())).toThrow();
    expect(() => new BusinessCalendar('UTC', {}, new Set())).toThrow(/no working time/);
  });
});
