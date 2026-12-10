import { ActionIcon, Button, Card, Group, Stack, Text, TextInput } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { LocalizedText } from '../../api/types';
import { ExpressionInput, GroupPicker, LocalizedTextInput } from '../../studio/components';
import type { TypeSettingsEditorProps } from '../../studio/registry';
import classes from '../../studio/Studio.module.css';

interface Item {
  key: string;
  title: LocalizedText;
  instructions?: LocalizedText;
  assignToGroupId: string;
  condition?: string;
}

/**
 * Case Workflow service settings: the follow-up tasks an approved request opens,
 * each for a team, optionally only when a condition on the answers holds.
 */
export function FulfilmentEditor({ value, onChange, fields }: TypeSettingsEditorProps) {
  const { t } = useTranslation();
  const items = (value.fulfilment as Item[] | undefined) ?? [];
  const set = (next: Item[]) => onChange({ ...value, fulfilment: next });
  const update = (i: number, patch: Partial<Item>) => set(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const keys = fields.map((f) => f.key);
  return (
    <Stack gap="md">
      <Text size="sm" c="var(--app-text-muted)">
        {t('cw.fulfilment.help')}
      </Text>
      {items.map((it, i) => (
        <Card key={i} padding="md" className={classes.panel}>
          <Stack gap="sm">
            <Group justify="space-between" align="flex-end" wrap="nowrap">
              <TextInput
                label={t('cw.fulfilment.key')}
                value={it.key}
                onChange={(e) => update(i, { key: e.currentTarget.value })}
                dir="ltr"
                classNames={{ input: classes.mono }}
                required
                style={{ flex: '1 1 auto' }}
              />
              <ActionIcon variant="subtle" color="red" size="lg" onClick={() => set(items.filter((_, j) => j !== i))} aria-label={t('studio.common.remove')}>
                <IconTrash size={18} />
              </ActionIcon>
            </Group>
            <LocalizedTextInput label={t('cw.fulfilment.title')} value={it.title} onChange={(v) => update(i, { title: v })} required />
            <LocalizedTextInput label={t('cw.fulfilment.instructions')} value={it.instructions} onChange={(v) => update(i, { instructions: v })} multiline />
            <GroupPicker
              label={t('cw.fulfilment.team')}
              value={it.assignToGroupId || null}
              onChange={(v) => update(i, { assignToGroupId: v ?? '' })}
              required
            />
            <ExpressionInput
              label={t('cw.fulfilment.condition')}
              description={t('cw.fulfilment.conditionHelp')}
              value={it.condition ?? ''}
              onChange={(v) => update(i, { condition: v || undefined })}
              fields={keys}
            />
          </Stack>
        </Card>
      ))}
      <Button
        variant="default"
        leftSection={<IconPlus size={16} />}
        onClick={() => set([...items, { key: `task_${items.length + 1}`, title: { en: '', ar: '' }, assignToGroupId: '' }])}
        className={classes.inlineAdd}
      >
        {t('cw.fulfilment.add')}
      </Button>
    </Stack>
  );
}
