import { Box, Group, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

/** Title row of every screen: one h1, optional subtitle and actions (actions wrap under the title on phones). */
export function PageHeader({ title, subtitle, actions, eyebrow }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <Group justify="space-between" align="flex-end" gap="md" mb="lg" wrap="wrap">
      <Stack gap={4} miw={0} style={{ flex: '1 1 18rem' }}>
        {eyebrow && (
          <Box fz="sm" c="var(--app-text-muted)" fw={500}>
            {eyebrow}
          </Box>
        )}
        <Title order={1}>{title}</Title>
        {subtitle && <Text c="var(--app-text-muted)">{subtitle}</Text>}
      </Stack>
      {actions && <Group gap="sm">{actions}</Group>}
    </Group>
  );
}
