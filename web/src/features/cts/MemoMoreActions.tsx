import { ActionIcon, Button, Group, Menu, Tooltip, Popover, Stack, Textarea, TextInput } from '@mantine/core';
import { IconBell, IconCircleCheck, IconCopy, IconDots, IconFileTypePdf, IconMessageQuestion, IconPrinter } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserNames } from '../../components/useUserNames';
import { UserPicker } from '../service/UserPicker';
import { PeoplePicker } from './MemoRoute';
import { RecipientPicker, useCtsUnits } from './RecipientPicker';
import type { Target } from './types';
import classes from './MemoDecisionBar.module.css';

/** One small floating box over a button: a few fields, then Cancel and the action. */
function FloatBox({
  opened,
  onClose,
  target,
  children,
  label,
  ready,
  loading,
  onRun,
  color,
  name,
}: {
  opened: boolean;
  onClose: () => void;
  target: ReactNode;
  children: ReactNode;
  label: string;
  ready: boolean;
  loading?: boolean;
  onRun: () => void;
  color?: string;
  name: string;
}) {
  const { t } = useTranslation();
  return (
    // withRoles off: the target can be a plain anchor around a menu, which may not carry aria-expanded.
    <Popover
      opened={opened}
      onChange={(o) => !o && onClose()}
      closeOnClickOutside={false}
      position="top"
      width={340}
      withArrow
      shadow="md"
      trapFocus
      withRoles={false}
    >
      <Popover.Target>{target}</Popover.Target>
      <Popover.Dropdown className={classes.box} data-action={name}>
        <Stack gap="sm">
          {children}
          <Group justify="flex-end" gap={8}>
            <Button variant="default" size="xs" onClick={onClose}>
              {t('app.cancel')}
            </Button>
            <Button size="xs" color={color} disabled={!ready} loading={loading} onClick={onRun}>
              {label}
            </Button>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/**
 * Complete: closes the memo's work from wherever it stands (draft, approval or delivered),
 * with an optional note that shows in tracking.
 */
export function CompleteAction({
  onComplete,
  disabled,
  loading,
}: {
  onComplete: (note: string) => void | Promise<void>;
  disabled?: boolean;
  loading?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const close = () => {
    setOpen(false);
    setNote('');
  };
  return (
    <FloatBox
      name="complete"
      opened={open}
      onClose={close}
      label={t('cts.more.complete')}
      color="teal"
      ready
      loading={loading}
      onRun={async () => {
        await onComplete(note.trim());
        close();
      }}
      target={
        <Button
          size="sm"
          variant="light"
          color="teal"
          leftSection={<IconCircleCheck size={16} />}
          disabled={disabled}
          data-open={open || undefined}
          onClick={() => (open ? close() : setOpen(true))}
        >
          {t('cts.more.complete')}
        </Button>
      }
    >
      <Textarea
        label={t('approval.comment')}
        placeholder={t('cts.decide.commentOptional')}
        description={t('cts.more.completeHint')}
        autosize
        minRows={2}
        maxRows={5}
        value={note}
        onChange={(e) => setNote(e.currentTarget.value)}
        data-autofocus
      />
    </FloatBox>
  );
}

type MoreKind = 'copy' | 'remind' | 'consult';

/**
 * More actions: what is done less often, behind one button at the row's end, so the main
 * actions keep one row. Each opens a small floating box over the button.
 */
export function MoreActions({
  onCopy,
  remind,
  onConsult,
  onPrint,
  onPdf,
  exclude = [],
}: {
  /** Send a copy for information to people and departments (their names, and a note). */
  onCopy?: (to: string[], note: string) => void;
  /** A reminder: to whoever holds the memo now, or to yourself on a date when it waits on you. */
  remind?: { holderName: string | null; onRemind: (text: string) => void };
  /** Ask someone's opinion without moving the memo. */
  onConsult?: (who: string, question: string) => void;
  onPrint?: () => void;
  onPdf?: () => void;
  exclude?: string[];
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState<MoreKind | null>(null);
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState('');
  const [people, setPeople] = useState<string[]>([]);
  const [unitsPicked, setUnitsPicked] = useState<Target[]>([]);
  const [who, setWho] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const units = useCtsUnits();
  const nameOf = useUserNames([...people, ...(who ? [who] : [])]);

  const close = () => {
    setOpen(null);
    setNote('');
    setPeople([]);
    setUnitsPicked([]);
    setWho(null);
    setDate('');
  };

  const unitName = (x: Target) => {
    const u = 'unitId' in x ? units.data?.find((y) => y.id === x.unitId) : undefined;
    return (u && ((i18n.language === 'ar' && u.nameAr) || u.name)) || '';
  };

  const box: Record<MoreKind, { label: string; ready: boolean; run: () => void; body: ReactNode }> = {
    copy: {
      label: t('cts.decide.copy'),
      ready: people.length + unitsPicked.length > 0,
      run: () => {
        onCopy?.([...people.map((id) => nameOf(id)), ...unitsPicked.map(unitName)].filter(Boolean), note.trim());
        close();
      },
      body: (
        <>
          <PeoplePicker inPopover required={false} label={t('cts.decide.copyPeople')} value={people} onChange={setPeople} />
          <RecipientPicker inPopover label={t('cts.decide.copyUnits')} value={unitsPicked} onChange={setUnitsPicked} placeholder={t('cts.pick.placeholder')} />
          <Textarea
            label={t('approval.comment')}
            placeholder={t('cts.decide.commentOptional')}
            autosize
            minRows={2}
            maxRows={5}
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        </>
      ),
    },
    remind: remind?.holderName
      ? {
          label: t('cts.more.remindSend'),
          ready: true,
          run: () => {
            remind.onRemind(note.trim());
            close();
          },
          body: (
            <Textarea
              label={t('cts.more.remindTo', { name: remind.holderName })}
              placeholder={t('cts.more.remindPlaceholder')}
              autosize
              minRows={2}
              maxRows={5}
              value={note}
              onChange={(e) => setNote(e.currentTarget.value)}
              data-autofocus
            />
          ),
        }
      : {
          label: t('cts.more.remindSet'),
          ready: !!date,
          run: () => {
            remind?.onRemind(date);
            close();
          },
          body: <TextInput type="date" label={t('cts.more.remindMe')} required value={date} onChange={(e) => setDate(e.currentTarget.value)} data-autofocus />,
        },
    consult: {
      label: t('cts.more.consultSend'),
      ready: !!who && !!note.trim(),
      run: () => {
        onConsult?.(nameOf(who), note.trim());
        close();
      },
      body: (
        <>
          <UserPicker label={t('cts.more.consultWho')} value={who} onChange={setWho} required exclude={exclude} />
          <Textarea
            label={t('cts.more.consultQuestion')}
            required
            placeholder={t('cts.more.consultPlaceholder')}
            autosize
            minRows={2}
            maxRows={5}
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        </>
      ),
    },
  };
  const current = open ? box[open] : null;

  return (
    <FloatBox
      name={open ?? 'more'}
      opened={!!current}
      onClose={close}
      label={current?.label ?? ''}
      ready={current?.ready ?? false}
      onRun={() => current?.run()}
      target={
        <span className={classes.moreAnchor}>
          <Menu position="top-end" withinPortal shadow="md" width={230} opened={menu} onChange={setMenu}>
            <Menu.Target>
              <Tooltip label={t('cts.more.label')} disabled={!!open || menu}>
                <ActionIcon size={36} variant="default" aria-label={t('cts.more.label')} data-open={!!open || undefined}>
                  <IconDots size={18} />
                </ActionIcon>
              </Tooltip>
            </Menu.Target>
            <Menu.Dropdown>
              {onCopy && (
                <Menu.Item leftSection={<IconCopy size={16} />} onClick={() => setOpen('copy')}>
                  {t('cts.decide.copy')}
                </Menu.Item>
              )}
              {remind && (
                <Menu.Item leftSection={<IconBell size={16} />} onClick={() => setOpen('remind')}>
                  {remind.holderName ? t('cts.more.remindSend') : t('cts.more.remindSet')}
                </Menu.Item>
              )}
              {onConsult && (
                <Menu.Item leftSection={<IconMessageQuestion size={16} />} onClick={() => setOpen('consult')}>
                  {t('cts.more.consult')}
                </Menu.Item>
              )}
              {(onPrint || onPdf) && (onCopy || remind || onConsult) && <Menu.Divider />}
              {onPdf && (
                <Menu.Item leftSection={<IconFileTypePdf size={16} />} onClick={onPdf}>
                  {t('cts.word.downloadPdf')}
                </Menu.Item>
              )}
              {onPrint && (
                <Menu.Item leftSection={<IconPrinter size={16} />} onClick={onPrint}>
                  {t('cts.actions.print')}
                </Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        </span>
      }
    >
      {current?.body}
    </FloatBox>
  );
}
