import { Text } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import classes from './LinkList.module.css';

export interface LinkRow {
  key: string;
  href: string;
  title: ReactNode;
  /** Second line; an array is joined with " · ", each part isolated (names in another script stay in order). */
  meta?: ReactNode | (string | null | undefined | false)[];
  /** Badges at the end of the row (status, counts). */
  trail?: ReactNode;
  /** Indent for trees (departments). */
  depth?: number;
}

/** A list of records as tappable rows: title, one muted line, badges at the end. */
export function LinkList({ rows, label }: { rows: LinkRow[]; label: string }) {
  return (
    <ul className={classes.list} aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <Link
            to={r.href}
            className={classes.row}
            style={r.depth ? { paddingInlineStart: `calc(var(--mantine-spacing-md) + ${r.depth * 1.25}rem)` } : undefined}
          >
            <span className={classes.text}>
              <Text fw={500} lineClamp={1} component="span" display="block">
                <bdi>{r.title}</bdi>
              </Text>
              {r.meta && (
                <Text size="sm" c="var(--app-text-muted)" lineClamp={1} component="span" display="block">
                  {Array.isArray(r.meta)
                    ? r.meta
                        .filter((m): m is string => !!m)
                        .map((m, i) => (
                          <span key={i}>
                            {i > 0 && ' · '}
                            <bdi>{m}</bdi>
                          </span>
                        ))
                    : r.meta}
                </Text>
              )}
            </span>
            {r.trail && <span className={classes.trail}>{r.trail}</span>}
            <IconChevronRight size={18} className={classes.arrow} aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}
