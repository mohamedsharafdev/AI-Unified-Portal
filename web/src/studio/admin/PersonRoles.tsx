import { Alert, Anchor, Autocomplete, Badge, Button, Card, Group, Stack, Switch, Text, Title } from '@mantine/core';
import { IconBuildingCog, IconChecklist, IconMail, IconPlus, IconPuzzle } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import classes from '../Studio.module.css';
import { Muted } from './AdminShared';
import type { PersonDetail, RoleCatalog } from './peopleApi';
import css from './PersonRoles.module.css';

const ROLE_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const MODULE_ICON: Record<string, ReactNode> = {
  correspondence: <IconMail size={16} />,
  tasks: <IconChecklist size={16} />,
  administration: <IconBuildingCog size={16} />,
};

/** i18n key of a catalog role: dots cannot sit inside a key, so cts.admin reads cts_admin. */
const roleKey = (role: string) => role.replace(/\./g, '_');

/**
 * What a person may do in each module: one switch per role. Granted here = held directly;
 * a role that comes through a group shows on, locked, with the group to change it on.
 */
export function PersonRoles({ person: p, admin }: { person: PersonDetail; admin: boolean }) {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const qc = useQueryClient();
  const catalog = useQuery({ queryKey: ['studio', 'run-roles', 'catalog'], queryFn: () => api.get<RoleCatalog>('/studio/run-roles/catalog') });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [extra, setExtra] = useState('');
  const self = p.id === me.id;
  const canChange = admin && !self;

  const direct = new Map(p.roles.filter((r) => !r.viaGroup).map((r) => [r.role, r.grantId]));
  const viaGroups = new Map<string, { id: string; name: string }[]>();
  for (const r of p.roles) if (r.viaGroup) viaGroups.set(r.role, [...(viaGroups.get(r.role) ?? []), r.viaGroup]);

  const change = async (role: string, on: boolean) => {
    setBusy(role);
    setError(null);
    try {
      if (on) await api.post('/studio/run-roles', { role, userId: p.id });
      else await api.delete(`/studio/run-roles/${direct.get(role)}`);
      notify(t(on ? 'studio.people.roleGranted' : 'studio.people.roleRemoved', { role: label(role), name: p.displayName }), 'green');
      await qc.invalidateQueries({ queryKey: ['studio'] });
      return true;
    } catch (e) {
      setError(errorMessage(e, t));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const known = new Set(catalog.data?.modules.flatMap((m) => m.roles.map((r) => r.role)) ?? []);
  const label = (role: string) => (known.has(role) ? t(`studio.roleCatalog.${roleKey(role)}.name`) : role);
  const otherRoles = [...new Set([...(catalog.data?.other.map((r) => r.role) ?? []), ...p.roles.map((r) => r.role).filter((r) => !known.has(r))])].sort();
  const extraOk = ROLE_NAME.test(extra.trim()) && !extra.trim().startsWith('studio.') && !direct.has(extra.trim());

  const row = (role: string, described: boolean) => {
    const groups = viaGroups.get(role) ?? [];
    const on = direct.has(role) || groups.length > 0;
    return (
      <div className={css.row} key={role}>
        <div className={css.rowText}>
          <Text size="sm" fw={500}>
            {label(role)}
          </Text>
          {described && <Muted>{t(`studio.roleCatalog.${roleKey(role)}.hint`)}</Muted>}
          <Group gap={6} mt={2}>
            {described && <span className={css.code}>{role}</span>}
            {groups.map((g) => (
              <Badge key={g.id} size="sm" variant="light" color="blue" component={Link} to={`/studio/groups/${g.id}`} style={{ cursor: 'pointer' }}>
                {t('studio.people.viaGroup', { name: g.name })}
              </Badge>
            ))}
          </Group>
        </div>
        <Switch
          checked={on}
          disabled={!canChange || busy !== null || (groups.length > 0 && !direct.has(role))}
          onChange={(e) => void change(role, e.currentTarget.checked)}
          aria-label={label(role)}
          mt={2}
        />
      </div>
    );
  };

  return (
    <Card className={classes.panel} id="roles">
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t('studio.people.modulesRoles')}
        </Title>
        <Muted>{self ? t('studio.people.rolesSelf') : t('studio.people.rolesHint', { name: p.displayName })}</Muted>
        {error && (
          <Alert color="red" role="alert" withCloseButton closeButtonLabel={t('app.close')} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {catalog.data?.modules.map((m) => (
          <section key={m.code} className={css.module} aria-labelledby={`module-${m.code}`}>
            <div className={css.moduleHead} id={`module-${m.code}`}>
              {MODULE_ICON[m.code]}
              {t(`studio.roleCatalog.module.${m.code}`)}
            </div>
            {m.roles.map((r) => row(r.role, true))}
          </section>
        ))}
        {catalog.data && (
          <section className={css.module} aria-labelledby="module-other">
            <div className={css.moduleHead} id="module-other">
              <IconPuzzle size={16} />
              {t('studio.roleCatalog.module.other')}
            </div>
            <Muted>{t('studio.roleCatalog.otherHint')}</Muted>
            {otherRoles.map((r) => row(r, false))}
            {canChange && (
              <form
                className={css.add}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!extraOk) return;
                  void change(extra.trim(), true).then((ok) => ok && setExtra(''));
                }}
              >
                <Autocomplete
                  label={t('studio.people.addRole')}
                  placeholder="finance.approver"
                  data={otherRoles.filter((r) => !direct.has(r))}
                  value={extra}
                  onChange={setExtra}
                  error={extra.trim() && !extraOk && !direct.has(extra.trim()) ? t('studio.people.roleFormat') : undefined}
                />
                <Button type="submit" variant="light" leftSection={<IconPlus size={16} />} disabled={!extraOk} loading={busy === extra.trim()}>
                  {t('studio.people.grant')}
                </Button>
              </form>
            )}
          </section>
        )}
        <Text size="sm">
          <Anchor component={Link} to="/studio/roles" size="sm">
            {t('studio.people.studioRolesLink')}
          </Anchor>
        </Text>
      </Stack>
    </Card>
  );
}
