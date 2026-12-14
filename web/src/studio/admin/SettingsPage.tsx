import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ColorInput,
  CopyButton,
  FileButton,
  Group,
  Select,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { IconCheck, IconCopy, IconPhoto, IconTrash, IconWorldCheck } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AiProvider, AiStatus } from '../../api/types';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate, formatDateTime } from '../../app/format';
import { logoUrl, useBranding } from '../../app/branding';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { type Accent, ACCENTS, isCustomAccent } from '../../theme/accents';
import { contrastOnWhite, HEX, paletteFrom } from '../../theme/palette';
import { OtherHours } from './OtherHours';
import { SignInSettings } from './SignInSettings';
import classes from '../Studio.module.css';
import { Muted, usePeopleAdmin } from './AdminShared';

type Day = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
interface Settings {
  slug: string;
  portalName: string | null;
  portalNameAr: string | null;
  /** A named accent, or the organisation's own colour as #rrggbb. */
  accent: string;
  logoVersion: string | null;
  customDomain: string | null;
  domainToken: string | null;
  domainVerifiedAt: string | null;
  calendar: { timezone: string; workingHours: Partial<Record<Day, [string, string][]>>; holidays: { day: string; name: string }[] } | null;
}

const DAYS: Day[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const KEY = ['studio', 'settings'];

function Section({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <Card className={classes.panel} component="section" aria-labelledby={id}>
      <Stack gap="sm">
        <Stack gap={2}>
          <Title order={2} size="h4" id={id}>
            {title}
          </Title>
          {hint && <Muted>{hint}</Muted>}
        </Stack>
        {children}
      </Stack>
    </Card>
  );
}

/** One place for what makes the portal the organisation's own: name, logo, colour, domain, working week and holidays. */
export function SettingsPage() {
  const { t } = useTranslation();
  const { api } = useSession();
  const { admin, loading } = usePeopleAdmin();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<Settings>('/studio/settings'), enabled: admin });
  return (
    <>
      <PageHeader back={{ to: '/studio', label: t('studio.title') }} title={t('studio.settings.title')} subtitle={t('studio.settings.subtitle')} />
      {!loading && !admin ? (
        <Card className={classes.panel}>
          <EmptyState title={t('studio.settings.adminOnly')} />
        </Card>
      ) : (
        <QueryState isLoading={q.isLoading || loading} error={q.error} retry={() => void q.refetch()}>
          {q.data && (
            <div className={classes.adminGrid}>
              <Stack gap="md">
                <NameAndLogo s={q.data} />
                <Colour s={q.data} />
                <Domain s={q.data} />
                <Section id="set-signin" title={t('studio.settings.signin.title')} hint={t('studio.settings.signin.hint')}>
                  <SignInSettings />
                </Section>
              </Stack>
              <Stack gap="md">
                <WorkingWeek s={q.data} />
                <Section id="set-hours" title={t('studio.settings.hours.title')} hint={t('studio.settings.hours.hint')}>
                  <OtherHours zones={zones()} defaultZone={q.data.calendar?.timezone ?? 'Asia/Dubai'} />
                </Section>
                <Holidays s={q.data} />
                <AiAssistant />
              </Stack>
            </div>
          )}
        </QueryState>
      )}
    </>
  );
}

