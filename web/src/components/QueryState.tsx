import { Button, Skeleton, Stack } from '@mantine/core';
import { IconCloudOff, IconLock, IconRefresh, IconSearch } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { EmptyState } from './EmptyState';

/** Loading and error states for a query, the same on every screen. */
export function QueryState({
  isLoading,
  error,
  retry,
  notFound,
  children,
}: {
  isLoading: boolean;
  error: unknown;
  retry?: () => void;
  notFound?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (isLoading) {
    // The shape of content about to arrive, gently pulsing, instead of a spinner.
    return (
      <Stack gap="sm" py="md" role="status" aria-label={t('app.loading')} aria-busy>
        <Skeleton height={14} width="38%" radius="xl" />
        <Skeleton height={12} radius="xl" />
        <Skeleton height={12} width="86%" radius="xl" />
        <Skeleton height={12} width="64%" radius="xl" />
      </Stack>
    );
  }
  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    const is404 = status === 404;
    return (
      <EmptyState
        role="alert"
        tone={is404 ? 'muted' : 'error'}
        icon={is404 ? <IconSearch size={28} stroke={1.6} /> : status === 403 ? <IconLock size={28} stroke={1.6} /> : <IconCloudOff size={28} stroke={1.6} />}
        title={is404 && notFound ? notFound : errorMessage(error, t)}
        hint={is404 ? t('errors.notFoundHint') : status === 403 ? undefined : t('errors.retryHint')}
        action={
          retry && !is404 ? (
            <Button variant="light" leftSection={<IconRefresh size={16} />} onClick={retry}>
              {t('app.retry')}
            </Button>
          ) : is404 ? (
            <Button component={Link} to="/tasks/inbox" variant="default">
              {t('nav.inbox')}
            </Button>
          ) : undefined
        }
      />
    );
  }
  return <>{children}</>;
}

/** User-facing text for an API error: the API's own message for rule violations, generic text otherwise. */
export function errorMessage(error: unknown, t: (k: string) => string): string {
  if (!(error instanceof ApiError)) return t('errors.network');
  if (error.status === 403) return t('errors.forbidden');
  if (error.status === 409) return error.message || t('errors.conflict');
  if (error.status === 422 || error.status === 400) return error.message || t('errors.generic');
  return t('errors.generic');
}
