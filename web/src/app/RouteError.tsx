import { Button, Card } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { Link, useRouteError } from 'react-router';
import { EmptyState } from '../components/EmptyState';
import { PageHeader } from '../components/PageHeader';

/** A screen that failed while drawing: the menu stays, the user gets a way back instead of a blank page. */
export function RouteError() {
  const { t } = useTranslation();
  const error = useRouteError();
  console.error(error);
  return (
    <>
      <PageHeader title={t('errors.screenFailed')} />
      <Card bg="var(--app-surface)">
        <EmptyState
          title={t('errors.generic')}
          action={
            <Button component={Link} to="/tasks/inbox" variant="default">
              {t('nav.inbox')}
            </Button>
          }
        />
      </Card>
    </>
  );
}
