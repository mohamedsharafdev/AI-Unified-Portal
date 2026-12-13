import { ActionIcon, Badge, Button, Code, Group, Select, SimpleGrid, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { compile } from '@shared/expression/expression';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { LocalizedText } from '../api/types';
import { useSession } from '../app/session';
import { UserPicker } from '../features/service/UserPicker';
import type { ApproverRule, ChangeStatus, DirectoryGroup, JsonChange, VersionStatus } from './api';
import classes from './Studio.module.css';

/** The same text in English and Arabic, side by side on wide screens, stacked on phones. */
export function LocalizedTextInput({
  label,
  value,
  onChange,
  required,
  error,
  multiline,
}: {
  label: string;
  value: LocalizedText | undefined;
  onChange: (v: LocalizedText) => void;
  required?: boolean;
  error?: string;
  multiline?: boolean;
}) {
  const { t } = useTranslation();
  const v = value ?? { en: '', ar: '' };
  const set = (k: 'en' | 'ar', text: string) => onChange({ ...v, [k]: text });
  const Input = multiline ? Textarea : TextInput;
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm" verticalSpacing="xs">
      <Input
        label={`${label} (${t('studio.common.english')})`}
        value={v.en}
        onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set('en', e.currentTarget.value)}
        required={required}
        error={error}
        dir="ltr"
        lang="en"
        minRows={multiline ? 2 : undefined}
      />
      <Input
        label={`${label} (${t('studio.common.arabic')})`}
        value={v.ar ?? ''}
        onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set('ar', e.currentTarget.value)}
        dir="rtl"
        lang="ar"
        minRows={multiline ? 2 : undefined}
      />
    </SimpleGrid>
  );
}

/** Groups of the tenant (from the directory, synced from the IdP). */
export function useGroups() {
  const { api } = useSession();
  return useQuery({ queryKey: ['directory', 'groups'], queryFn: () => api.get<DirectoryGroup[]>('/directory/groups'), staleTime: 300_000 });
}

export function GroupPicker({
  label,
  value,
  onChange,
  required,
  error,
}: {
  label: string;
  value: string | null;
  onChange: (id: string | null) => void;
  required?: boolean;
  error?: string;
}) {
  const { t } = useTranslation();
  const groups = useGroups();
  const data = (groups.data ?? []).map((g) => ({ value: g.id, label: `${g.name} (${t('studio.common.members', { count: g.members })})` }));
  return (
    <Select
      label={label}
      data={data}
      value={value}
      onChange={onChange}
      searchable
      required={required}
      error={error}
      placeholder={t('form.selectPlaceholder')}
      nothingFoundMessage={t('studio.common.noMatch')}
    />
  );
}

