import { Badge, Button, Group, Modal, MultiSelect, Select, Stack, Text, Textarea } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconArrowForwardUp, IconCircleOff, IconRoute, IconTopologyStar3 } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DirectoryUser } from '../../api/types';
import { useSession } from '../../app/session';
import { useUserNames } from '../../components/useUserNames';
import classes from './MemoRoute.module.css';
import { RecipientPicker } from './RecipientPicker';
import type { Target } from './types';

export type Purpose = 'action' | 'info' | 'signature' | 'review';
export interface Transfer {
  people: string[];
  cc: Target[];
  purpose: Purpose;
  comment: string;
}

export type WorkflowChoice = 'none' | `flow:${string}`;
export type DirectAction = 'transfer' | 'sign' | 'signTransfer';

/** A workflow made in the Studio, offered to the departments it is tagged with (no tag: everyone). */
export interface StudioWorkflow {
  id: string;
  name: string;
  nameAr?: string | null;
  tags: { en: string; ar: string }[];
  /** Stages in order, when they are not read from the memo's own route. */
  stages?: { name: string; who: string }[];
  /** The memo service's own approval flow: its approvers are resolved for this author. */
  own?: boolean;
}

/**
 * Workflow: None (the author acts directly from the bar under the memo: transfer, sign, sign and
 * transfer) or one of the approval workflows made in the Studio for the author's department.
 * The chosen workflow's stages show on the path at the top; it starts from the bar under the memo.
 */
export function MemoWorkflow({
  department,
  value,
  onChange,
  workflows,
  editable,
}: {
  department: string;
  value: WorkflowChoice;
  onChange: (v: WorkflowChoice) => void;
  workflows: StudioWorkflow[];
  editable: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  // Only the workflows for the author's department (or for everyone).
  const mine = workflows.filter((w) => w.tags.length === 0 || w.tags.some((x) => x.en === department));
  const data = [
    { group: '', items: [{ value: 'none', label: t('cts.workflow.none') }] },
    { group: t('cts.workflow.studio'), items: mine.map((w) => ({ value: `flow:${w.id}`, label: (lng === 'ar' && w.nameAr) || w.name })) },
  ];
  const tagsOf = (v: string) => mine.find((w) => `flow:${w.id}` === v)?.tags ?? [];
  return (
    <div className={classes.block}>
      <Select
        label={
          <Group gap={6} component="span">
            <IconRoute size={16} aria-hidden />
            {t('cts.workflow.title')}
          </Group>
        }
        data={data}
        value={value}
        onChange={(v) => v && onChange(v as WorkflowChoice)}
        allowDeselect={false}
        disabled={!editable}
        maxDropdownHeight={360}
        renderOption={({ option }) => (
          <Group gap={8} wrap="nowrap" className={classes.option}>
            {option.value === 'none' ? <IconCircleOff size={16} /> : <IconTopologyStar3 size={16} />}
            <Text size="sm" truncate="end" className={classes.optionText}>
              {option.label}
            </Text>
            {tagsOf(option.value).map((tag) => (
              <Badge key={tag.en} size="xs" variant="light" color="gray">
                {lng === 'ar' ? tag.ar : tag.en}
              </Badge>
            ))}
            {option.value.startsWith('flow:') && tagsOf(option.value).length === 0 && (
              <Badge size="xs" variant="light" color="teal">
                {t('cts.workflow.everyone')}
              </Badge>
            )}
          </Group>
        )}
      />
      <Text size="xs" c="var(--app-text-muted)">
        {value === 'none' ? t('cts.workflow.noneHint') : t('cts.workflow.onPath')}
      </Text>
    </div>
  );
}

export function TransferModal({
  opened,
  onClose,
  initial,
  onSave,
}: {
  opened: boolean;
  onClose: () => void;
  initial: Transfer | null;
  onSave: (t: Transfer) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [x, setX] = useState<Transfer>(initial ?? { people: [], cc: [], purpose: 'action', comment: '' });
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={<Text fw={700}>{t(`cts.workflow.dialog.${initial?.purpose ?? 'action'}`)}</Text>}
      centered
      radius="lg"
      size="lg"
      closeButtonProps={{ 'aria-label': t('app.close') }}
    >
      <Stack gap="md">
        <PeoplePicker
          label={t(initial?.purpose === 'signature' ? 'cts.workflow.signers' : initial?.purpose === 'review' ? 'cts.workflow.reviewers' : 'cts.route.people')}
          value={x.people}
          onChange={(people) => setX({ ...x, people })}
        />
        <RecipientPicker people label={t('cts.details.cc')} value={x.cc} onChange={(cc) => setX({ ...x, cc })} placeholder={t('cts.pick.placeholderBoth')} />
        <Select
          label={t('cts.route.purposeLabel')}
          required
          value={x.purpose}
          onChange={(v) => v && setX({ ...x, purpose: v as Purpose })}
          data={(['action', 'info', 'signature', 'review'] as const).map((p) => ({ value: p, label: t(`cts.route.purpose.${p}`) }))}
          allowDeselect={false}
        />
        <Textarea label={t('cts.route.comment')} autosize minRows={3} value={x.comment} onChange={(e) => setX({ ...x, comment: e.currentTarget.value })} />
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button leftSection={<IconArrowForwardUp size={16} />} disabled={x.people.length === 0} onClick={() => void onSave(x)}>
            {t('cts.route.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Several people from the directory (name or email, at least 2 characters). */
export function PeoplePicker({
  label,
  value,
  onChange,
  required = true,
  inPopover,
}: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  required?: boolean;
  /** Inside a popover: keep the option list in place so a pick does not close it. */
  inPopover?: boolean;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim(), 250);
  const nameOf = useUserNames(value);
  const found = useQuery({
    queryKey: ['directory', q],
    queryFn: () => api.get<DirectoryUser[]>('/directory/users', { q, limit: 10 }),
    enabled: q.length >= 2,
  });
  const items = (found.data ?? []).map((p) => ({ value: p.id, label: p.displayName }));
  for (const id of value) if (!items.some((i) => i.value === id)) items.unshift({ value: id, label: nameOf(id) });
  return (
    <MultiSelect
      label={label}
      required={required}
      comboboxProps={inPopover ? { withinPortal: false } : undefined}
      data={items}
      value={value}
      onChange={onChange}
      searchable
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options }) => options}
      placeholder={value.length ? undefined : t('cts.route.peopleHint')}
      hidePickedOptions
      classNames={{ pillsList: classes.oneLine }}
    />
  );
}
