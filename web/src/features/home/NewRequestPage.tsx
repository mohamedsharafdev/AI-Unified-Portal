import { Card, SimpleGrid, Text, Title, VisuallyHidden } from '@mantine/core';
import { IconTrendingDown, IconTrendingUp } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PopularService } from '../../api/types';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { PageHeader } from '../../components/PageHeader';
import classes from './NewRequestPage.module.css';
import { ServiceCatalog } from './ServiceCatalog';
import { serviceIcon } from './serviceIcon';

/**
 * New request (the + in the header): the five services the organisation requests most, with
 * what the numbers say about each, then every other service. Usage is counted by the
 * database (counts only, never whose requests), so nothing here costs an AI call.
 */
export function NewRequestPage() {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const popular = useQuery({
    queryKey: ['catalog', 'popular', language],
    queryFn: () => api.get<PopularService[]>('/catalog/services/popular'),
    // Home reads the same list; refresh it here so a request just sent counts.
    refetchOnMount: 'always',
  });
  const top = popular.data ?? [];

  return (
    <>
      <PageHeader title={t('newRequest.title')} subtitle={t('newRequest.hint')} />
      {top.length > 0 && (
        <section aria-labelledby="popular-title" className={classes.popular}>
          <Title order={2} id="popular-title">
            {t('newRequest.popular')}
          </Title>
          <Text size="sm" c="var(--app-text-muted)" mb="md">
            {t('newRequest.popularHint')}
          </Text>
          <SimpleGrid component="ol" cols={{ base: 1, xs: 2, md: 3, xl: 5 }} spacing="md" className={classes.list}>
            {top.map((s, i) => (
              <li key={s.code}>
                <PopularCard s={s} rank={i + 1} lng={language} />
              </li>
            ))}
          </SimpleGrid>
        </section>
      )}
      <ServiceCatalog title={top.length > 0 ? t('newRequest.all') : t('home.services')} />
    </>
  );
}

function PopularCard({ s, rank, lng }: { s: PopularService; rank: number; lng: string }) {
  const { t } = useTranslation();
  const change = s.previous > 0 ? Math.round(((s.recent - s.previous) / s.previous) * 100) : null;
  return (
    <Card component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.card} padding="lg">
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
      <Text size="xs" c="var(--app-text-muted)" mb="sm">
        {s.category}
      </Text>
      <span className={classes.figure}>
        <span className={classes.value}>{formatNumber(s.recent, lng)}</span>
        <Text span size="sm" c="var(--app-text-muted)">
          {t('newRequest.requests', { count: s.recent })}
        </Text>
      </span>
      <span className={classes.facts}>
        {change !== null && change !== 0 && (
          <span className={classes.trend} data-up={change > 0 || undefined}>
            {change > 0 ? <IconTrendingUp size={14} aria-hidden /> : <IconTrendingDown size={14} aria-hidden />}
            {t(change > 0 ? 'newRequest.up' : 'newRequest.down', { n: formatNumber(Math.abs(change), lng) })}
          </span>
        )}
        {s.medianHours !== null && <span>{t('newRequest.usually', { time: duration(s.medianHours, t) })}</span>}
        {s.mine > 0 && <span>{t('newRequest.mine', { count: s.mine })}</span>}
      </span>
    </Card>
  );
}

/** "3 hours", "2 days": rounded to what a person plans with. */
function duration(hours: number, t: TFunction): string {
  if (hours < 1) return t('newRequest.lessThanHour');
  if (hours < 36) return t('newRequest.hours', { count: Math.round(hours) });
  return t('newRequest.days', { count: Math.round(hours / 24) });
}
