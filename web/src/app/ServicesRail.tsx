import { ActionIcon, Tooltip } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconChevronLeft, IconChevronRight, IconLayoutGrid, IconLayoutSidebarRightCollapse, IconLayoutSidebarRightExpand } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { CatalogItem, PopularService } from '../api/types';
import { serviceIcon } from '../features/home/serviceIcon';
import { useSession } from './session';
import classes from './ServicesRail.module.css';

/** The user's choice of names or icons only for the quick services rail, kept on this device. */
const FOLD_KEY = 'portal.servicesRail';
/** Put away altogether (more room for a request or a memo being approved), kept on this device. */
const HIDE_KEY = 'portal.servicesRail.hidden';

/**
 * Quick services: a second floating rail on the reading-end side (right in English, left in
 * Arabic) with every service you may request, the ones used most first. It scrolls with the
 * mouse wheel on its own, grouped by category (each category's heading stays pinned while its
 * services pass under it); the full Service Portal stays pinned at its top.
 * Very wide screens show icon and name in a row; wide ones a narrow icon column with tooltips;
 * smaller ones none (the top bar's Service Portal button does this job there).
 */
export function ServicesRail() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const services = useQuery({ queryKey: ['catalog', language], queryFn: () => api.get<CatalogItem[]>('/catalog/services') });
  const popular = useQuery({ queryKey: ['catalog', 'popular', language], queryFn: () => api.get<PopularService[]>('/catalog/services/popular') });
  const roomy = useMediaQuery('(min-width: 90em)');
  // On very wide screens the rail can show names or fold to icons. The choice is the user's and
  // stays the same from page to page (folded at first), so the page never changes width on its own.
  const [folded, setFoldedState] = useState(() => localStorage.getItem(FOLD_KEY) !== 'open');
  const setFolded = (f: boolean) => {
    localStorage.setItem(FOLD_KEY, f ? 'folded' : 'open');
    setFoldedState(f);
  };
  const [hidden, setHiddenState] = useState(() => localStorage.getItem(HIDE_KEY) === '1');
  const setHidden = (h: boolean) => {
    if (h) localStorage.setItem(HIDE_KEY, '1');
    else localStorage.removeItem(HIDE_KEY);
    setHiddenState(h);
  };
  const compact = !roomy || folded;
  // Before paint, so the page does not render a frame at the other width.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (hidden) root.dataset.srail = 'hidden';
    else if (folded) root.dataset.srail = 'folded';
    else delete root.dataset.srail;
    return () => {
      delete root.dataset.srail;
    };
  }, [folded, hidden]);
  const groups = useMemo(() => {
    const rank = new Map((popular.data ?? []).map((p, i) => [p.code, i]));
    const byCategory = new Map<string, CatalogItem[]>();
    for (const s of services.data ?? []) byCategory.set(s.category, [...(byCategory.get(s.category) ?? []), s]);
    return [...byCategory.entries()]
      .sort(([a], [b]) => a.localeCompare(b, language))
      .map(([category, items]) => ({
        category,
        items: items.sort((a, b) => (rank.get(a.code) ?? 99) - (rank.get(b.code) ?? 99) || a.name.localeCompare(b.name, language)),
      }));
  }, [services.data, popular.data, language]);
  if (!services.data?.length) return null;
  const side = language === 'ar' ? 'right' : 'left';
  // RTL mirrors the sidebar icons: the rail sits on the left in Arabic.
  const flip = language === 'ar' ? { transform: 'scaleX(-1)' } : undefined;
  if (hidden)
    return (
      <nav aria-label={t('servicesRail.label')} className={classes.tab}>
        <Tooltip label={t('servicesRail.show')} position={side} withArrow>
          <ActionIcon variant="default" radius="xl" size={44} onClick={() => setHidden(false)} aria-label={t('servicesRail.show')} aria-expanded={false}>
            <IconLayoutSidebarRightExpand size={20} style={flip} />
          </ActionIcon>
        </Tooltip>
      </nav>
    );

  return (
    <nav aria-label={t('servicesRail.label')} className={classes.rail} data-compact={compact || undefined}>
      <div className={classes.top}>
        <Link to="/services" className={classes.all} data-active={location.pathname === '/services' || undefined}>
          <span className={classes.allIcon} aria-hidden>
            <IconLayoutGrid size={20} stroke={1.8} />
          </span>
          <span className={classes.label}>{t('servicesRail.all')}</span>
        </Link>
        {roomy && (
          <Tooltip label={folded ? t('servicesRail.unfold') : t('servicesRail.fold')} position={language === 'ar' ? 'right' : 'left'} withArrow>
            <ActionIcon
              variant="subtle"
              color="gray"
              radius="md"
              size={34}
              className={classes.fold}
              onClick={() => setFolded(!folded)}
              aria-label={folded ? t('servicesRail.unfold') : t('servicesRail.fold')}
              aria-expanded={!folded}
            >
              {folded ? <IconChevronLeft size={18} /> : <IconChevronRight size={18} />}
            </ActionIcon>
          </Tooltip>
        )}
        <Tooltip label={t('servicesRail.hide')} position={side} withArrow>
          <ActionIcon
            variant="subtle"
            color="gray"
            radius="md"
            size={34}
            className={classes.fold}
            onClick={() => setHidden(true)}
            aria-label={t('servicesRail.hide')}
            aria-expanded
          >
            <IconLayoutSidebarRightCollapse size={18} style={flip} />
          </ActionIcon>
        </Tooltip>
      </div>
      <div className={classes.list}>
        {groups.map((g) => (
          <section key={g.category} className={classes.group} aria-label={g.category}>
            <h2 className={classes.category}>
              <bdi>{g.category}</bdi>
            </h2>
            {g.items.map((s) => {
              const on = location.pathname === `/services/${s.code}`;
              return (
                <Tooltip key={s.code} label={s.name} position={language === 'ar' ? 'right' : 'left'} openDelay={350} withArrow disabled={!compact}>
                  <Link to={`/services/${s.code}`} className={classes.item} data-active={on || undefined} aria-current={on ? 'page' : undefined}>
                    <span className={classes.icon} aria-hidden>
                      {serviceIcon(`${s.code} ${s.category} ${(s.keywords ?? []).join(' ')}`)}
                    </span>
                    <span className={classes.label}>
                      <bdi>{s.name}</bdi>
                    </span>
                  </Link>
                </Tooltip>
              );
            })}
          </section>
        ))}
      </div>
    </nav>
  );
}
