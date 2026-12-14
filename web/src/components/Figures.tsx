import { Card, Text, UnstyledButton } from '@mantine/core';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import classes from './Figures.module.css';

/*
 * Small figures for tiles: a stacked bar, a meter with a goal mark, a week of columns, and a
 * legend. Colours come from three tones only (bad, warn, brand), so every module's figures
 * read the same way: red is late, gold needs attention, blue is fine.
 */

export type Tone = 'bad' | 'warn' | 'brand' | 'muted';

/**
 * One figure in a tile: a label, a big number (with a quiet note beside it) and a picture below.
 * The whole tile opens `to`, or runs `onPick` (a filter, say) with `active` marking the picked
 * one. Links and buttons inside the tile stay their own targets above it.
 */
export function FigureTile({
  label,
  value,
  note,
  to,
  onPick,
  active,
  actionLabel,
  tone,
  children,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  to?: string;
  onPick?: () => void;
  active?: boolean;
  /** What the tile does, for screen readers ("Show the overdue ones"); defaults to the label. */
  actionLabel?: string;
  /** bad: the figure itself is a warning (overdue work). */
  tone?: 'bad';
  children?: ReactNode;
}) {
  const body = (
    <>
      <Text component="span" className={classes.label}>
        {label}
      </Text>
      <Text component="span" className={classes.value} data-tone={tone}>
        {value}
        {note !== undefined && <span className={classes.note}>{note}</span>}
      </Text>
      {children}
    </>
  );
  const action = actionLabel ?? label;
  return (
    <Card className={classes.tile} data-link={to || onPick ? '' : undefined} data-active={active || undefined}>
      {to ? (
        <Link to={to} className={classes.cover} aria-label={action} />
      ) : onPick ? (
        <UnstyledButton className={classes.cover} onClick={onPick} aria-label={action} aria-pressed={active ?? false} />
      ) : null}
      {body}
    </Card>
  );
}

/** Parts of a whole side by side; an empty whole shows an empty track. */
export function StackBar({ parts }: { parts: { tone: Tone; value: number }[] }) {
  return (
    <span className={classes.stack} aria-hidden>
      {parts
        .filter((p) => p.value > 0)
        .map((p) => (
          <i key={p.tone} data-tone={p.tone} style={{ flexGrow: p.value }} />
        ))}
    </span>
  );
}

/** A share from 0 to 100 with an optional goal mark. */
export function Meter({ percent, goal }: { percent: number; goal?: number }) {
  return (
    <span className={classes.meter} aria-hidden>
      <i style={{ inlineSize: `${Math.max(0, Math.min(100, percent))}%` }} data-below={goal !== undefined && percent < goal ? '' : undefined} />
      {goal !== undefined && <b style={{ insetInlineStart: `${goal}%` }} />}
    </span>
  );
}

/** A short run of columns (the last one highlighted), scaled to the largest. */
export function Columns({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  return (
    <span className={classes.cols} aria-hidden>
      {values.map((v, i) => (
        <i key={i} data-last={i === values.length - 1 ? '' : undefined} style={{ blockSize: `${Math.max(6, (v / max) * 100)}%` }} />
      ))}
    </span>
  );
}

/**
 * Keys under a figure. An entry without a tone is plain text (for scale ends such as "0%" and
 * "Goal 90%"); an entry with `onPick` is a button of its own (filter by that part).
 */
export function Legend({ items, spread }: { items: { tone?: Tone; text: string; onPick?: () => void; active?: boolean; label?: string }[]; spread?: boolean }) {
  return (
    <span className={classes.legend} data-spread={spread ? '' : undefined}>
      {items.map((x) =>
        x.onPick ? (
          <UnstyledButton
            key={x.text}
            className={classes.legendPick}
            onClick={x.onPick}
            aria-pressed={x.active ?? false}
            aria-label={x.label}
            data-active={x.active || undefined}
          >
            {x.tone && <i data-tone={x.tone} aria-hidden />}
            {x.text}
          </UnstyledButton>
        ) : (
          <span key={x.text}>
            {x.tone && <i data-tone={x.tone} aria-hidden />}
            {x.text}
          </span>
        ),
      )}
    </span>
  );
}
