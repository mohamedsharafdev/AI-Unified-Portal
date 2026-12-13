import { Alert, Badge, Button, Card, Checkbox, Group, Modal, SegmentedControl, Select, Stack, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconHierarchy2, IconList, IconPlus } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { LinkList } from '../../components/LinkList';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { UserPicker } from '../../features/service/UserPicker';
import classes from '../Studio.module.css';
import { Muted, SourceBadge, usePeopleAdmin, useUnits } from './AdminShared';
import { OrgTree } from './OrgTree';
import { type OrgUnit, treeOrder, unitName } from './peopleApi';

/** The organisation tree from the directory, with heads; any unit can be corrected or added by hand. */
export function DepartmentsPage() {
  const { t, i18n } = useTranslation();
  const { admin } = usePeopleAdmin();
  const [params, setParams] = useSearchParams();
  const editing = params.get('edit');
  const units = useUnits();
  const tree = treeOrder(units.data ?? []);
  // Drawn as a tree on wide screens; the indented list reads better on a phone.
  const wide = useMediaQuery('(min-width: 48em)', true, { getInitialValueInEffect: false });
  const view = params.get('view') ?? (wide ? 'tree' : 'list');
  const setView = (v: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set('view', v);
        return next;
      },
      { replace: true },
    );
  const hrefOf = (u: OrgUnit) => (admin ? `/studio/departments?view=${view}&edit=${u.id}` : `/studio/people?unit=${u.id}`);
  const close = () => setParams(view ? { view } : {}, { replace: true });
  const current = editing && editing !== 'new' ? units.data?.find((u) => u.id === editing) : undefined;
  return (
    <>
      <PageHeader
        back={{ to: '/studio', label: t('studio.title') }}
        title={t('studio.departments.title')}
        subtitle={t('studio.departments.subtitle')}
        actions={
          admin && (
            <Button leftSection={<IconPlus size={18} />} onClick={() => setParams({ view, edit: 'new' })}>
              {t('studio.departments.new')}
            </Button>
          )
        }
      />
      {tree.length > 0 && (
        <Group justify="flex-end" mb="sm">
          <SegmentedControl
            size="xs"
            value={view}
            onChange={setView}
            aria-label={t('studio.departments.viewLabel')}
            data={[
              {
                value: 'tree',
                label: (
                  <Group gap={6} wrap="nowrap">
                    <IconHierarchy2 size={15} aria-hidden />
                    {t('studio.departments.viewTree')}
                  </Group>
                ),
              },
              {
                value: 'list',
                label: (
                  <Group gap={6} wrap="nowrap">
                    <IconList size={15} aria-hidden />
                    {t('studio.departments.viewList')}
                  </Group>
                ),
              },
            ]}
          />
        </Group>
      )}
      <Card className={classes.panel} padding={0}>
        <QueryState isLoading={units.isLoading} error={units.error} retry={() => void units.refetch()}>
          {tree.length === 0 ? (
            <EmptyState title={t('studio.departments.empty')} hint={t('studio.departments.emptyHint')} />
          ) : view === 'tree' ? (
            <OrgTree units={units.data ?? []} hrefOf={hrefOf} />
          ) : (
            <LinkList
              label={t('studio.departments.title')}
              rows={tree.map((u) => ({
                key: u.id,
                href: hrefOf(u),
                depth: u.depth,
                title: unitName(u, i18n.language),
                meta: [
                  ...(u.code || u.shortCode ? [[u.code, u.shortCode].filter(Boolean).join(' · ')] : []),
                  u.headName ? t('studio.departments.headIs', { name: u.headName }) : t('studio.departments.noHead'),
                  t('studio.departments.members', { count: u.members }),
                ],
                trail: (u.headSource === 'manual' || u.parentSource === 'manual' || !u.fromDirectory) && (
                  <Badge color="yellow" variant="light">
                    {u.fromDirectory ? t('studio.people.source.manual') : t('studio.departments.portalOnly')}
                  </Badge>
                ),
              }))}
            />
          )}
        </QueryState>
      </Card>
      {editing && (editing === 'new' || current) && <UnitModal unit={current} units={units.data ?? []} onClose={close} />}
    </>
  );
}

