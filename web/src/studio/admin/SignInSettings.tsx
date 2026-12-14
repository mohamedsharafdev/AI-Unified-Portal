import { Alert, Anchor, Badge, Button, Group, List, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { IconCircleCheck, IconPlugConnected, IconShieldCheck } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage, QueryState } from '../../components/QueryState';
import { Muted } from './AdminShared';

interface SignIn {
  id: string;
  protocol: string;
  issuer: string;
  audience: string;
  jwksUri: string;
  subjectClaim: string;
  clientId: string | null;
  scope: string | null;
  directoryUrl: string | null;
  active: boolean;
  version: number;
  updatedAt: string;
}
interface TestResult {
  ok: boolean;
  jwksUri: string | null;
  authorizationEndpoint: string | null;
  keys: number;
  error: string | null;
}

const KEY = ['studio', 'settings', 'signin'];

/**
 * Single sign-on: the organisation's identity provider (Entra ID or any OpenID Connect provider;
 * SAML through a broker such as Keycloak). Saved only after the provider answers with its keys.
 */
export function SignInSettings() {
  const { t } = useTranslation();
  const { api } = useSession();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<SignIn | null>('/studio/settings/signin') });
  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
      {q.data === null ? <Muted>{t('studio.settings.signin.none')}</Muted> : q.data && <SignInForm key={q.data.version} s={q.data} />}
    </QueryState>
  );
}

function SignInForm({ s }: { s: SignIn }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [f, setF] = useState({
    issuer: s.issuer,
    clientId: s.clientId ?? '',
    audience: s.audience,
    scope: s.scope ?? '',
    directoryUrl: s.directoryUrl ?? '',
  });
  const [test, setTest] = useState<(TestResult & { issuer: string }) | null>(null);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const changed =
    f.issuer !== s.issuer ||
    f.clientId !== (s.clientId ?? '') ||
    f.audience !== s.audience ||
    f.scope !== (s.scope ?? '') ||
    f.directoryUrl !== (s.directoryUrl ?? '');
  // A new provider is saved only after it answered for exactly this issuer.
  const tested = test?.ok && test.issuer === f.issuer.trim();
  const canSave = changed && f.clientId.trim() && f.audience.trim() && f.scope.trim() && (f.issuer === s.issuer || tested);

  const runTest = async () => {
    setBusy('test');
    setError(null);
    try {
      const r = await api.post<TestResult>('/studio/settings/signin/test', { issuer: f.issuer.trim() });
      setTest({ ...r, issuer: f.issuer.trim() });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      await api.put('/studio/settings/signin', {
        issuer: f.issuer.trim(),
        clientId: f.clientId.trim(),
        audience: f.audience.trim(),
        scope: f.scope.trim(),
        subjectClaim: s.subjectClaim,
        directoryUrl: f.directoryUrl.trim() || null,
        version: s.version,
      });
      notify(t('studio.settings.signin.saved'), 'green');
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Stack gap="sm">
      <Group gap="xs">
        <Badge variant="light" color={s.active ? 'green' : 'gray'} leftSection={<IconShieldCheck size={12} />}>
          {s.protocol.toUpperCase()} · {s.active ? t('studio.settings.signin.active') : t('studio.settings.signin.inactive')}
        </Badge>
        <Text size="xs" c="dimmed">
          {t('studio.settings.signin.changedOn', { when: formatDateTime(s.updatedAt, i18n.language) })}
        </Text>
      </Group>
      <TextInput
        label={t('studio.settings.signin.issuer')}
        description={t('studio.settings.signin.issuerHint')}
        value={f.issuer}
        onChange={(e) => set('issuer', e.currentTarget.value)}
        dir="ltr"
        required
      />
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <TextInput
          label={t('studio.settings.signin.clientId')}
          value={f.clientId}
          onChange={(e) => set('clientId', e.currentTarget.value)}
          dir="ltr"
          required
        />
        <TextInput
          label={t('studio.settings.signin.audience')}
          value={f.audience}
          onChange={(e) => set('audience', e.currentTarget.value)}
          dir="ltr"
          required
        />
      </SimpleGrid>
      <TextInput
        label={t('studio.settings.signin.scope')}
        description={t('studio.settings.signin.scopeHint')}
        value={f.scope}
        onChange={(e) => set('scope', e.currentTarget.value)}
        dir="ltr"
        required
      />
      <TextInput
        label={t('studio.settings.signin.directory')}
        description={t('studio.settings.signin.directoryHint')}
        value={f.directoryUrl}
        onChange={(e) => set('directoryUrl', e.currentTarget.value)}
        dir="ltr"
        placeholder="https://graph.microsoft.com/v1.0"
      />
      {test && (
        <Alert
          color={test.ok ? 'green' : 'red'}
          variant="light"
          icon={test.ok ? <IconCircleCheck size={18} /> : undefined}
          title={test.ok ? t('studio.settings.signin.testOk', { count: test.keys }) : t('studio.settings.signin.testFailed')}
          role="status"
        >
          {test.ok ? (
            <Text size="sm" dir="ltr" style={{ overflowWrap: 'anywhere' }}>
              {test.jwksUri}
            </Text>
          ) : (
            test.error
          )}
        </Alert>
      )}
      {f.issuer !== s.issuer && <Muted>{t('studio.settings.signin.issuerWarning')}</Muted>}
      {error && (
        <Alert color="red" role="alert">
          {error}
        </Alert>
      )}
      <Group justify="flex-end" gap="sm">
        <Button
          variant="default"
          leftSection={<IconPlugConnected size={16} />}
          onClick={() => void runTest()}
          loading={busy === 'test'}
          disabled={!f.issuer.trim()}
        >
          {t('studio.settings.signin.test')}
        </Button>
        <Button onClick={() => void save()} loading={busy === 'save'} disabled={!canSave}>
          {t('studio.common.save')}
        </Button>
      </Group>
      <details>
        <summary>
          <Anchor component="span" size="sm">
            {t('studio.settings.signin.samlTitle')}
          </Anchor>
        </summary>
        <List size="sm" mt="xs" spacing={4} type="ordered">
          {(t('studio.settings.signin.samlSteps', { returnObjects: true }) as string[]).map((step) => (
            <List.Item key={step}>{step}</List.Item>
          ))}
        </List>
      </details>
    </Stack>
  );
}
