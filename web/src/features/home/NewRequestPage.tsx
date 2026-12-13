import { Card, Kbd, Text, TextInput, Title, VisuallyHidden } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type TFunction } from 'i18next';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PopularService } from '../../api/types';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import classes from './NewRequestPage.module.css';
import { CompletedCard } from './RequestCards';
import { ServiceCatalog } from './ServiceCatalog';
import { serviceIcon } from './serviceIcon';

/**
 * Service Portal (the button in the header): one search over every service, the five services the
 * organisation requests most (with what the numbers say about each), then every service by
 * area. Usage is counted by the database (counts only, never whose requests).
 */
export function NewRequestPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const popular = useQuery({
    queryKey: ['catalog', 'popular', language],
    queryFn: () => api.get<PopularService[]>('/catalog/services/popular'),
    // Home reads the same list; refresh it here so a request just sent counts.
    refetchOnMount: 'always',
  });
  const top = popular.data ?? [];
  const max = Math.max(1, ...top.map((s) => s.recent));

  // "/" anywhere on the page (outside a field) jumps to the search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <Title order={1} mb="md">
        {t('newRequest.title')}
      </Title>
      <TextInput
        ref={search}
        type="search"
        size="lg"
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        placeholder={t('newRequest.searchPlaceholder')}
        aria-label={t('home.searchServices')}
        leftSection={<IconSearch size={20} />}
        rightSection={
          query ? undefined : (
            <Kbd size="sm" className={classes.slash}>
              /
            </Kbd>
          )
        }
        className={classes.search}
      />
      {top.length > 0 && !query.trim() && (
        <section aria-labelledby="popular-title" className={classes.popular}>
          <div className={classes.sectionHead}>
            <Title order={2} id="popular-title" size="h3">
              {t('newRequest.popular')}
            </Title>
            <Text size="sm" c="var(--app-text-muted)">
              {t('newRequest.popularHint')}
            </Text>
          </div>
          <ol className={classes.list} style={{ '--popular-rest': Math.max(1, top.length - 1) } as CSSProperties}>
            {top.map((s, i) => (
              <li key={s.code}>
                <PopularCard s={s} rank={i + 1} share={s.recent / max} lng={language} />
              </li>
            ))}
          </ol>
        </section>
      )}
      {!query.trim() && (
        <div className={classes.completed}>
          <CompletedCard rows={3} id="services-completed" />
        </div>
      )}
      <ServiceCatalog title={top.length > 0 ? t('newRequest.all') : t('home.services')} query={query} />
    </>
  );
}

function PopularCard({ s, rank, share, lng }: { s: PopularService; rank: number; share: number; lng: string }) {
  const { t } = useTranslation();
  const change = s.previous > 0 ? Math.round(((s.recent - s.previous) / s.previous) * 100) : null;
  const facts = [t('newRequest.requestsShort', { count: s.recent, n: formatNumber(s.recent, lng) }), s.medianHours !== null && duration(s.medianHours, t)]
    .filter(Boolean)
    .join(' · ');
  return (
    <Card component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.card} padding="lg" data-lead={rank === 1 || undefined}>
      <span className={classes.top}>
        <span className={classes.icon} aria-hidden>
          {serviceIcon(`${s.code} ${s.category} ${(s.keywords ?? []).join(' ')}`)}
        </span>
        <span className={classes.rank} aria-hidden>
          {rank}
        </span>
      </span>
      <Text fw={700} className={classes.name}>
        <VisuallyHidden>{t('newRequest.rank', { n: rank })}: </VisuallyHidden>
        <bdi>{s.name}</bdi>
      </Text>
      <Text size="sm" className={classes.facts}>
        {facts}
      </Text>
      <span className={classes.share} aria-hidden>
        <i style={{ inlineSize: `${Math.max(4, share * 100)}%` }} />
      </span>
      <Text size="sm" className={classes.trendLine}>
        {change !== null && change !== 0 ? (
          <span className={classes.trend} data-up={change > 0 || undefined}>
            {change > 0 ? '+' : '−'}
            {formatNumber(Math.abs(change), lng)}%
          </span>
        ) : null}
        <span className={classes.trendText}>
          {[
            change === null ? t('newRequest.new') : change === 0 ? t('newRequest.same') : t('newRequest.vsLast'),
            s.mine > 0 && t('newRequest.mine', { count: s.mine }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </Text>
      {rank === 1 && (
        <span className={classes.start} aria-hidden>
          {t('newRequest.start')}
        </span>
      )}
    </Card>
  );
}

/** "3 hours", "2 days": rounded to what a person plans with. */
function duration(hours: number, t: TFunction): string {
  if (hours < 1) return t('newRequest.lessThanHour');
  if (hours < 36) return t('newRequest.hours', { count: Math.round(hours) });
  return t('newRequest.days', { count: Math.round(hours / 24) });
}
