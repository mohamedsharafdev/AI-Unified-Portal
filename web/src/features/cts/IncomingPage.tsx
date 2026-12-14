import { Alert, Button, Card, FileInput, Group, SegmentedControl, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { IconInbox, IconPaperclip } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage } from '../../components/QueryState';
import { uploadFile } from '../service/AttachmentField';
import classes from './IncomingPage.module.css';
import { RecipientPicker, useCtsParties } from './RecipientPicker';
import { memoPath, type MemoView, type Target } from './types';

const today = () => new Date().toISOString().slice(0, 10);

/**
 * The incoming mail clerk registers a letter that came from an external party: their reference
 * and date, the subject, who it goes to, and the scan. It is sent on at once with an IN/YEAR/N
 * reference; each recipient finds it in their To-Do.
 */
export function IncomingPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const navigate = useNavigate();
  const parties = useCtsParties();
  const [partyId, setPartyId] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [date, setDate] = useState(today);
  const [subject, setSubject] = useState('');
  const [to, setTo] = useState<Target[]>([]);
  const [cc, setCc] = useState<Target[]>([]);
  const [priority, setPriority] = useState('4');
  const [classification, setClassification] = useState('normal');
  const [due, setDue] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ar = i18n.language === 'ar';
  const ready = partyId && ref.trim() && date && subject.trim() && to.length > 0;

  const register = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const v = await api.post<MemoView>('/cts/incoming', {
        partyId,
        externalRef: ref.trim(),
        externalDate: date,
        subject: subject.trim(),
        to,
        cc,
        priority: Number(priority),
        classification,
        dueAt: due ? new Date(`${due}T12:00:00Z`).toISOString() : null,
      });
      for (const f of files) await uploadFile(api, f, v.id);
      notify(t('cts.incoming.registered'), 'green');
      navigate(memoPath(v.id), { replace: true });
    } catch (e) {
      setError(errorMessage(e, t));
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={t('cts.incoming.title')} subtitle={t('cts.incoming.subtitle')} lead={<IconInbox size={28} className={classes.lead} aria-hidden />} />
      <Card className={classes.card}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void register();
          }}
        >
          <Stack gap="md">
            <Text fw={600} size="sm" className={classes.section}>
              {t('cts.incoming.fromSection')}
            </Text>
            <Select
              label={t('cts.incoming.party')}
              description={t('cts.incoming.partyHint')}
              required
              searchable
              data={(parties.data ?? []).map((p) => ({ value: p.id, label: (ar && p.nameAr) || p.name }))}
              value={partyId}
              onChange={setPartyId}
              nothingFoundMessage={t('cts.pick.nothing')}
            />
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextInput label={t('cts.incoming.ref')} required value={ref} onChange={(e) => setRef(e.currentTarget.value)} maxLength={100} dir="ltr" />
              <TextInput type="date" label={t('cts.incoming.date')} required value={date} max={today()} onChange={(e) => setDate(e.currentTarget.value)} />
            </SimpleGrid>
            <TextInput
              label={t('cts.details.subject')}
              required
              value={subject}
              onChange={(e) => setSubject(e.currentTarget.value)}
              maxLength={160}
              dir="auto"
            />

            <Text fw={600} size="sm" className={classes.section}>
              {t('cts.incoming.toSection')}
            </Text>
            <RecipientPicker
              people
              label={t('cts.details.to')}
              description={t('cts.incoming.toHint')}
              required
              value={to}
              exclude={cc}
              onChange={setTo}
              placeholder={t('cts.pick.placeholderBoth')}
            />
            <RecipientPicker people label={t('cts.details.cc')} value={cc} exclude={to} onChange={setCc} placeholder={t('cts.pick.placeholderBoth')} />
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <div>
                <Text size="sm" fw={500} mb={4} id="in-priority">
                  {t('cts.details.priority')}
                </Text>
                <SegmentedControl
                  fullWidth
                  aria-labelledby="in-priority"
                  value={priority}
                  onChange={setPriority}
                  data={[
                    { value: '4', label: t('cts.priority.normal') },
                    { value: '2', label: t('cts.priority.high') },
                    { value: '1', label: t('cts.priority.urgent') },
                  ]}
                />
              </div>
              <div>
                <Text size="sm" fw={500} mb={4} id="in-privacy">
                  {t('cts.details.privacy')}
                </Text>
                <SegmentedControl
                  fullWidth
                  aria-labelledby="in-privacy"
                  value={classification}
                  onChange={setClassification}
                  data={(['normal', 'confidential', 'restricted'] as const).map((c) => ({ value: c, label: t(`cts.privacy.${c}`) }))}
                />
              </div>
            </SimpleGrid>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextInput type="date" label={t('cts.details.due')} value={due} min={today()} onChange={(e) => setDue(e.currentTarget.value)} />
              <FileInput
                label={t('cts.incoming.scan')}
                description={t('cts.incoming.scanHint')}
                multiple
                clearable={false}
                accept="application/pdf,image/*"
                leftSection={<IconPaperclip size={16} />}
                value={files}
                onChange={setFiles}
                placeholder={t('cts.incoming.scanPlaceholder')}
              />
            </SimpleGrid>
            {error && (
              <Alert color="red" role="alert">
                {error}
              </Alert>
            )}
            <Group justify="flex-end" gap="sm">
              <Button variant="default" onClick={() => navigate(-1)}>
                {t('app.cancel')}
              </Button>
              <Button type="submit" disabled={!ready} loading={busy} leftSection={<IconInbox size={18} />}>
                {t('cts.incoming.register')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Card>
    </>
  );
}
