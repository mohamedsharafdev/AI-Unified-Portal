import { useTranslation } from 'react-i18next';
import classes from './SlaRing.module.css';

/**
 * How much of a deadline is used, as a ring: blue with the share used while on time, gold with
 * the time left once near the deadline, red and full with how late once past it. Without a
 * deadline it shows a quiet empty ring with how long the item has waited.
 */
export function SlaRing({
  startedAt,
  warningAt,
  dueAt,
  openedAt,
  now,
}: {
  startedAt: string | null;
  warningAt: string | null;
  dueAt: string | null;
  openedAt: string;
  now: number;
}) {
  const { t, i18n } = useTranslation();
  if (!dueAt || !startedAt) {
    return <Ring tone="none" share={0} text={short(now - Date.parse(openedAt), i18n.language)} title={t('sla.none')} />;
  }
  const start = Date.parse(startedAt);
  const due = Date.parse(dueAt);
  const warn = warningAt ? Date.parse(warningAt) : due;
  if (now >= due) {
    const late = short(now - due, i18n.language);
    return <Ring tone="bad" share={1} text={`+${late}`} title={t('sla.late', { time: late })} />;
  }
  if (now >= warn) {
    const left = short(due - now, i18n.language);
    return <Ring tone="warn" share={(now - start) / Math.max(1, due - start)} text={left} title={t('sla.left', { time: left })} />;
  }
  const pct = Math.max(0, Math.round(((now - start) / Math.max(1, due - start)) * 100));
  return <Ring tone="ok" share={pct / 100} text={`${pct}%`} title={t('sla.used', { pct })} />;
}

function Ring({ tone, share, text, title }: { tone: 'ok' | 'warn' | 'bad' | 'none'; share: number; text: string; title: string }) {
  const c = 2 * Math.PI * 20;
  return (
    <span className={classes.ring} data-tone={tone} title={title} role="img" aria-label={title}>
      <svg viewBox="0 0 48 48" aria-hidden focusable="false">
        <circle cx="24" cy="24" r="20" className={classes.track} />
        {share > 0 && <circle cx="24" cy="24" r="20" className={classes.arc} strokeDasharray={`${Math.min(1, share) * c} ${c}`} />}
      </svg>
      <span className={classes.text} aria-hidden>
        {text}
      </span>
    </span>
  );
}

/** "45m", "9h", "2d" in the reader's language (Arabic uses its own unit letters). */
function short(ms: number, lng: string): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const ar = lng === 'ar';
  if (m < 60) return `${m}${ar ? 'د' : 'm'}`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}${ar ? 'س' : 'h'}`;
  return `${Math.floor(h / 24)}${ar ? 'ي' : 'd'}`;
}