/** A condition in the safe expression language, checked as you type (the same parser the server runs). */
export function ExpressionInput({
  label,
  value,
  onChange,
  fields,
  description,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** Field keys the condition may use; null when the form is not known here (no unknown-field check). */
  fields: string[] | null;
  description?: string;
}) {
  const { t } = useTranslation();
  const problem = useMemo(() => {
    if (!value.trim()) return null;
    try {
      const c = compile(value);
      if (!fields) return null;
      const unknown = [...c.fields].filter((f) => !fields.includes(f) && !['requester', 'priority', 'company_id'].includes(f));
      return unknown.length ? t('studio.expr.unknownField', { names: unknown.join(', ') }) : null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [value, fields, t]);
  return (
    <TextInput
      label={label}
      description={description ?? t('studio.expr.hint')}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
      error={problem}
      dir="ltr"
      classNames={{ input: classes.mono }}
      placeholder="amount > 1000 and category == 'it'"
      spellCheck={false}
    />
  );
}

const RULE_TYPES = ['manager_of_requester', 'department_head', 'user', 'group', 'role'] as const;

/** Who approves: line manager, department head, a person, a group, or holders of a role. */
export function ApproverRulesEditor({
  value,
  onChange,
  label,
  required,
}: {
  value: ApproverRule[];
  onChange: (v: ApproverRule[]) => void;
  label: string;
  required?: boolean;
}) {
  const { t } = useTranslation();
  const set = (i: number, r: ApproverRule) => onChange(value.map((x, j) => (j === i ? r : x)));
  const blank = (type: ApproverRule['type']): ApproverRule =>
    type === 'user' ? { type, userId: '' } : type === 'group' ? { type, groupId: '' } : type === 'role' ? { type, role: '' } : { type };
  return (
    <Stack gap="xs" component="fieldset" className={classes.fieldset}>
      <Text component="legend" fw={500} size="sm">
        {label}
      </Text>
      {value.map((r, i) => (
        <Group key={i} gap="xs" align="flex-end" wrap="wrap" className={classes.ruleRow}>
          <Select
            label={t('studio.flow.approverType')}
            data={RULE_TYPES.map((x) => ({ value: x, label: t(`studio.flow.rule.${x}`) }))}
            value={r.type}
            onChange={(v) => v && set(i, blank(v as ApproverRule['type']))}
            allowDeselect={false}
            className={classes.ruleType}
          />
          <div className={classes.ruleTarget}>
            {r.type === 'user' && (
              <UserPicker label={t('studio.flow.person')} value={r.userId || null} onChange={(v) => set(i, { type: 'user', userId: v ?? '' })} required />
            )}
            {r.type === 'group' && (
              <GroupPicker label={t('studio.flow.group')} value={r.groupId || null} onChange={(v) => set(i, { type: 'group', groupId: v ?? '' })} required />
            )}
            {r.type === 'role' && (
              <TextInput
                label={t('studio.flow.role')}
                value={r.role}
                onChange={(e) => set(i, { type: 'role', role: e.currentTarget.value })}
                placeholder="finance.approver"
                dir="ltr"
                required
              />
            )}
          </div>
          <ActionIcon
            variant="subtle"
            color="red"
            size="lg"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
            aria-label={t('studio.common.remove')}
            disabled={value.length === 1 && (required || label === t('studio.flow.approvers'))}
          >
            <IconTrash size={18} />
          </ActionIcon>
        </Group>
      ))}
      <Button
        variant="subtle"
        size="compact-sm"
        leftSection={<IconPlus size={14} />}
        onClick={() => onChange([...value, { type: 'manager_of_requester' }])}
        className={classes.inlineAdd}
      >
        {t('studio.flow.addApprover')}
      </Button>
    </Stack>
  );
}

const VERSION_COLOR: Record<VersionStatus, string> = { draft: 'yellow', published: 'green', retired: 'sand' };
export function VersionBadge({ status, versionNo }: { status: VersionStatus; versionNo?: number }) {
  const { t } = useTranslation();
  return (
    <Badge color={VERSION_COLOR[status]} size="sm">
      {versionNo ? `v${versionNo} · ` : ''}
      {t(`studio.version.${status}`)}
    </Badge>
  );
}

const CHANGE_COLOR: Record<ChangeStatus, string> = { draft: 'sand', in_review: 'blue', published: 'green', rejected: 'red', withdrawn: 'sand' };
export function ChangeBadge({ status }: { status: ChangeStatus }) {
  const { t } = useTranslation();
  return <Badge color={CHANGE_COLOR[status]}>{t(`studio.change.status.${status}`)}</Badge>;
}

/** Differences from the published version, one line each. */
export function DiffList({ diff }: { diff: JsonChange[] }) {
  const { t } = useTranslation();
  if (!diff.length) return null;
  const show = (v: unknown) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
  return (
    <ul className={classes.diff} aria-label={t('studio.change.differences')}>
      {diff.slice(0, 50).map((d, i) => (
        <li key={i} data-kind={d.kind}>
          <Badge size="xs" color={d.kind === 'added' ? 'green' : d.kind === 'removed' ? 'red' : 'blue'} variant="light">
            {t(`studio.diff.${d.kind}`)}
          </Badge>{' '}
          <Code className={classes.mono}>{d.path}</Code>
          {d.kind === 'changed' && (
            <Text span size="xs" c="var(--app-text-muted)" className={classes.diffValues} dir="ltr">
              {' '}
              {show(d.before).slice(0, 80)} → {show(d.after).slice(0, 80)}
            </Text>
          )}
        </li>
      ))}
      {diff.length > 50 && <li>{t('studio.diff.more', { count: diff.length - 50 })}</li>}
    </ul>
  );
}

/** Approver rules as one readable line: group names, people, roles, or the rule's own label. */
export function useRuleText() {
  const { t } = useTranslation();
  const groups = useGroups();
  return (rules: ApproverRule[], nameOf: (id: string) => string) =>
    rules
      .map((r) =>
        r.type === 'group'
          ? (groups.data?.find((g) => g.id === r.groupId)?.name ?? t('studio.flow.rule.group'))
          : r.type === 'user'
            ? nameOf(r.userId)
            : r.type === 'role'
              ? r.role
              : t(`studio.flow.rule.${r.type}`),
      )
      .join(' · ');
}