/** Saves through the API, refreshes the page data and the live branding. */
function useSave() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { setBranding } = useBranding();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<Settings>, done?: string) => {
    setBusy(key);
    try {
      const next = await fn();
      qc.setQueryData(KEY, next);
      setBranding({ portalName: next.portalName, portalNameAr: next.portalNameAr, accent: next.accent, logoVersion: next.logoVersion });
      if (done) notify(done, 'green');
      return next;
    } catch (e) {
      notify(errorMessage(e, t), 'red');
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

function NameAndLogo({ s }: { s: Settings }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const { busy, run } = useSave();
  const [en, setEn] = useState(s.portalName ?? '');
  const [ar, setAr] = useState(s.portalNameAr ?? '');
  const changed = en !== (s.portalName ?? '') || ar !== (s.portalNameAr ?? '');
  return (
    <Section id="set-name" title={t('studio.settings.nameTitle')} hint={t('studio.settings.nameHint')}>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <TextInput label={t('studio.settings.nameEn')} placeholder={t('app.name')} value={en} onChange={(e) => setEn(e.currentTarget.value)} maxLength={80} />
        <TextInput label={t('studio.settings.nameAr')} placeholder="مسار" value={ar} onChange={(e) => setAr(e.currentTarget.value)} maxLength={80} dir="rtl" />
      </SimpleGrid>
      <Group justify="flex-end">
        <Button
          disabled={!changed}
          loading={busy === 'name'}
          onClick={() => void run('name', () => api.put('/studio/settings/branding', { portalName: en, portalNameAr: ar }), t('studio.settings.saved'))}
        >
          {t('studio.common.save')}
        </Button>
      </Group>
      <Group gap="md" wrap="nowrap" align="center">
        <div className={classes.logoBox}>
          {s.logoVersion ? <img src={logoUrl(s.slug, s.logoVersion)} alt={t('studio.settings.logoAlt')} /> : <IconPhoto size={28} stroke={1.5} aria-hidden />}
        </div>
        <Stack gap={6} miw={0}>
          <Text fw={500}>{t('studio.settings.logo')}</Text>
          <Muted>{t('studio.settings.logoHint')}</Muted>
          <Group gap="xs">
            <FileButton
              accept="image/png,image/jpeg,image/webp"
              onChange={(f) => f && void run('logo', () => api.putFile('/studio/settings/logo', f), t('studio.settings.logoSaved'))}
            >
              {(props) => (
                <Button {...props} variant="default" loading={busy === 'logo'}>
                  {s.logoVersion ? t('studio.settings.replaceLogo') : t('studio.settings.uploadLogo')}
                </Button>
              )}
            </FileButton>
            {s.logoVersion && (
              <Button
                variant="subtle"
                color="red"
                leftSection={<IconTrash size={16} aria-hidden />}
                loading={busy === 'removeLogo'}
                onClick={() =>
                  void run(
                    'removeLogo',
                    () => api.delete('/studio/settings/logo').then(() => api.get<Settings>('/studio/settings')),
                    t('studio.settings.logoRemoved'),
                  )
                }
              >
                {t('studio.settings.removeLogo')}
              </Button>
            )}
          </Group>
        </Stack>
      </Group>
    </Section>
  );
}

function Colour({ s }: { s: Settings }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const { busy, run } = useSave();
  const own = isCustomAccent(s.accent) ? s.accent : null;
  const [hex, setHex] = useState(own ?? '');
  const value = hex.trim().toLowerCase();
  const valid = HEX.test(value);
  const preview = valid ? paletteFrom(value) : null;
  const save = (accent: string) => void run('accent', () => api.put('/studio/settings/branding', { accent }), t('studio.settings.saved'));
  return (
    <Section id="set-colour" title={t('studio.settings.colourTitle')} hint={t('studio.settings.colourHint')}>
      <div className={classes.swatches} role="radiogroup" aria-labelledby="set-colour">
        {(Object.keys(ACCENTS) as Accent[]).map((a) => {
          const on = s.accent === a;
          return (
            <UnstyledButton
              key={a}
              role="radio"
              aria-checked={on}
              disabled={busy !== null}
              className={classes.swatch}
              data-active={on || undefined}
              onClick={() => !on && save(a)}
            >
              <span className={classes.swatchChip} style={{ background: ACCENTS[a][7] }} aria-hidden>
                {on && <IconCheck size={16} color="#fff" />}
              </span>
              <Text size="sm" fw={on ? 600 : 400}>
                {t(`studio.settings.accent.${a}`)}
              </Text>
            </UnstyledButton>
          );
        })}
        {own && (
          <UnstyledButton role="radio" aria-checked className={classes.swatch} data-active>
            <span className={classes.swatchChip} style={{ background: paletteFrom(own).tuple[7] }} aria-hidden>
              <IconCheck size={16} color="#fff" />
            </span>
            <Text size="sm" fw={600}>
              {t('studio.settings.ownColour')}
            </Text>
          </UnstyledButton>
        )}
      </div>
      <div className={classes.ownColour}>
        <Text fw={600} size="sm" id="set-own-colour">
          {t('studio.settings.ownColourTitle')}
        </Text>
        <Muted>{t('studio.settings.ownColourHint')}</Muted>
        <Group align="flex-end" gap="sm" wrap="wrap">
          <ColorInput
            label={t('studio.settings.ownColourCode')}
            placeholder="#1e3a8a"
            format="hex"
            eyeDropperButtonProps={{ 'aria-label': t('studio.settings.pickFromScreen') }}
            value={hex}
            onChange={setHex}
            error={value && !valid ? t('studio.settings.ownColourInvalid') : undefined}
            dir="ltr"
            style={{ flex: '1 1 12rem', maxWidth: '16rem' }}
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
          />
          <Button onClick={() => save(value)} disabled={!valid || value === s.accent} loading={busy === 'accent'}>
            {t('studio.settings.ownColourUse')}
          </Button>
        </Group>
        {preview && (
          <div className={classes.colourPreview} aria-live="polite">
            <span className={classes.previewButton} style={{ background: preview.tuple[6] }}>
              {t('studio.settings.previewButton')}
            </span>
            <span className={classes.previewLink} style={{ color: preview.tuple[7] }}>
              {t('studio.settings.previewLink')}
            </span>
            <span className={classes.previewTint} style={{ background: preview.tuple[0], color: preview.tuple[8] }}>
              {t('studio.settings.previewTint')}
            </span>
            <Text size="sm" c="var(--app-text-muted)" dir="ltr">
              {t('studio.settings.contrast', { ratio: contrastOnWhite(preview.tuple[6]).toFixed(1) })}
            </Text>
          </div>
        )}
        {preview?.adjusted && (
          <Alert color="blue" variant="light">
            {t('studio.settings.ownColourAdjusted', { hex: preview.tuple[6] })}
          </Alert>
        )}
        {preview?.warm && (
          <Alert color="yellow" variant="light">
            {t('studio.settings.ownColourWarm')}
          </Alert>
        )}
      </div>
    </Section>
  );
}

function Domain({ s }: { s: Settings }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const { busy, run } = useSave();
  const [value, setValue] = useState(s.customDomain ?? '');
  const changed = value.trim().toLowerCase() !== (s.customDomain ?? '');
  const record = s.customDomain ? `_portal-verify.${s.customDomain}` : '';
  return (
    <Section id="set-domain" title={t('studio.settings.domainTitle')} hint={t('studio.settings.domainHint', { slug: s.slug })}>
      <Group align="flex-end" gap="sm" wrap="wrap">
        <TextInput
          label={t('studio.settings.domain')}
          placeholder="portal.example.com"
          value={value}
          onChange={(e) => setValue(e.currentTarget.value)}
          dir="ltr"
          style={{ flex: '1 1 16rem' }}
        />
        <Button
          disabled={!changed}
          loading={busy === 'domain'}
          onClick={() => void run('domain', () => api.put('/studio/settings/domain', { domain: value.trim() || null }), t('studio.settings.saved'))}
        >
          {t('studio.common.save')}
        </Button>
      </Group>
      {s.customDomain &&
        (s.domainVerifiedAt ? (
          <Group gap="xs">
            <Badge color="green" variant="light" leftSection={<IconWorldCheck size={12} aria-hidden />}>
              {t('studio.settings.verified')}
            </Badge>
            <Muted>{formatDateTime(s.domainVerifiedAt, i18n.language)}</Muted>
          </Group>
        ) : (
          <Alert color="yellow" variant="light" title={t('studio.settings.verifyTitle')}>
            <Stack gap="xs">
              <Text size="sm">{t('studio.settings.verifyHint')}</Text>
              <DnsValue label={t('studio.settings.recordName')} value={record} />
              <DnsValue label={t('studio.settings.recordValue')} value={s.domainToken ?? ''} />
              <Group>
                <Button
                  variant="default"
                  loading={busy === 'verify'}
                  onClick={async () => {
                    const r = await run('verify', () => api.post('/studio/settings/domain/verify'));
                    if (r)
                      notify(r.domainVerifiedAt ? t('studio.settings.verifiedNow') : t('studio.settings.notFoundYet'), r.domainVerifiedAt ? 'green' : 'yellow');
                  }}
                >
                  {t('studio.settings.checkNow')}
                </Button>
              </Group>
            </Stack>
          </Alert>
        ))}
    </Section>
  );
}

function DnsValue({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  return (
    <Stack gap={4}>
      <Text size="sm" c="var(--app-text-muted)">
        {label}
      </Text>
      <Group gap="xs" wrap="nowrap" align="center" className={classes.dnsValue}>
        <Text size="sm" className={classes.mono} dir="ltr" style={{ overflowWrap: 'anywhere', flex: 1 }}>
          {value}
        </Text>
        <CopyButton value={value}>
          {({ copied, copy }) => (
            <ActionIcon variant="subtle" size="lg" onClick={copy} aria-label={copied ? t('studio.settings.copied') : `${t('studio.settings.copy')}: ${label}`}>
              {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
            </ActionIcon>
          )}
        </CopyButton>
      </Group>
    </Stack>
  );
}

const zones = (): string[] => {
  const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  return all.length ? all : ['Asia/Dubai', 'Asia/Riyadh', 'Asia/Qatar', 'Asia/Kuwait', 'Asia/Bahrain', 'Asia/Muscat', 'Africa/Cairo', 'Europe/London', 'UTC'];
};

function WorkingWeek({ s }: { s: Settings }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const { busy, run } = useSave();
  const wh = s.calendar?.workingHours ?? {};
  const first = Object.values(wh).find((r) => r && r.length)?.[0] ?? ['08:00', '16:00'];
  const [days, setDays] = useState<Day[]>(DAYS.filter((d) => wh[d]?.length) as Day[]);
  const [from, setFrom] = useState(first[0]);
  const [to, setTo] = useState(first[1]);
  const [tz, setTz] = useState(s.calendar?.timezone ?? 'Asia/Dubai');
  const [options] = useState(zones);
  const badRange = !(from < to);
  const save = () => {
    const workingHours = Object.fromEntries(days.map((d) => [d, [[from, to]]]));
    void run('calendar', () => api.put('/studio/settings/calendar', { timezone: tz, workingHours }), t('studio.settings.saved'));
  };
  return (
    <Section id="set-week" title={t('studio.settings.weekTitle')} hint={t('studio.settings.weekHint')}>
      <Checkbox.Group label={t('studio.settings.workingDays')} value={days} onChange={(v) => setDays(DAYS.filter((d) => v.includes(d)))}>
        <Group gap="sm" mt={6}>
          {DAYS.map((d) => (
            <Checkbox key={d} value={d} label={t(`studio.settings.days.${d}`)} />
          ))}
        </Group>
      </Checkbox.Group>
      <SimpleGrid cols={{ base: 2 }} spacing="sm">
        <TextInput type="time" label={t('studio.settings.from')} value={from} onChange={(e) => setFrom(e.currentTarget.value)} />
        <TextInput
          type="time"
          label={t('studio.settings.to')}
          value={to}
          onChange={(e) => setTo(e.currentTarget.value)}
          error={badRange ? t('studio.settings.badRange') : undefined}
        />
      </SimpleGrid>
      <Select label={t('studio.settings.timezone')} data={options} value={tz} onChange={(v) => v && setTz(v)} searchable allowDeselect={false} dir="ltr" />
      <Group justify="flex-end">
        <Button disabled={!days.length || badRange} loading={busy === 'calendar'} onClick={save}>
          {t('studio.common.save')}
        </Button>
      </Group>
    </Section>
  );
}

function Holidays({ s }: { s: Settings }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const { busy, run } = useSave();
  const [day, setDay] = useState('');
  const [name, setName] = useState('');
  const holidays = s.calendar?.holidays ?? [];
  const upcoming = holidays.filter((h) => h.day >= new Date().toISOString().slice(0, 10));
  const past = holidays.length - upcoming.length;
  return (
    <Section id="set-holidays" title={t('studio.settings.holidaysTitle')} hint={t('studio.settings.holidaysHint')}>
      {!s.calendar ? (
        <Muted>{t('studio.settings.weekFirst')}</Muted>
      ) : (
        <>
          {upcoming.length ? (
            <ul className={classes.plainList} aria-label={t('studio.settings.holidaysTitle')}>
              {upcoming.map((h) => (
                <li key={h.day}>
                  <Stack gap={0} style={{ flex: 1 }} miw={0}>
                    <Text size="sm" fw={500}>
                      <bdi>{h.name}</bdi>
                    </Text>
                    <Text size="xs" c="var(--app-text-muted)">
                      {formatDate(h.day, i18n.language)}
                    </Text>
                  </Stack>
                  <Button
                    variant="subtle"
                    color="red"
                    size="compact-md"
                    loading={busy === `rm-${h.day}`}
                    onClick={() =>
                      void run(`rm-${h.day}`, () => api.delete(`/studio/settings/holidays/${h.day}`).then(() => api.get<Settings>('/studio/settings')))
                    }
                    aria-label={`${t('studio.common.remove')} ${h.name}`}
                  >
                    {t('studio.common.remove')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <Muted>{t('studio.settings.noHolidays')}</Muted>
          )}
          {past > 0 && <Muted>{t('studio.settings.pastHolidays', { count: past })}</Muted>}
          <Group align="flex-end" gap="sm" wrap="wrap">
            <TextInput
              type="date"
              label={t('studio.settings.holidayDate')}
              value={day}
              onChange={(e) => setDay(e.currentTarget.value)}
              style={{ flex: '0 1 11rem' }}
            />
            <TextInput
              label={t('studio.settings.holidayName')}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              maxLength={200}
              style={{ flex: '1 1 12rem' }}
            />
            <Button
              variant="default"
              disabled={!day || !name.trim()}
              loading={busy === 'holiday'}
              onClick={async () => {
                const r = await run('holiday', () => api.put('/studio/settings/holidays', { day, name }), t('studio.settings.holidayAdded'));
                if (r) {
                  setDay('');
                  setName('');
                }
              }}
            >
              {t('studio.settings.addHoliday')}
            </Button>
          </Group>
        </>
      )}
    </Section>
  );
}

/** Which AI service reads scanned documents and answers "Ask AI" searches. Keys stay on the server. */
function AiAssistant() {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['ai', 'status'], queryFn: () => api.get<AiStatus>('/ai/status') });
  const [busy, setBusy] = useState(false);
  const s = q.data;
  const choose = async (provider: AiProvider) => {
    if (!s) return;
    setBusy(true);
    try {
      qc.setQueryData(['ai', 'status'], await api.put<AiStatus>('/studio/settings/ai', { provider, version: s.version }));
      notify(t('studio.settings.aiSaved'), 'green');
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section id="set-ai" title={t('studio.settings.aiTitle')} hint={t('studio.settings.aiHint')}>
      {s && (
        <>
          <SegmentedControl
            fullWidth
            value={s.provider}
            disabled={busy}
            onChange={(v) => void choose(v as AiProvider)}
            aria-labelledby="set-ai"
            data={[
              { value: 'off', label: t('studio.settings.aiOff') },
              { value: 'anthropic', label: 'Claude', disabled: !s.available.anthropic },
              { value: 'azure_openai', label: 'Azure OpenAI', disabled: !s.available.azure_openai },
            ]}
          />
          <Group gap="xs">
            <Badge variant="light" color={s.available.anthropic ? 'green' : 'gray'}>
              Claude · {s.available.anthropic ? t('studio.settings.aiKeyOn') : t('studio.settings.aiKeyOff')}
            </Badge>
            <Badge variant="light" color={s.available.azure_openai ? 'green' : 'gray'}>
              Azure OpenAI · {s.available.azure_openai ? t('studio.settings.aiKeyOn') : t('studio.settings.aiKeyOff')}
            </Badge>
          </Group>
          <Muted>{t('studio.settings.aiKeysHint')}</Muted>
        </>
      )}
    </Section>
  );
}
