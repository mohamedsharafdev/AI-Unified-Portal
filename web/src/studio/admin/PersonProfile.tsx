import { Anchor, Badge, Button, Card, Group, Stack, Text, TextInput, Title } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from '../Studio.module.css';
import { Muted } from './AdminShared';
import type { PersonDetail } from './peopleApi';

/**
 * The organisation's own profile fields for one person: those from the directory read-only,
 * those kept by hand editable by people admins. Forms pre-fill from them.
 */
export function PersonProfile({ person: p, admin }: { person: PersonDetail; admin: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const own = Object.fromEntries(p.profileFields.filter((f) => f.edit === 'admin').map((f) => [f.key, f.value ?? '']));
  const [values, setValues] = useState(own);
  const [busy, setBusy] = useState(false);
  const changed = Object.entries(values).some(([k, v]) => v.trim() !== (own[k] ?? ''));
  const ar = i18n.language === 'ar';
  const save = async () => {
    setBusy(true);
    try {
      const body = Object.fromEntries(
        Object.entries(values)
          .filter(([k, v]) => v.trim() !== (own[k] ?? ''))
          .map(([k, v]) => [k, v.trim()]),
      );
      await api.put(`/studio/people/${p.id}/profile`, { values: body });
      notify(t('studio.profileFields.personSaved'), 'green');
      await qc.invalidateQueries({ queryKey: ['studio', 'person', p.id] });
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className={classes.panel}>
      <Stack gap="sm">
        <Group justify="space-between" gap="sm">
          <Title order={2} size="h4">
            {t('studio.profileFields.personTitle')}
          </Title>
          <Anchor component={Link} to="/studio/profile-fields" size="sm">
            {t('studio.profileFields.manage')}
          </Anchor>
        </Group>
        {p.profileFields.length === 0 ? (
          <Muted>{t('studio.profileFields.personEmpty')}</Muted>
        ) : (
          p.profileFields.map((f) => {
            const label = (ar && f.labelAr) || f.label;
            return f.edit === 'admin' && admin ? (
              <TextInput
                key={f.key}
                label={label}
                value={values[f.key] ?? ''}
                maxLength={500}
                dir="auto"
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  setValues((x) => ({ ...x, [f.key]: v }));
                }}
              />
            ) : (
              <div key={f.key}>
                <Group gap={6}>
                  <Text size="sm" fw={500}>
                    {label}
                  </Text>
                  {f.edit === 'directory' && (
                    <Badge size="xs" variant="light" color="sand">
                      {t('studio.profileFields.edits.directory')}
                    </Badge>
                  )}
                </Group>
                <Text size="sm" c={f.value ? undefined : 'var(--app-text-muted)'} dir="auto">
                  {f.value || t('studio.profileFields.noValue')}
                </Text>
              </div>
            );
          })
        )}
        {admin && Object.keys(own).length > 0 && (
          <Group justify="flex-end">
            <Button onClick={() => void save()} disabled={!changed} loading={busy}>
              {t('studio.common.save')}
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}
