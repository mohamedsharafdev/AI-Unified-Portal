import { ActionIcon, Tooltip } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconChevronLeft, IconChevronRight, IconLayoutGrid } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import type { CatalogItem, PopularService } from '../api/types';
import { serviceIcon } from '../features/home/serviceIcon';
import { useSession } from './session';
import classes from './ServicesRail.module.css';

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
  const location = useLocation();
  const services = useQuery({ queryKey: ['catalog', language], queryFn: () => api.get<CatalogItem[]>('/catalog/services') });
  const popular = useQuery({ queryKey: ['catalog', 'popular', language], queryFn: () => api.get<PopularService[]>('/catalog/services/popular') });
  const roomy = useMediaQuery('(min-width: 90em)');
  // On very wide screens the rail opens with names on the home page only; every other page starts
  // folded to icons so the page has room. The arrow opens or folds it until the next page.
  const path = location.pathname;
  const isHome = path === '/' || path === '/tasks/inbox';
  const [folded, setFolded] = useState(!isHome);
  const [seenPath, setSeenPath] = useState(path);
  if (seenPath !== path) {
    setSeenPath(path);
    setFolded(!isHome);
  }
  const compact = !roomy || folded;
  useEffect(() => {
    const root = document.documentElement;
    if (folded) root.dataset.srail = 'folded';
    else delete root.dataset.srail;
    return () => {
      delete root.dataset.srail;
    };
  }, [folded]);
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
