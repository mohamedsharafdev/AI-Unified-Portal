import { Center, Loader, Text, Title, UnstyledButton } from '@mantine/core';
import { IconRosetteDiscountCheck, IconShieldX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDate, formatDateTime } from '../../app/format';
import classes from './VerifyPage.module.css';

interface Verification {
  referenceNo: string;
  from: { name: string | null; nameAr: string | null };
  documentDate: string;
  sentAt: string | null;
  subject: string | null;
  approvers: { name: string; at: string }[];
  state: string;
}

/**
 * Public page behind the QR code on a sent memo: anyone holding a printed copy checks that it is
 * genuine. No sign-in; it shows the memo's outline only (never the body).
 */
export function VerifyPage({ code }: { code: string }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const q = useQuery({
    queryKey: ['cts', 'verify', code],
    queryFn: async () => {
      const r = await fetch(`/api/v1/cts/verify/${encodeURIComponent(code)}`, { headers: { accept: 'application/json' } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(String(r.status));
      return (await r.json()) as Verification;
    },
    retry: 1,
  });
  const switchTo = lng === 'ar' ? 'en' : 'ar';
  const v = q.data;
  return (
    <main className={classes.page}>
      <div className={classes.card}>
        <div className={classes.top}>
          <img src="/brand-mark.png" alt="" className={classes.mark} />
          <UnstyledButton className={classes.lang} onClick={() => void i18n.changeLanguage(switchTo)} lang={switchTo}>
            {switchTo === 'ar' ? 'العربية' : 'English'}
          </UnstyledButton>
        </div>
        {q.isLoading ? (
          <Center mih={220}>
            <Loader />
          </Center>
        ) : v ? (
          <>
            <div className={classes.verdict} data-ok>
              <IconRosetteDiscountCheck size={40} aria-hidden />
              <div>
                <Title order={1} size="h3">
                  {t('cts.verify.genuine')}
                </Title>
                <Text size="sm" c="var(--app-text-muted)">
                  {t('cts.verify.genuineHint')}
                </Text>
              </div>
            </div>
            <div className={classes.reference} data-ltr-number>
              {v.referenceNo}
            </div>
            <dl className={classes.facts}>
              {v.subject && (
                <div className={classes.wide}>
                  <dt>{t('cts.details.subject')}</dt>
                  <dd>
                    <bdi>{v.subject}</bdi>
                  </dd>
                </div>
              )}
              <div>
                <dt>{t('cts.details.from')}</dt>
                <dd>{(lng === 'ar' && v.from.nameAr) || v.from.name}</dd>
              </div>
              <div>
                <dt>{t('cts.details.date')}</dt>
                <dd>{formatDate(v.documentDate, lng)}</dd>
              </div>
              {v.sentAt && (
                <div>
                  <dt>{t('cts.verify.sentAt')}</dt>
                  <dd>{formatDateTime(v.sentAt, lng)}</dd>
                </div>
              )}
              <div>
                <dt>{t('cts.verify.status')}</dt>
                <dd>{t(`cts.state.${v.state}`)}</dd>
              </div>
            </dl>
            {v.approvers.length > 0 && (
              <section>
                <Text fw={600} size="sm" mb={6}>
                  {t('cts.verify.approvedBy')}
                </Text>
                <ol className={classes.approvers}>
                  {v.approvers.map((a, i) => (
                    <li key={i}>
                      <bdi>{a.name}</bdi>
                      <span>{formatDateTime(a.at, lng)}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {!v.subject && (
              <Text size="xs" c="var(--app-text-muted)">
                {t('cts.verify.private')}
              </Text>
            )}
          </>
        ) : (
          <div className={classes.verdict} data-bad>
            <IconShieldX size={40} aria-hidden />
            <div>
              <Title order={1} size="h3">
                {q.isError ? t('cts.verify.unavailable') : t('cts.verify.notFound')}
              </Title>
              <Text size="sm" c="var(--app-text-muted)">
                {q.isError ? t('cts.verify.unavailableHint') : t('cts.verify.notFoundHint')}
              </Text>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
