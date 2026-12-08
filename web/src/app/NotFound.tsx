import { Button, Card } from '@mantine/core';
import { PageHeader } from '../components/PageHeader';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../components/EmptyState';

export function NotFound() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t('errors.notFoundPage')} />
      <Card bg="var(--app-surface)">
        <EmptyState
          title={t('errors.notFoundPage')}
          action={
            <Button component={Link} to="/" variant="default">
              {t('nav.home')}
            </Button>
          }
        />
      </Card>
    </>
  );
}
