import { Anchor, Card, Group, Stack, Table, Text, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import classes from './RecordList.module.css';

export interface RecordRow {
  id: string;
  href: string;
  /** Request number, or a placeholder for drafts. */
  number: string;
  title: string;
  /** Second line: stage, "on behalf of", service. */
  meta?: ReactNode;
  status?: ReactNode;
  date: string;
  actions?: ReactNode;
}

/**
 * Every task list in the portal. A table on tablets and up; stacked rows on
 * phones (mobile-first: the phone layout is the default, the table is the
 * enhancement). The number is the link, so keyboard and screen-reader users get
 * one clear target per row.
 */
export function RecordList({
  rows,
  headings,
  label,
  onOpen,
  openId,
}: {
  rows: RecordRow[];
  headings: { number: string; title: string; status: string; date: string };
  label: string;
  /** Quick view: a plain click on a row opens it beside the list; Ctrl/Cmd-click still opens the page. */
  onOpen?: (id: string) => void;
  openId?: string | null;
}) {
  const navigate = useNavigate();
  // One click: the quick view. A double click: the full page (the link's own target).
  const opener = (id: string) => (e: React.MouseEvent) => {
    if (!onOpen || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || e.detail >= 2) return;
    e.preventDefault();
    onOpen(id);
  };
  const wide = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });
  if (!wide) {
    return (
      <Stack gap="sm" aria-label={label} role="list">
        {rows.map((r) => (
          <Card key={r.id} padding="md" role="listitem" className={classes.card}>
            <UnstyledButton component={Link} to={r.href} className={classes.cardLink} onClick={opener(r.id)}>
              <Group justify="space-between" gap="sm" wrap="nowrap" mb={4}>
                <Text size="sm" ff="monospace" c="var(--app-text-muted)">
                  {r.number}
                </Text>
                {r.status}
              </Group>
              <Text fw={500} lineClamp={2}>
                <bdi>{r.title}</bdi>
              </Text>
              <Group justify="space-between" gap="sm" mt={4}>
                <Text size="sm" c="var(--app-text-muted)" lineClamp={1}>
                  {r.meta}
                </Text>
                <Text size="sm" c="var(--app-text-muted)">
                  {r.date}
                </Text>
              </Group>
            </UnstyledButton>
            {r.actions && (
              <Group gap="xs" mt="sm" justify="flex-end">
                {r.actions}
              </Group>
            )}
          </Card>
        ))}
      </Stack>
    );
  }
  return (
    <Card padding={0} className={classes.tableCard}>
      <Table verticalSpacing="sm" horizontalSpacing="md" highlightOnHover aria-label={label}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th w="9rem">{headings.number}</Table.Th>
            <Table.Th>{headings.title}</Table.Th>
            <Table.Th w="9rem">{headings.status}</Table.Th>
            <Table.Th w="9rem">{headings.date}</Table.Th>
            {rows.some((r) => r.actions) && <Table.Th w="1%" aria-hidden />}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr
              key={r.id}
              className={onOpen ? classes.openable : undefined}
              data-open={openId === r.id || undefined}
              onClick={(e) => {
                // The whole row opens the quick view; the number stays the link for the keyboard.
                if (!onOpen || (e.target as HTMLElement).closest('a,button,input')) return;
                if (e.detail >= 2) void navigate(r.href);
                else onOpen(r.id);
              }}
            >
              <Table.Td>
                <Anchor component={Link} to={r.href} ff="monospace" size="sm" fw={500} onClick={opener(r.id)} aria-current={openId === r.id || undefined}>
                  {r.number}
                </Anchor>
              </Table.Td>
              <Table.Td>
                <Text lineClamp={1}>
                  <bdi>{r.title}</bdi>
                </Text>
                {r.meta && (
                  <Text size="sm" c="var(--app-text-muted)" lineClamp={1}>
                    {r.meta}
                  </Text>
                )}
              </Table.Td>
              <Table.Td>{r.status}</Table.Td>
              <Table.Td>
                <Text size="sm" c="var(--app-text-muted)">
                  {r.date}
                </Text>
              </Table.Td>
              {rows.some((x) => x.actions) && (
                <Table.Td>
                  <Group gap="xs" wrap="nowrap" justify="flex-end">
                    {r.actions}
                  </Group>
                </Table.Td>
              )}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Card>
  );
}
