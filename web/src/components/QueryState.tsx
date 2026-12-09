import { Alert, Button, Center, Loader, Stack } from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';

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
    return (
      <Center py="xl">
        <Loader size="sm" role="status" aria-label={t('app.loading')} />
      </Center>
    );
  }
  if (error) {
    const is404 = error instanceof ApiError && error.status === 404;
    return (
      <Stack align="flex-start">
        <Alert color={is404 ? 'sand' : 'red'} icon={<IconAlertCircle size={18} />} w="100%">
          {is404 && notFound ? notFound : errorMessage(error, t)}
        </Alert>
        {retry && !is404 && (
          <Button variant="default" onClick={retry}>
            {t('app.retry')}
          </Button>
        )}
      </Stack>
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
