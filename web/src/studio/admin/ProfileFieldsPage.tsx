import {
  ActionIcon,
  Alert,
  Autocomplete,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { IconCloudDown, IconPencil, IconPlus, IconUserCheck } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { UserPicker } from '../../features/service/UserPicker';
import classes from '../Studio.module.css';
import { Muted, usePeopleAdmin } from './AdminShared';
import type { ProfileField } from './peopleApi';

const KEY = ['studio', 'profile-fields'];

/** Directory attributes offered when choosing a source (Microsoft Graph user); any other can be typed. */
const ATTRIBUTES = [
  'mobilePhone',
  'businessPhones',
  'employeeType',
  'companyName',
  'employeeHireDate',
  'city',
  'country',
  'preferredLanguage',
  'employeeOrgData.costCenter',
  'employeeOrgData.division',
  ...Array.from({ length: 15 }, (_, i) => `onPremisesExtensionAttributes.extensionAttribute${i + 1}`),
];

/**
 * Profile fields of the organisation's own: each comes from a directory attribute (kept by the
 * sync) or is kept by hand here. Forms pre-fill from them; people pages show them.
 */
export function ProfileFieldsPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const { admin } = usePeopleAdmin();
  const list = useQuery({ queryKey: KEY, queryFn: () => api.get<ProfileField[]>('/studio/profile-fields') });
  const [editing, setEditing] = useState<{ field?: ProfileField } | null>(null);
  const ar = i18n.language === 'ar';
  return (
    <>
      <PageHeader
        back={{ to: '/studio/people', label: t('studio.people.title') }}
        title={t('studio.profileFields.title')}
        subtitle={t('studio.profileFields.subtitle')}
        actions={
          admin && (
            <Button leftSection={<IconPlus size={18} />} onClick={() => setEditing({})}>
              {t('studio.profileFields.add')}
            </Button>
          )
        }
      />
      <QueryState isLoading={list.isLoading} error={list.error} retry={() => void list.refetch()}>
        <Card className={classes.panel}>
          <Stack gap="sm">
            <Muted>{t('studio.profileFields.builtIn')}</Muted>
            {list.data && list.data.length === 0 ? (
              <Text c="var(--app-text-muted)" ta="center" py="xl">
                {t('studio.profileFields.empty')}
              </Text>
            ) : (
              <Table.ScrollContainer minWidth={560}>
                <Table verticalSpacing="sm" aria-label={t('studio.profileFields.title')}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t('studio.profileFields.field')}</Table.Th>
                      <Table.Th>{t('studio.profileFields.source')}</Table.Th>
                      <Table.Th>{t('studio.profileFields.keptBy')}</Table.Th>
                      <Table.Th>{t('studio.profileFields.filled')}</Table.Th>
                      {admin && <Table.Th aria-label={t('studio.profileFields.edit')} />}
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {list.data?.map((f) => (
                      <Table.Tr key={f.id} style={{ opacity: f.active ? 1 : 0.55 }}>
                        <Table.Td>
                          <Text size="sm" fw={600}>
                            {(ar && f.labelAr) || f.label}
                          </Text>
                          <Text size="xs" ff="monospace" c="var(--app-text-muted)">
                            requester.custom.{f.key}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          {f.source ? (
                            <Text size="sm" ff="monospace">
                              {f.source}
                            </Text>
                          ) : (
                            <Muted>{t('studio.profileFields.noSource')}</Muted>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <Badge variant="light" color={f.edit === 'directory' ? 'sand' : 'blue'}>
                            {t(`studio.profileFields.edits.${f.edit}`)}
                          </Badge>
                          {!f.active && (
                            <Badge variant="light" color="gray" ms={6}>
                              {t('studio.profileFields.off')}
                            </Badge>
                          )}
                        </Table.Td>
                        <Table.Td>{t('studio.profileFields.people', { count: f.filled })}</Table.Td>
                        {admin && (
                          <Table.Td>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              onClick={() => setEditing({ field: f })}
                              aria-label={t('studio.profileFields.editIt', { name: (ar && f.labelAr) || f.label })}
                            >
                              <IconPencil size={18} />
                            </ActionIcon>
                          </Table.Td>
                        )}
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </Stack>
        </Card>
      </QueryState>
      {editing && <FieldDialog field={editing.field} onClose={() => setEditing(null)} />}
    </>
  );
}

function FieldDialog({ field, onClose }: { field?: ProfileField; onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [label, setLabel] = useState(field?.label ?? '');
  const [labelAr, setLabelAr] = useState(field?.labelAr ?? '');
  const [key, setKey] = useState(field?.key ?? '');
  const [keyTouched, setKeyTouched] = useState(!!field);
  const [source, setSource] = useState(field?.source ?? '');
  const [edit, setEdit] = useState<'directory' | 'admin'>(field?.edit ?? 'directory');
  const [active, setActive] = useState(field?.active ?? true);
  const [tryUser, setTryUser] = useState<string | null>(null);
  const [tried, setTried] = useState<{ person: string; value: string | null } | null>(null);
  const [busy, setBusy] = useState<'save' | 'try' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The key follows the English name until typed by hand: "Cost centre" -> costCentre.
  const keyFrom = (s: string) =>
    s
      .trim()
      .replace(/[^A-Za-z0-9 ]/g, '')
      .split(/\s+/)
      .filter(Boolean)
      .map((w, i) => (i ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()))
      .join('')
      .slice(0, 40);
  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      const body = { key, label: label.trim(), labelAr: labelAr.trim() || null, source: source.trim() || null, edit, active };
      if (field) await api.put(`/studio/profile-fields/${field.id}`, body);
      else await api.post('/studio/profile-fields', body);
      await qc.invalidateQueries({ queryKey: ['studio'] });
      notify(t('studio.profileFields.saved', { name: label.trim() }), 'green');
      onClose();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(null);
    }
  };
  const tryIt = async () => {
    if (!tryUser || !source.trim()) return;
    setBusy('try');
    setError(null);
    try {
      const r = await api.post<{ person: string; values: Record<string, string | null> }>('/studio/profile-fields/try', {
        userId: tryUser,
        sources: [source.trim()],
      });
      setTried({ person: r.person, value: r.values[source.trim()] ?? null });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      opened
      onClose={onClose}
      title={field ? t('studio.profileFields.edit') : t('studio.profileFields.add')}
      size="lg"
      closeButtonProps={{ 'aria-label': t('app.close') }}
    >
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput
            label={t('studio.profileFields.label')}
            required
            value={label}
            maxLength={100}
            onChange={(e) => {
              setLabel(e.currentTarget.value);
              if (!keyTouched) setKey(keyFrom(e.currentTarget.value));
            }}
          />
          <TextInput label={t('studio.profileFields.labelAr')} value={labelAr} maxLength={100} dir="rtl" onChange={(e) => setLabelAr(e.currentTarget.value)} />
        </SimpleGrid>
        <TextInput
          label={t('studio.profileFields.key')}
          description={t('studio.profileFields.keyHint', { key: key || 'mobilePhone' })}
          value={key}
          disabled={!!field}
          maxLength={40}
          dir="ltr"
          onChange={(e) => {
            setKeyTouched(true);
            setKey(e.currentTarget.value);
          }}
        />
        <div>
          <Text size="sm" fw={500} mb={4} id="pf-kept">
            {t('studio.profileFields.keptBy')}
          </Text>
          <SegmentedControl
            fullWidth
            aria-labelledby="pf-kept"
            value={edit}
            onChange={(v) => setEdit(v as 'directory' | 'admin')}
            data={[
              { value: 'directory', label: t('studio.profileFields.edits.directory') },
              { value: 'admin', label: t('studio.profileFields.edits.admin') },
            ]}
          />
          <Text size="xs" c="dimmed" mt={4}>
            {t(`studio.profileFields.editHint.${edit}`)}
          </Text>
        </div>
        <Autocomplete
          label={t('studio.profileFields.source')}
          description={t('studio.profileFields.sourceHint')}
          required={edit === 'directory'}
          data={ATTRIBUTES}
          value={source}
          onChange={(v) => {
            setSource(v);
            setTried(null);
          }}
          leftSection={<IconCloudDown size={16} />}
          dir="ltr"
          limit={30}
        />
        {source.trim() && (
          <Card withBorder padding="sm" bg="var(--app-canvas)">
            <Stack gap="xs">
              <Text size="sm" fw={500}>
                {t('studio.profileFields.try')}
              </Text>
              <Group align="flex-end" gap="sm" wrap="wrap">
                <div style={{ flex: '1 1 14rem' }}>
                  <UserPicker label={t('studio.profileFields.tryOn')} value={tryUser} onChange={setTryUser} />
                </div>
                <Button variant="light" leftSection={<IconUserCheck size={16} />} onClick={() => void tryIt()} loading={busy === 'try'} disabled={!tryUser}>
                  {t('studio.profileFields.tryButton')}
                </Button>
              </Group>
              {tried && (
                <Text size="sm" role="status">
                  {tried.value !== null
                    ? t('studio.profileFields.tryValue', { name: tried.person, value: tried.value })
                    : t('studio.profileFields.tryEmpty', { name: tried.person })}
                </Text>
              )}
            </Stack>
          </Card>
        )}
        {field && <Switch label={t('studio.profileFields.activeLabel')} checked={active} onChange={(e) => setActive(e.currentTarget.checked)} />}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void save()} loading={busy === 'save'} disabled={!label.trim() || !key || (edit === 'directory' && !source.trim())}>
            {t('studio.common.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
