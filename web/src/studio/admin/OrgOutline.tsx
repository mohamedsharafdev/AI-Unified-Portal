import { Badge, Button, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconBuilding, IconChevronRight, IconSearch } from '@tabler/icons-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import classes from './OrgOutline.module.css';
import { type OrgUnit, unitName } from './peopleApi';

/**
 * The organisation as an outline, top to bottom: each department one row ("code - name"),
 * its sub-departments folded under a chevron. The top two levels start open. A search
 * opens the path to every match. Mirrors itself in Arabic.
 */
export function OrgOutline({ units, hrefOf, trailOf }: { units: OrgUnit[]; hrefOf: (u: OrgUnit) => string; trailOf?: (u: OrgUnit) => ReactNode }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const { children, parentOf } = useMemo(() => {
    const ids = new Set(units.map((u) => u.id));
    const children = new Map<string | null, OrgUnit[]>();
    const parentOf = new Map<string, string | null>();
    for (const u of units) {
      const p = u.parentId && ids.has(u.parentId) ? u.parentId : null;
      parentOf.set(u.id, p);
      children.set(p, [...(children.get(p) ?? []), u]);
    }
    for (const list of children.values()) list.sort((a, b) => (a.code ?? unitName(a, lng)).localeCompare(b.code ?? unitName(b, lng), lng, { numeric: true }));
    return { children, parentOf };
  }, [units, lng]);

  const [open, setOpen] = useState<Set<string>>(() => {
    const start = new Set<string>();
    for (const r of children.get(null) ?? []) {
      start.add(r.id);
      for (const c of children.get(r.id) ?? []) start.add(c.id);
    }
    return start;
  });
  const [query, setQuery] = useState('');
  const q = query.trim().toLocaleLowerCase(lng);
  const matches = (u: OrgUnit) => !!q && [u.name, u.nameAr, u.code, u.shortCode].some((v) => v?.toLocaleLowerCase(lng).includes(q));

  // While searching: show only the matches and the departments above them, all open.
  let shown: Set<string> | null = null;
  if (q) {
    shown = new Set<string>();
    for (const u of units) if (matches(u)) for (let id: string | null = u.id; id && !shown.has(id); id = parentOf.get(id) ?? null) shown.add(id);
  }

  const withKids = units.filter((u) => (children.get(u.id)?.length ?? 0) > 0).map((u) => u.id);
  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const branch = (parent: string | null, depth: number): ReactNode => {
    const list = (children.get(parent) ?? []).filter((u) => !shown || shown.has(u.id));
    if (list.length === 0 || depth > 20) return null;
    return (
      <ul className={parent === null ? classes.tree : classes.group} aria-label={parent === null ? t('studio.departments.title') : undefined}>
        {list.map((u) => {
          const kids = (children.get(u.id)?.length ?? 0) > 0;
          const isOpen = kids && (shown ? true : open.has(u.id));
          const name = unitName(u, lng);
          return (
            <li key={u.id}>
              <div className={classes.row} style={{ paddingInlineStart: `calc(var(--mantine-spacing-xs) + ${depth * 1.5}rem)` }}>
                {kids ? (
                  <UnstyledButton
                    className={classes.toggle}
                    data-open={isOpen}
                    aria-expanded={isOpen}
                    onClick={() => toggle(u.id)}
                    disabled={!!shown}
                    aria-label={t(isOpen ? 'studio.departments.collapse' : 'studio.departments.expand', { name })}
                  >
                    <IconChevronRight size={18} className={classes.chevron} aria-hidden />
                  </UnstyledButton>
                ) : (
                  <span className={classes.spacer} aria-hidden />
                )}
                <IconBuilding size={20} stroke={1.6} className={classes.unit} aria-hidden />
                <Link to={hrefOf(u)} className={classes.link}>
                  <Text component="span" className={classes.title} fw={depth === 0 ? 600 : 500}>
                    {u.code && (
                      <>
                        <bdi className={classes.code} dir="ltr">
                          {u.code}
                        </bdi>
                        <span aria-hidden>-</span>
                      </>
                    )}
                    <bdi className={`${classes.name} ${matches(u) ? classes.match : ''}`}>{name}</bdi>
                  </Text>
                  <Text component="span" size="sm" c="var(--app-text-muted)" lineClamp={1}>
                    <bdi>{u.headName ? t('studio.departments.headIs', { name: u.headName }) : t('studio.departments.noHead')}</bdi>
                    {' · '}
                    {t('studio.departments.members', { count: u.members })}
                    {kids && (
                      <>
                        {' · '}
                        {t('studio.departments.subUnits', { count: children.get(u.id)?.length ?? 0 })}
                      </>
                    )}
                  </Text>
                </Link>
                {trailOf && <span className={classes.trail}>{trailOf(u)}</span>}
              </div>
              {isOpen && branch(u.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <>
      <div className={classes.tools}>
        <TextInput
          size="sm"
          leftSection={<IconSearch size={16} aria-hidden />}
          placeholder={t('studio.departments.find')}
          aria-label={t('studio.departments.find')}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          style={{ flex: '1 1 14rem', maxWidth: '24rem' }}
        />
        {!shown && withKids.length > 0 && (
          <>
            <Button size="compact-sm" variant="subtle" onClick={() => setOpen(new Set(withKids))}>
              {t('studio.departments.expandAll')}
            </Button>
            <Button size="compact-sm" variant="subtle" onClick={() => setOpen(new Set())}>
              {t('studio.departments.collapseAll')}
            </Button>
          </>
        )}
        {shown && shown.size === 0 && (
          <Badge variant="light" color="gray">
            {t('studio.departments.noMatch')}
          </Badge>
        )}
      </div>
      {branch(null, 0)}
    </>
  );
}