function UnitModal({ unit, units, onClose }: { unit?: OrgUnit; units: OrgUnit[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [name, setName] = useState(unit?.name ?? '');
  const [nameAr, setNameAr] = useState(unit?.nameAr ?? '');
  const [code, setCode] = useState(unit?.code ?? '');
  const [shortCode, setShortCode] = useState(unit?.shortCode ?? '');
  const codeValid = code === '' || /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(code);
  const shortValid = shortCode === '' || /^[A-Z][A-Z0-9]{1,9}$/.test(shortCode);
  const [parentId, setParentId] = useState<string | null>(unit?.parentId ?? null);
  const [headUserId, setHeadUserId] = useState<string | null>(unit?.headUserId ?? null);
  const [backToDirectory, setBackToDirectory] = useState<('parent' | 'head')[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A unit cannot move under itself or one of its own sub-units.
  const below = new Set<string>();
  if (unit) {
    const walk = (id: string) => {
      below.add(id);
      units.filter((u) => u.parentId === id && !below.has(u.id)).forEach((u) => walk(u.id));
    };
    walk(unit.id);
  }
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (unit) {
        await api.put(`/studio/departments/${unit.id}`, {
          name: name.trim(),
          nameAr: nameAr.trim() || null,
          ...(code !== (unit.code ?? '') ? { code: code || null } : {}),
          ...(shortCode !== (unit.shortCode ?? '') ? { shortCode: shortCode || null } : {}),
          ...(!backToDirectory.includes('parent') && parentId !== unit.parentId ? { parentId } : {}),
          ...(!backToDirectory.includes('head') && headUserId !== unit.headUserId ? { headUserId } : {}),
          useDirectory: backToDirectory,
        });
      } else {
        await api.post('/studio/departments', {
          name: name.trim(),
          nameAr: nameAr.trim() || null,
          code: code || null,
          shortCode: shortCode || null,
          parentId,
          headUserId,
        });
      }
      notify(t('studio.departments.saved'), 'green');
      await qc.invalidateQueries({ queryKey: ['studio'] });
      onClose();
    } catch (e) {
      const taken = e instanceof ApiError ? { unit_code_taken: 'codeTaken', unit_short_code_taken: 'shortCodeTaken' }[e.code] : undefined;
      setError(taken ? t(`studio.departments.${taken}`) : errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const lng = i18n.language;
  return (
    <Modal opened onClose={onClose} title={unit ? unitName(unit, lng) : t('studio.departments.new')} size="lg">
      <Stack gap="sm">
        {unit?.fromDirectory && <Muted>{t('studio.departments.fromDirectoryHint')}</Muted>}
        <TextInput label={t('studio.departments.name')} value={name} onChange={(e) => setName(e.currentTarget.value)} required dir="ltr" />
        <TextInput label={t('studio.departments.nameAr')} value={nameAr} onChange={(e) => setNameAr(e.currentTarget.value)} dir="rtl" lang="ar" />
        <Group grow align="flex-start" gap="sm">
          <TextInput
            label={t('studio.departments.code')}
            description={t('studio.departments.codeHint')}
            value={code}
            onChange={(e) => setCode(e.currentTarget.value.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 20))}
            error={codeValid ? undefined : t('studio.departments.codeInvalid')}
            dir="ltr"
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
          />
          <TextInput
            label={t('studio.departments.shortCode')}
            description={t('studio.departments.shortCodeHint', { example: `\u2066${shortCode || 'IT'}/${new Date().getFullYear()}/0001\u2069` })}
            value={shortCode}
            onChange={(e) =>
              setShortCode(
                e.currentTarget.value
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, '')
                  .slice(0, 10),
              )
            }
            error={shortValid ? undefined : t('studio.departments.shortCodeInvalid')}
            dir="ltr"
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', letterSpacing: '0.04em' } }}
          />
        </Group>
        <Muted>{t('studio.departments.shortCodeParent')}</Muted>
        <Select
          label={
            <Group gap="xs" component="span">
              {t('studio.departments.parent')}
              {unit && <SourceBadge source={unit.parentSource} />}
            </Group>
          }
          data={treeOrder(units)
            .filter((u) => !below.has(u.id))
            .map((u) => ({ value: u.id, label: `${'— '.repeat(u.depth)}${unitName(u, lng)}` }))}
          value={parentId}
          onChange={setParentId}
          placeholder={t('studio.departments.topLevel')}
          clearable
          searchable
          disabled={backToDirectory.includes('parent')}
        />
        <UserPicker
          label={
            <Group gap="xs" component="span">
              {t('studio.departments.head')}
              {unit && <SourceBadge source={unit.headSource} />}
            </Group>
          }
          value={headUserId}
          onChange={setHeadUserId}
          disabled={backToDirectory.includes('head')}
        />
        <Muted>{t('studio.departments.headHint')}</Muted>
        {unit?.fromDirectory && (unit.parentSource === 'manual' || unit.headSource === 'manual') && (
          <Checkbox.Group label={t('studio.departments.useDirectory')} value={backToDirectory} onChange={(v) => setBackToDirectory(v as ('parent' | 'head')[])}>
            <Group gap="md" mt={6}>
              {unit.parentSource === 'manual' && <Checkbox value="parent" label={t('studio.departments.parent')} />}
              {unit.headSource === 'manual' && <Checkbox value="head" label={t('studio.departments.head')} />}
            </Group>
          </Checkbox.Group>
        )}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={!name.trim() || !codeValid || !shortValid}>
            {t('studio.departments.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
