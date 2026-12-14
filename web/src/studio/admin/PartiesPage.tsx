import { ActionIcon, Badge, Button, Card, Group, Modal, SegmentedControl, Select, SimpleGrid, Stack, Switch, Text, Textarea, TextInput } from '@mantine/core';
import {
  IconBuildingBank,
  IconBuildingCommunity,
  IconBuildingFactory2,
  IconBuildingSkyscraper,
  IconGavel,
  IconPencil,
  IconPlus,
  IconSearch,
  IconWorld,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import classes from '../Studio.module.css';
import { Muted } from './AdminShared';
import css from './PartiesPage.module.css';

const KINDS = ['ministry', 'government', 'company', 'bank', 'court', 'other'] as const;
type Kind = (typeof KINDS)[number];
const KIND_ICON: Record<Kind, ReactNode> = {
  ministry: <IconBuildingCommunity size={18} />,
  government: <IconWorld size={18} />,
  company: <IconBuildingSkyscraper size={18} />,
  bank: <IconBuildingBank size={18} />,
  court: <IconGavel size={18} />,
  other: <IconBuildingFactory2 size={18} />,
};

export interface PartyDetail {
  id: string;
  name: string;
  nameAr: string | null;
  kind: Kind;
  shortCode: string | null;
  email: string | null;
  contact: string;
  address: string;
  active: boolean;
  letters: number;
}

const KEY = ['cts', 'parties', 'admin'];

/**
 * External parties (ministries, companies, banks...): who outgoing memos go to and incoming
 * letters come from. Correspondence admins keep the list; a party is switched off, never deleted.
 */
export function PartiesPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const list = useQuery({ queryKey: KEY, queryFn: () => api.get<PartyDetail[]>('/cts/parties/admin') });
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<string>('all');
  const [show, setShow] = useState<'active' | 'all'>('active');
  const [editing, setEditing] = useState<{ party?: PartyDetail } | null>(null);
  const ar = i18n.language === 'ar';
  const needle = q.trim().toLowerCase();
  const rows = (list.data ?? [])
    .filter((p) => show === 'all' || p.active)
    .filter((p) => kind === 'all' || p.kind === kind)
    .filter((p) => !needle || [p.name, p.nameAr ?? '', p.shortCode ?? '', p.email ?? ''].some((s) => s.toLowerCase().includes(needle)));
  const main = (p: PartyDetail) => (ar && p.nameAr) || p.name;
  const other = (p: PartyDetail) => (ar ? p.name : p.nameAr);

  return (
    <>
      <PageHeader
        back={{ to: '/studio', label: t('studio.title') }}
        title={t('cts.parties.title')}
        subtitle={t('cts.parties.subtitle')}
        actions={
          list.data && (
            <Button leftSection={<IconPlus size={18} />} onClick={() => setEditing({})}>
              {t('cts.parties.add')}
            </Button>
          )
        }
      />
      <QueryState isLoading={list.isLoading} error={list.error} retry={() => void list.refetch()}>
        <Card className={classes.panel}>
          <Stack gap="md">
            <div className={css.filters}>
              <TextInput
                leftSection={<IconSearch size={16} />}
                placeholder={t('cts.parties.search')}
                aria-label={t('cts.parties.search')}
                value={q}
                onChange={(e) => setQ(e.currentTarget.value)}
              />
              <Select
                aria-label={t('cts.parties.kind')}
                data={[{ value: 'all', label: t('cts.parties.allKinds') }, ...KINDS.map((k) => ({ value: k, label: t(`cts.parties.kinds.${k}`) }))]}
                value={kind}
                onChange={(v) => setKind(v ?? 'all')}
                allowDeselect={false}
              />
              <SegmentedControl
                value={show}
                onChange={(v) => setShow(v as 'active' | 'all')}
                data={[
                  { value: 'active', label: t('cts.parties.inUse') },
                  { value: 'all', label: t('cts.parties.all') },
                ]}
              />
            </div>
            <Muted>{t('cts.parties.count', { count: rows.length })}</Muted>
            {rows.length === 0 ? (
              <Text c="var(--app-text-muted)" ta="center" py="xl">
                {list.data?.length ? t('cts.parties.noMatch') : t('cts.parties.empty')}
              </Text>
            ) : (
              <ul className={css.list} aria-label={t('cts.parties.title')}>
                {rows.map((p) => (
                  <li key={p.id} className={css.item} data-off={!p.active || undefined}>
                    <span className={css.icon} aria-hidden>
                      {KIND_ICON[p.kind]}
                    </span>
                    <div className={css.text}>
                      <Group gap={6} wrap="wrap">
                        <Text fw={600} size="sm">
                          <bdi>{main(p)}</bdi>
                        </Text>
                        {p.shortCode && (
                          <Badge size="sm" variant="light" color="gray" className={css.code}>
                            {p.shortCode}
                          </Badge>
                        )}
                        {!p.active && (
                          <Badge size="sm" variant="light" color="red">
                            {t('cts.parties.off')}
                          </Badge>
                        )}
                      </Group>
                      <Text size="sm" c="var(--app-text-muted)">
                        {[other(p), t(`cts.parties.kinds.${p.kind}`), p.email, t('cts.parties.letters', { count: p.letters })].filter(Boolean).join(' · ')}
                      </Text>
                    </div>
                    <ActionIcon variant="subtle" color="gray" onClick={() => setEditing({ party: p })} aria-label={t('cts.parties.editIt', { name: main(p) })}>
                      <IconPencil size={18} />
                    </ActionIcon>
                  </li>
                ))}
              </ul>
            )}
          </Stack>
        </Card>
      </QueryState>
      {editing && <PartyDialog party={editing.party} onClose={() => setEditing(null)} />}
    </>
  );
}

