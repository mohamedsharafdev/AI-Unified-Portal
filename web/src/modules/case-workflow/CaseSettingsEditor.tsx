import { Divider, Select, SimpleGrid, Stack, Switch, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { localized } from '../../app/format';
import type { FieldSpec } from '../../api/types';
import type { TypeSettingsEditorProps } from '../../studio/registry';
import { FulfilmentEditor } from './FulfilmentEditor';

interface Absence {
  fromField: string;
  toField: string;
  delegateField?: string;
}

/** Case Workflow service settings: delegation during leave, then the follow-up tasks after approval. */
export function CaseSettingsEditor(props: TypeSettingsEditorProps) {
  return (
    <Stack gap="lg">
      <AbsenceEditor {...props} />
      <Divider />
      <FulfilmentEditor {...props} />
    </Stack>
  );
}

/**
 * For leave-type services: when the request is approved, the requester's approvals
 * pass to a stand-in for the dates on the form (the person chosen in a field, or
 * their manager). Only the form's own date and person fields can be chosen.
 */
function AbsenceEditor({ value, onChange, fields }: TypeSettingsEditorProps) {
  const { t, i18n } = useTranslation();
  const absence = value.absence as Absence | undefined;
  const options = (type: string) =>
    fields.filter((f) => f.type === type).map((f: FieldSpec) => ({ value: f.key, label: localized(f.label, i18n.language) || f.key }));
  const dates = options('date');
  const people = options('user');
  const set = (next: Absence | undefined) => {
    const rest = { ...value };
    delete rest.absence;
    onChange(next ? { ...rest, absence: next } : rest);
  };
  const canEnable = dates.length >= 2;
  return (
    <Stack gap="sm">
      <Switch
        label={t('cw.absence.enable')}
        description={canEnable ? t('cw.absence.help') : t('cw.absence.needDates')}
        checked={Boolean(absence)}
        disabled={!canEnable && !absence}
        onChange={(e) =>
          set(e.currentTarget.checked ? { fromField: dates[0]?.value ?? '', toField: dates[1]?.value ?? '', delegateField: people[0]?.value } : undefined)
        }
      />
      {absence && (
        <>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <Select
              label={t('cw.absence.from')}
              data={dates}
              value={absence.fromField || null}
              onChange={(v) => set({ ...absence, fromField: v ?? '' })}
              allowDeselect={false}
              required
            />
            <Select
              label={t('cw.absence.to')}
              data={dates}
              value={absence.toField || null}
              onChange={(v) => set({ ...absence, toField: v ?? '' })}
              allowDeselect={false}
              required
              error={absence.toField && absence.toField === absence.fromField ? t('cw.absence.sameField') : undefined}
            />
          </SimpleGrid>
          <Select
            label={t('cw.absence.delegate')}
            description={t('cw.absence.delegateHelp')}
            placeholder={t('cw.absence.manager')}
            data={people}
            value={absence.delegateField ?? null}
            onChange={(v) => set({ ...absence, delegateField: v ?? undefined })}
            clearable
          />
          <Text size="sm" c="var(--app-text-muted)">
            {t('cw.absence.note')}
          </Text>
        </>
      )}
    </Stack>
  );
}
