import { useQueries, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { FigureTile, Legend, StackBar } from '../../components/Figures';
import type { ChangeRequest, StudioApp, StudioMe } from '../../studio/api';
import { can } from '../../studio/api';
import classes from './InboxPage.module.css';

/** Whether the person builds or publishes services in the Studio (and so gets the Studio figures). */
export function useStudioMaker() {
  const { api } = useSession();
  const me = useQuery({ queryKey: ['studio', 'me'], queryFn: () => api.get<StudioMe>('/studio/me').catch(() => null), staleTime: 60_000 });
  return { known: !me.isLoading, maker: !!me.data?.grants.some((g) => g.role !== 'auditor'), me: me.data ?? undefined };
}

/**
 * The four figures for someone who builds services: what they are designing, what waits for a
 * review (theirs, or for them to publish), what came back, and how many services are live.
 */
/** The person's Studio work: their drafts, what came back, what waits for their review. */
export function useStudioWork(studioMe: StudioMe | undefined, enabled: boolean, now: number) {
  const { api, me } = useSession();
  const apps = useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps'), enabled });
  const lists = useQueries({
    queries: (apps.data ?? []).map((a) => ({
      queryKey: ['studio', 'changes', a.code],
      queryFn: () => api.get<ChangeRequest[]>(`/studio/apps/${a.code}/changes`),
    })),
  });
  const changes = lists.flatMap((q) => q.data ?? []);
  const mine = changes.filter((c) => c.createdBy === me.id);
  const designing = mine.filter((c) => c.status === 'draft');
  const back = mine.filter((c) => c.status === 'rejected');
  // A publisher reviews what others sent; a designer waits for their own.
  const toReview = changes.filter((c) => c.status === 'in_review' && c.createdBy !== me.id && can(studioMe, 'publisher', c.appCode));
  const myInReview = mine.filter((c) => c.status === 'in_review');
  const publishedMine = mine.filter((c) => c.status === 'published');
  const monthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const publishedMonth = changes.filter((c) => c.status === 'published' && c.reviewedAt && Date.parse(c.reviewedAt) >= monthStart).length;
  const live = (apps.data ?? []).reduce((s, a) => s + a.services, 0);
  return { designing, back, toReview, myInReview, publishedMine, publishedMonth, live };
}

export function StudioFigures({ me: studioMe, now }: { me?: StudioMe; now: number }) {
  const { t } = useTranslation();
  const { language } = useSession();
  const n = (x: number) => formatNumber(x, language);
  const { designing, back, toReview, myInReview, publishedMonth, live } = useStudioWork(studioMe, true, now);
  const first = toReview[0] ?? back[0];

  return (
    <div className={classes.figures} role="region" aria-label={t('home.studio.label')} tabIndex={0}>
      <FigureTile label={t('home.studio.designing')} value={n(designing.length + back.length)} to="/studio">
        <StackBar
          parts={[
            { tone: 'warn', value: back.length },
            { tone: 'brand', value: designing.length },
          ]}
        />
        <Legend
          items={[
            { tone: 'warn', text: t('home.studio.sentBack', { n: n(back.length) }) },
            { tone: 'brand', text: t('home.studio.drafts', { n: n(designing.length) }) },
          ]}
        />
      </FigureTile>
      <FigureTile label={t('home.studio.toReview')} value={n(toReview.length)} to="/studio">
        {first ? (
          <Link to={`/studio/changes/${first.id}`} className={classes.lateCallout} data-tone="warn">
            <span className={classes.lateDot} aria-hidden />
            <span className={classes.lateText}>
              <span className={classes.calloutTitle}>{toReview[0] ? t('home.studio.reviewIt') : t('home.studio.fixIt')}</span>
              <bdi>{first.title}</bdi>
            </span>
          </Link>
        ) : (
          <Legend items={[{ text: t('home.studio.nothingToReview') }]} />
        )}
      </FigureTile>
      <FigureTile label={t('home.studio.inReview')} value={n(myInReview.length)} to="/studio">
        <Legend items={[{ text: myInReview.length ? t('home.studio.waitingPublisher') : t('home.studio.noneSent') }]} />
      </FigureTile>
      <FigureTile label={t('home.studio.live')} value={n(live)} note={t('home.studio.publishedMonth', { n: n(publishedMonth) })} to="/studio">
        <Link to="/studio" className={classes.figLink}>
          {t('home.studio.open')}
        </Link>
      </FigureTile>
    </div>
  );
}