function PartyDialog({ party, onClose }: { party?: PartyDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: party?.name ?? '',
    nameAr: party?.nameAr ?? '',
    kind: party?.kind ?? ('ministry' as Kind),
    shortCode: party?.shortCode ?? '',
    email: party?.email ?? '',
    contact: party?.contact ?? '',
    address: party?.address ?? '',
    active: party?.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { ...f, nameAr: f.nameAr.trim() || null, shortCode: f.shortCode.trim() || null, email: f.email.trim() || null };
      if (party) await api.put(`/cts/parties/${party.id}`, body);
      else await api.post('/cts/parties', body);
      await qc.invalidateQueries({ queryKey: ['cts', 'parties'] });
      notify(t(party ? 'cts.parties.saved' : 'cts.parties.added', { name: f.name.trim() }), 'green');
      onClose();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={party ? t('cts.parties.edit') : t('cts.parties.add')} size="lg" closeButtonProps={{ 'aria-label': t('app.close') }}>
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput label={t('cts.parties.name')} value={f.name} onChange={(e) => set('name', e.currentTarget.value)} required maxLength={200} dir="auto" />
          <TextInput label={t('cts.parties.nameAr')} value={f.nameAr} onChange={(e) => set('nameAr', e.currentTarget.value)} maxLength={200} dir="rtl" />
          <Select
            label={t('cts.parties.kind')}
            data={KINDS.map((k) => ({ value: k, label: t(`cts.parties.kinds.${k}`) }))}
            value={f.kind}
            onChange={(v) => v && set('kind', v as Kind)}
            allowDeselect={false}
          />
          <TextInput
            label={t('cts.parties.shortCode')}
            description={t('cts.parties.shortCodeHint')}
            value={f.shortCode}
            onChange={(e) => set('shortCode', e.currentTarget.value.toUpperCase())}
            maxLength={20}
            dir="ltr"
          />
          <TextInput
            label={t('cts.parties.email')}
            type="email"
            value={f.email}
            onChange={(e) => set('email', e.currentTarget.value)}
            maxLength={254}
            dir="ltr"
          />
          <TextInput label={t('cts.parties.contact')} value={f.contact} onChange={(e) => set('contact', e.currentTarget.value)} maxLength={200} dir="auto" />
        </SimpleGrid>
        <Textarea
          label={t('cts.parties.address')}
          value={f.address}
          onChange={(e) => set('address', e.currentTarget.value)}
          maxLength={500}
          autosize
          minRows={2}
          dir="auto"
        />
        {party && (
          <Switch
            label={t('cts.parties.activeLabel')}
            description={t('cts.parties.activeHint')}
            checked={f.active}
            onChange={(e) => set('active', e.currentTarget.checked)}
          />
        )}
        {error && (
          <Text c="red" size="sm" role="alert">
            {error}
          </Text>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={!f.name.trim()}>
            {party ? t('studio.common.save') : t('cts.parties.add')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
