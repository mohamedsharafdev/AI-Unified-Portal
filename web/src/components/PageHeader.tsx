import { Box, Group, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';
import { BackButton } from './BackButton';
import classes from './PageHeader.module.css';

/**
 * Title row of every screen: the back button (screens below a top-level page), one h1,
 * optional subtitle and actions (actions wrap under the title on phones).
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  eyebrow,
  back,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <>
      {back && (
        <div className={classes.backRow}>
          <BackButton {...back} />
          {eyebrow && <Box className={classes.eyebrow}>{eyebrow}</Box>}
        </div>
      )}
      <Group justify="space-between" align="flex-end" gap="md" mb="lg" wrap="wrap">
        <Stack gap={4} miw={0} style={{ flex: '1 1 18rem' }}>
          {eyebrow && !back && <Box className={classes.eyebrow}>{eyebrow}</Box>}
          <Title order={1}>{title}</Title>
          {subtitle && <Text c="var(--app-text-muted)">{subtitle}</Text>}
        </Stack>
        {actions && <Group gap="sm">{actions}</Group>}
      </Group>
    </>
  );
}
