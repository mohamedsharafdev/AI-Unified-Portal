import { Card, Text, Title, UnstyledButton } from '@mantine/core';
import {
  IconAlignLeft,
  IconAt,
  IconCalendar,
  IconCheckbox,
  IconCircleDot,
  IconLetterCase,
  IconList,
  IconNumbers,
  IconPaperclip,
  IconToggleRight,
  IconUser,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import classes from './FieldPalette.module.css';

const ICONS: Record<string, ReactNode> = {
  text: <IconLetterCase size={16} />,
  textarea: <IconAlignLeft size={16} />,
  number: <IconNumbers size={16} />,
  email: <IconAt size={16} />,
  select: <IconList size={16} />,
  multiselect: <IconCheckbox size={16} />,
  boolean: <IconToggleRight size={16} />,
  date: <IconCalendar size={16} />,
  user: <IconUser size={16} />,
  attachment: <IconPaperclip size={16} />,
};
const GROUPS: [string, string[]][] = [
  ['basic', ['text', 'textarea', 'number', 'email']],
  ['choice', ['select', 'multiselect', 'boolean']],
  ['other', ['date', 'user', 'attachment']],
];

/** Add a field: every field type, grouped, one click adds it after the selected field. Types the server does not offer are left out. */
export function FieldPalette({ types, onAdd }: { types: string[]; onAdd: (type: string) => void }) {
  const { t } = useTranslation();
  const known = new Set(GROUPS.flatMap(([, g]) => g));
  const groups: [string, string[]][] = [
    ...GROUPS.map(([k, g]) => [k, g.filter((x) => types.includes(x))] as [string, string[]]),
    ['more', types.filter((x) => !known.has(x))],
  ];
  return (
    <Card className={classes.card} padding={0} component="section" aria-labelledby="palette-title">
      <Title order={2} size="h5" id="palette-title" className={classes.head}>
        {t('studio.form.addField')}
      </Title>
      {groups
        .filter(([, g]) => g.length > 0)
        .map(([k, g]) => (
          <div key={k} className={classes.group}>
            <Text className={classes.groupName}>{t(`studio.form.group.${k}`)}</Text>
            {g.map((type) => (
              <UnstyledButton key={type} className={classes.item} onClick={() => onAdd(type)}>
                <span className={classes.icon} aria-hidden>
                  {ICONS[type] ?? <IconCircleDot size={16} />}
                </span>
                {t(`studio.fieldType.${type}`, type)}
              </UnstyledButton>
            ))}
          </div>
        ))}
    </Card>
  );
}
