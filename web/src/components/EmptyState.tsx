import { Group, Stack, Text } from '@mantine/core';
import { IconInbox } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import classes from './EmptyState.module.css';

/**
 * Empty, error and "not found" states, the same on every screen: a two-tone icon on a soft
 * disc with the gold path line behind it, a short title, an optional hint and actions.
 */
export function EmptyState({
  title,
  hint,
  icon,
  action,
  tone = 'neutral',
  role,
}: {
  title: string;
  hint?: string;
  icon?: ReactNode;
  action?: ReactNode;
  tone?: 'neutral' | 'error' | 'muted';
  role?: 'alert' | 'status';
}) {
  return (
    <Stack align="center" gap={6} py="xl" px="md" ta="center" className={classes.root} role={role}>
      <div className={classes.mark} data-tone={tone} aria-hidden>
        {icon ?? <IconInbox size={28} stroke={1.6} />}
      </div>
      <Text fw={600} size="md" mt="xs">
        {title}
      </Text>
      {hint && (
        <Text size="sm" c="var(--app-text-muted)" maw={380}>
          {hint}
        </Text>
      )}
      {action && (
        <Group gap="sm" justify="center" mt="sm">
          {action}
        </Group>
      )}
    </Stack>
  );
}
