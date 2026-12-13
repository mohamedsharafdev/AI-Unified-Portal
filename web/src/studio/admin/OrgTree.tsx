import { UnstyledButton, VisuallyHidden } from '@mantine/core';
import { IconUsers } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatNumber } from '../../app/format';
import { PersonAvatar } from '../../components/PersonAvatar';
import classes from './OrgTree.module.css';
import { type OrgUnit, unitName } from './peopleApi';

/**
 * The organisation drawn as a tree: each department a card under its parent, joined by
 * lines. Reads right to left in Arabic. Wide trees scroll sideways inside the frame.
 */
export function OrgTree({ units, hrefOf }: { units: OrgUnit[]; hrefOf: (u: OrgUnit) => string }) {
  const { t, i18n } = useTranslation();
  const frame = useRef<HTMLDivElement>(null);
  // A tree wider than the frame opens with the top of the organisation in the middle.
  useEffect(() => {
    const f = frame.current;
    const root = f?.querySelector<HTMLElement>('[data-root]');
    if (!f || !root || f.scrollWidth <= f.clientWidth) return;
    const fr = f.getBoundingClientRect();
    const rr = root.getBoundingClientRect();
    f.scrollLeft += rr.left + rr.width / 2 - (fr.left + fr.width / 2);
  }, [units.length, i18n.language]);
  const ids = new Set(units.map((u) => u.id));
  const children = new Map<string | null, OrgUnit[]>();
  for (const u of units) {
    const p = u.parentId && ids.has(u.parentId) ? u.parentId : null;
    children.set(p, [...(children.get(p) ?? []), u]);
  }
  const sorted = (p: string | null) =>
    (children.get(p) ?? []).sort((a, b) => unitName(a, i18n.language).localeCompare(unitName(b, i18n.language), i18n.language));
  const branch = (parent: string | null, depth: number) => {
    const list = sorted(parent);
    if (list.length === 0 || depth > 20) return null;
    return (
      <ul className={classes.level}>
        {list.map((u) => (
          <li key={u.id} className={classes.item}>
            <UnstyledButton component={Link} to={hrefOf(u)} className={classes.node} data-root={depth === 0 || undefined}>
              <span className={classes.head}>
                <span className={classes.name}>{unitName(u, i18n.language)}</span>
                {u.shortCode && <span className={classes.short}>{u.shortCode}</span>}
              </span>
              {u.code && (
                <span className={classes.code}>
                  {t('studio.departments.code')} <bdi className={classes.mono}>{u.code}</bdi>
                </span>
              )}
              <span className={classes.foot}>
                {u.headName ? (
                  <span className={classes.person}>
                    <PersonAvatar userId={u.headUserId} name={u.headName} size={22} radius="xl" />
                    <span className={classes.personName}>
                      {/* Read out as "Head: name", as in the list view. */}
                      <VisuallyHidden>{t('studio.departments.headIs', { name: '' }).trim()}</VisuallyHidden> {u.headName}
                    </span>
                  </span>
                ) : (
                  <span className={classes.noHead}>{t('studio.departments.noHead')}</span>
                )}
                <span className={classes.count} title={t('studio.departments.members', { count: u.members })}>
                  <IconUsers size={14} aria-hidden />
                  {formatNumber(u.members, i18n.language)}
                </span>
              </span>
            </UnstyledButton>
            {branch(u.id, depth + 1)}
          </li>
        ))}
      </ul>
    );
  };
  return (
    <div ref={frame} className={classes.frame} role="group" aria-label={t('studio.departments.title')}>
      <div className={classes.canvas}>{branch(null, 0)}</div>
    </div>
  );
}
