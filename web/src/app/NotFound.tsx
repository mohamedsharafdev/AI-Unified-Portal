import { Button, Card } from '@mantine/core';
import { IconMapPinOff } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../components/EmptyState';

export function NotFound() {
  const { t } = useTranslation();
  return (
    <Card mt="xl" py="xl">
      <EmptyState
        icon={<IconMapPinOff size={30} stroke={1.6} />}
        title={t('errors.notFoundPage')}
        hint={t('errors.notFoundPageHint')}
        action={
          <>
            <Button component={Link} to="/tasks/inbox">
              {t('nav.inbox')}
            </Button>
            <Button component={Link} to="/services" variant="default">
              {t('newRequest.button')}
            </Button>
          </>
        }
      />
    </Card>
  );
}
