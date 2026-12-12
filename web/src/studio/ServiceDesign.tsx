import { Alert, Anchor, Button, Card, Group, List, Modal, Select, Stack, Text, TextInput, Title, VisuallyHidden } from '@mantine/core';
import { IconAlertTriangle, IconArrowLeft, IconArrowRight, IconCheck, IconLink, IconPencil, IconPlus, IconRoute, IconSend } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatDateTime, localized } from '../app/format';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { ConfirmAction } from '../components/ConfirmAction';
import { PageHeader } from '../components/PageHeader';
import { errorMessage, QueryState } from '../components/QueryState';
import { useUserNames } from '../components/useUserNames';
import {
  can,
  type ChangeItem,
  type ChangeRequest,
  type FormVersion,
  type ServiceContent,
  type ServiceSummary,
  type StudioApp,
  type WorkflowVersion,
} from './api';
import { changeRef } from './AppPage';
import { BLANK_FLOW, createServiceDraft, designPath, TestRunCard, useChange, ValidationCard } from './ChangePage';
import { type EditorContext, type GuidedEditor, GuidedEditorContext } from './EditorShell';
import { FormDesigner } from './FormDesigner';
import { ServiceEditor, serviceBody, serviceExtension } from './ServiceEditor';
import { useStudioMe } from './StudioHome';
import { TemplatesCard } from './documents/TemplatesCard';
import { WorkflowDesigner } from './WorkflowDesigner';
import classes from './ServiceDesign.module.css';

type Step = 'details' | 'audience' | 'form' | 'approval' | 'after' | 'documents' | 'review';

/**
 * One service, designed step by step: details, who can request it, its form, its approval,
 * the Word documents it produces (optional), then send for review. Everything is saved as drafts in a change request kept in the
 * background (moving between steps saves), and a publisher still reviews and publishes it.
 */
export function ServiceDesignPage() {
  const { t, i18n } = useTranslation();
  const { id = '', versionId = '' } = useParams();
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = useChange(id);
  const me = useStudioMe();
  const c = q.data;
  const item = c?.items.find((i) => i.kind === 'service' && i.versionId === versionId);
  const designer = can(me.data, 'designer', c?.appCode);
  const { me: user } = useSession();
  // Maker-checker: a publisher reviews only what someone else made.
  const reviewer = can(me.data, 'publisher', c?.appCode) && !!c && c.createdBy !== user.id && !c.items.some((i) => i.addedBy === user.id);
  const editable = !!c && c.status === 'draft' && designer;
  const guide = useRef<GuidedEditor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const nameOf = useUserNames([c?.reviewedBy]);

  const content = item?.content as ServiceContent | undefined;
  const ext = serviceExtension(content?.sysClassName);
  const steps: Step[] = ['details', 'audience', 'form', 'approval', ...(ext ? (['after'] as const) : []), 'documents', 'review'];
  const asked = params.get('step') as Step | null;
  const step: Step = asked && steps.includes(asked) ? asked : 'details';
  const at = steps.indexOf(step);

  /** Moves to another step, saving the one being left first (and staying if that fails). */
  const goTo = async (next: Step) => {
    const g = guide.current;
    if (g?.dirty && editable) {
      setMoving(true);
      const ok = await g.save();
      setMoving(false);
      if (!ok) return;
    }
    setParams(next === 'details' ? {} : { step: next }, { replace: false });
    window.scrollTo({ top: 0 });
  };

  const act = async (path: string, done?: string) => {
    setError(null);
    try {
      await api.post(`/studio/changes/${id}/${path}`, {});
      if (done) notify(done, 'green');
      await qc.invalidateQueries({ queryKey: ['studio'] });
      return true;
    } catch (e) {
      setError(errorMessage(e, t));
      await qc.invalidateQueries({ queryKey: ['studio', 'change', id] });
      return false;
    }
  };

  const doneOf = (s: Step): boolean => {
    if (!content || !item || !c) return false;
    switch (s) {
      case 'details':
        return !!content.name && !!content.category;
      case 'audience':
        return (item.payload.audience?.length ?? 0) > 0;
      case 'form':
        return !!content.formVersionId;
      case 'approval':
      case 'after':
      case 'documents':
        return at > steps.indexOf(s);
      case 'review':
        return c.status !== 'draft';
    }
  };

  const servicePath = c && item ? `/studio/apps/${c.appCode}/services/${item.code}` : '';
  const name = content ? (i18n.language === 'ar' && content.nameAr) || content.name : '';

  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('studio.change.notFound')}>
      {c && !item && <Alert color="yellow">{t('studio.editor.itemGone')}</Alert>}
      {c && item && content && (
        <GuidedEditorContext value={guide}>
          <PageHeader
            back={{
              to: item.publishedVersionNo ? servicePath : `/studio/apps/${c.appCode}`,
              label: t(item.publishedVersionNo ? 'studio.guide.backToService' : 'studio.service.backToApp'),
            }}
            title={<bdi>{name || t('studio.kind.service')}</bdi>}
            subtitle={
              <Group gap="xs" component="span">
                <Text span size="sm" c="var(--app-text-muted)">
                  {t(item.publishedVersionNo ? 'studio.guide.changingVersion' : 'studio.guide.newService', { n: item.publishedVersionNo })}
                </Text>
                <Anchor component={Link} to={`/studio/changes/${c.id}`} size="sm">
                  {t('studio.guide.changeDetails', { ref: changeRef(c.id) })}
                </Anchor>
              </Group>
            }
            actions={
              (c.status === 'draft' || c.status === 'rejected') &&
              designer && (
                <ConfirmAction
                  label={t('studio.guide.discard')}
                  title={t('studio.guide.discardTitle')}
                  message={t('studio.guide.discardMessage')}
                  confirmLabel={t('studio.guide.discard')}
                  cancelLabel={t('app.cancel')}
                  onConfirm={async () => {
                    if (await act('withdraw')) navigate(item.publishedVersionNo ? servicePath : `/studio/apps/${c.appCode}`);
                  }}
                  buttonProps={{ variant: 'subtle' }}
                />
              )
            }
          />

          <StepNav steps={steps} current={step} doneOf={doneOf} onPick={(s) => void goTo(s)} />

          <Stack gap="lg">
            {error && (
              <Alert color="red" icon={<IconAlertTriangle size={18} />} role="alert" withCloseButton onClose={() => setError(null)}>
                {error}
              </Alert>
            )}
            <StatusBanner
              change={c}
              reviewerName={nameOf(c.reviewedBy)}
              canReview={reviewer}
              designer={designer}
              onReopen={() => void act('reopen')}
              servicePath={servicePath}
            />

            <div>
              <Title order={2} size="h3">
                {t(`studio.guide.steps.${step}`)}
              </Title>
              <Text c="var(--app-text-muted)" mb="md">
                {t(`studio.guide.intro.${step}`)}
              </Text>
              <StepBody
                key={step}
                step={step}
                ctx={{ change: c, item, editable }}
                designer={designer}
                here={`/studio/changes/${c.id}/design/${versionId}?step=documents`}
                onSubmit={() => act('validate').then((ok) => ok && act('submit', t('studio.change.submitted')))}
              />
            </div>

            <Group justify="space-between" className={classes.footer}>
              {at > 0 ? (
                <Button
                  variant="default"
                  leftSection={<IconArrowLeft size={18} className={classes.flipRtl} />}
                  onClick={() => void goTo(steps[at - 1]!)}
                  loading={moving}
                >
                  {t('studio.guide.back')}
                </Button>
              ) : (
                <span />
              )}
              {at < steps.length - 1 && (
                <Button rightSection={<IconArrowRight size={18} className={classes.flipRtl} />} onClick={() => void goTo(steps[at + 1]!)} loading={moving}>
                  {t('studio.guide.next', { step: t(`studio.guide.steps.${steps[at + 1]}`) })}
                </Button>
              )}
            </Group>
          </Stack>
        </GuidedEditorContext>
      )}
    </QueryState>
  );
}

function StepBody({
  step,
  ctx,
  designer,
  here,
  onSubmit,
}: {
  step: Step;
  ctx: EditorContext;
  designer: boolean;
  here: string;
  onSubmit: () => Promise<unknown>;
}) {
  switch (step) {
    case 'details':
      return <ServiceEditor ctx={ctx} sections={['basics']} titled={false} />;
    case 'audience':
      return <ServiceEditor ctx={ctx} sections={['audience']} titled={false} />;
    case 'after':
      return <ServiceEditor ctx={ctx} sections={['ext']} titled={false} />;
    case 'form':
      return <PartStep kind="form" ctx={ctx} />;
    case 'approval':
      return <PartStep kind="approval" ctx={ctx} />;
    case 'documents':
      // Saved and published on their own (they do not wait for this change), so they can be
      // prepared while the service is being designed and used from its first approved request.
      return <TemplatesCard app={ctx.change.appCode} code={ctx.item.code} designer={designer} embedded back={here} />;
    case 'review':
      return <ReviewStep ctx={ctx} onSubmit={onSubmit} />;
  }
}

/** The steps, in order: done ones carry a check, the current one is marked; each can be opened directly. */
function StepNav({ steps, current, doneOf, onPick }: { steps: Step[]; current: Step; doneOf: (s: Step) => boolean; onPick: (s: Step) => void }) {
  const { t } = useTranslation();
  const at = steps.indexOf(current);
  return (
    <nav aria-label={t('studio.guide.stepsLabel')} className={classes.nav}>
      <Text size="sm" c="var(--app-text-muted)" className={classes.counter}>
        {t('studio.guide.stepOf', { n: at + 1, count: steps.length })}
      </Text>
      <ol className={classes.steps}>
        {steps.map((s, i) => {
          const state = s === current ? 'current' : doneOf(s) ? 'done' : 'todo';
          return (
            <li key={s} className={classes.step} data-state={state}>
              <button type="button" className={classes.stepButton} onClick={() => onPick(s)} aria-current={s === current ? 'step' : undefined}>
                <span className={classes.marker} aria-hidden>
                  {state === 'done' ? <IconCheck size={14} stroke={3} /> : i + 1}
                </span>
                <span className={classes.label}>{t(`studio.guide.steps.${s}`)}</span>
                {state === 'done' && <VisuallyHidden>{t('studio.guide.doneSuffix')}</VisuallyHidden>}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Where the service stands in review, when it is no longer a draft being edited. */
function StatusBanner({
  change,
  reviewerName,
  canReview,
  designer,
  onReopen,
  servicePath,
}: {
  change: ChangeRequest;
  reviewerName: string;
  canReview: boolean;
  designer: boolean;
  onReopen: () => void;
  servicePath: string;
}) {
  const { t, i18n } = useTranslation();
  if (change.status === 'in_review')
    return (
      <Alert color="blue" title={t('studio.guide.inReviewTitle')}>
        <Text size="sm">{t('studio.guide.inReview', { date: formatDateTime(change.submittedAt, i18n.language) })}</Text>
        {canReview && (
          <Button component={Link} to={`/studio/changes/${change.id}`} size="compact-sm" mt="sm" me="sm">
            {t('studio.guide.reviewAndPublish')}
          </Button>
        )}
        {designer && !canReview && (
          <Button variant="default" size="compact-sm" mt="sm" leftSection={<IconPencil size={14} />} onClick={onReopen}>
            {t('studio.guide.backToDraft')}
          </Button>
        )}
      </Alert>
    );
  if (change.status === 'rejected')
    return (
      <Alert color="yellow" title={t('studio.change.reviewNote', { name: reviewerName })}>
        <Text size="sm">
          <bdi>{change.reviewComment}</bdi>
        </Text>
        {designer && (
          <Button variant="default" size="compact-sm" mt="sm" leftSection={<IconPencil size={14} />} onClick={onReopen}>
            {t('studio.guide.backToDraft')}
          </Button>
        )}
      </Alert>
    );
  if (change.status === 'published')
    return (
      <Alert color="green" title={t('studio.guide.publishedTitle')}>
        <Anchor component={Link} to={servicePath} size="sm">
          {t('studio.guide.openService')}
        </Anchor>
      </Alert>
    );
  if (change.status === 'withdrawn') return <Alert color="sand">{t('studio.guide.withdrawn')}</Alert>;
  return null;
}

/**
 * The service's form or approval. A draft in this change opens in its designer here; a
 * published one is shown with one click to change it (a new draft in the same change).
 */
function PartStep({ kind, ctx }: { kind: 'form' | 'approval'; ctx: EditorContext }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const svc = ctx.item.content as ServiceContent;
  const linked = kind === 'form' ? svc.formVersionId : svc.approvalDefinitionVersionId;
  const draft = ctx.change.items.find((i) => i.kind === kind && i.versionId === linked);
  const published = useQuery({
    queryKey: ['studio', kind, linked],
    queryFn: () => api.get<FormVersion | WorkflowVersion>(kind === 'form' ? `/studio/forms/${linked}` : `/studio/workflows/${linked}`),
    enabled: !!linked && !draft,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const me = useStudioMe();
  // A shared scenario is changed by Studio admins only (for every service at once); others may copy it.
  const sharedLocked = kind === 'approval' && !!(published.data as WorkflowVersion | undefined)?.shared && !can(me.data, 'admin');

  /** Points the service at another form or flow (or none) and keeps everything else as saved. */
  const link = async (next: ChangeRequest, versionId: string | null) => {
    const content = { ...svc, ...(kind === 'form' ? { formVersionId: versionId! } : { approvalDefinitionVersionId: versionId }) };
    const saved = await api.put<ChangeRequest>(`/studio/changes/${ctx.change.id}/items/service/${ctx.item.versionId}`, serviceBody(content, ctx.item.payload));
    qc.setQueryData(['studio', 'change', ctx.change.id], saved ?? next);
  };
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await qc.invalidateQueries({ queryKey: ['studio'] });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const copyPublished = () =>
    run(async () => {
      const p = published.data!;
      const body =
        kind === 'form' ? { code: p.code, name: p.name, schema: (p as FormVersion).schema } : { code: p.code, name: p.name, spec: (p as WorkflowVersion).spec };
      const next = await api.post<ChangeRequest>(`/studio/changes/${ctx.change.id}/${kind === 'form' ? 'forms' : 'workflows'}`, body);
      await link(next, next.items.filter((i) => i.kind === kind && i.code === p.code).at(-1)!.versionId);
    });
  const addFlow = () =>
    run(async () => {
      const code = `${ctx.item.code}-flow`;
      const next = await api.post<ChangeRequest>(`/studio/changes/${ctx.change.id}/workflows`, { code, name: `${svc.name} approval`, spec: BLANK_FLOW });
      await link(next, next.items.filter((i) => i.kind === 'approval' && i.code === code).at(-1)!.versionId);
    });
  const removeFlow = () => run(() => link(ctx.change, null));
  const linkScenario = (versionId: string) =>
    run(async () => {
      await link(ctx.change, versionId);
      setPicking(false);
    });
  /** An own copy of a shared scenario, for this service only. */
  const copyAsOwn = () =>
    run(async () => {
      const p = published.data as WorkflowVersion;
      const code = `${ctx.item.code}-flow`;
      const next = await api.post<ChangeRequest>(`/studio/changes/${ctx.change.id}/workflows`, { code, name: `${svc.name} approval`, spec: p.spec });
      await link(next, next.items.filter((i) => i.kind === 'approval' && i.code === code).at(-1)!.versionId);
    });
  const picker = kind === 'approval' && (
    <ScenarioPicker
      opened={picking}
      onClose={() => setPicking(false)}
      appCode={ctx.change.appCode}
      current={linked ?? null}
      onPick={(id) => void linkScenario(id)}
      busy={busy}
    />
  );

  const errorAlert = error && (
    <Alert color="red" icon={<IconAlertTriangle size={18} />} role="alert" mb="md" withCloseButton onClose={() => setError(null)}>
      {error}
    </Alert>
  );

  if (draft)
    return (
      <>
        {errorAlert}
        {kind === 'form' ? (
          <FormDesigner key={draft.versionId} ctx={{ ...ctx, item: draft }} />
        ) : (
          <WorkflowDesigner
            key={draft.versionId}
            ctx={{ ...ctx, item: draft }}
            actions={
              ctx.editable && (
                <Button variant="default" leftSection={<IconLink size={16} />} onClick={() => setPicking(true)} disabled={busy}>
                  {t('studio.scenarios.use')}
                </Button>
              )
            }
          />
        )}
        {picker}
        {kind === 'approval' && ctx.editable && (
          <Group gap="xs" mt="md">
            <Text size="sm" c="var(--app-text-muted)">
              {t('studio.guide.approval.noNeed')}
            </Text>
            <ConfirmAction
              label={t('studio.guide.approval.remove')}
              title={t('studio.guide.approval.removeTitle')}
              message={t('studio.guide.approval.removeMessage')}
              confirmLabel={t('studio.guide.approval.remove')}
              cancelLabel={t('app.cancel')}
              onConfirm={removeFlow}
              color="brand"
              buttonProps={{ variant: 'subtle', size: 'compact-sm' }}
            />
          </Group>
        )}
      </>
    );

  if (!linked)
    return (
      <Card className={classes.panel}>
        {errorAlert}
        <Text mb="md">{t('studio.guide.approval.none')}</Text>
        {ctx.editable && (
          <Group gap="sm">
            <Button leftSection={<IconPlus size={18} />} onClick={() => void addFlow()} loading={busy}>
              {t('studio.guide.approval.add')}
            </Button>
            <Button variant="default" leftSection={<IconLink size={18} />} onClick={() => setPicking(true)} disabled={busy}>
              {t('studio.scenarios.use')}
            </Button>
          </Group>
        )}
        {picker}
      </Card>
    );

  return (
    <QueryState isLoading={published.isLoading} error={published.error} retry={() => void published.refetch()}>
      {published.data && (
        <Card className={classes.panel}>
          {errorAlert}
          <Text mb="sm">{t(`studio.guide.${kind}.published`, { name: published.data.name, n: published.data.versionNo })}</Text>
          <PartSummary kind={kind} part={published.data} />
          {sharedLocked && (
            <Text size="sm" c="var(--app-text-muted)" mt="sm">
              {t('studio.scenarios.sharedNote')}
            </Text>
          )}
          {ctx.editable && (
            <Group gap="sm" mt="md">
              {sharedLocked ? (
                <Button leftSection={<IconPencil size={18} />} onClick={() => void copyAsOwn()} loading={busy}>
                  {t('studio.scenarios.copy')}
                </Button>
              ) : (
                <Button leftSection={<IconPencil size={18} />} onClick={() => void copyPublished()} loading={busy}>
                  {t(`studio.guide.${kind}.change`)}
                </Button>
              )}
              {kind === 'approval' && (
                <Button variant="default" leftSection={<IconLink size={18} />} onClick={() => setPicking(true)} disabled={busy}>
                  {t('studio.scenarios.useAnother')}
                </Button>
              )}
              {kind === 'approval' && (
                <Button variant="subtle" color="red" onClick={() => void removeFlow()} disabled={busy}>
                  {t('studio.guide.approval.remove')}
                </Button>
              )}
            </Group>
          )}
          {picker}
        </Card>
      )}
    </QueryState>
  );
}

/** Choose a saved approval scenario (this app's and the shared ones), with its stages shown before linking. */
function ScenarioPicker({
  opened,
  onClose,
  appCode,
  current,
  onPick,
  busy,
}: {
  opened: boolean;
  onClose: () => void;
  appCode: string;
  current: string | null;
  onPick: (versionId: string) => void;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const flows = useQuery({
    queryKey: ['studio', 'workflows', appCode],
    queryFn: () => api.get<WorkflowVersion[]>(`/studio/apps/${appCode}/workflows`),
    enabled: opened,
  });
  // The latest published version of each scenario (the list is newest first per code).
  const byCode = new Map<string, WorkflowVersion>();
  for (const v of (flows.data ?? []).filter((x) => x.status === 'published')) if (!byCode.has(v.code)) byCode.set(v.code, v);
  const options = [...byCode.values()].sort((a, b) => Number(!!b.shared) - Number(!!a.shared) || a.name.localeCompare(b.name));
  const [chosen, setChosen] = useState<string | null>(null);
  const pick = options.find((o) => o.id === chosen);
  return (
    <Modal opened={opened} onClose={onClose} title={t('studio.scenarios.pickTitle')} centered size="lg">
      <QueryState isLoading={flows.isLoading} error={flows.error} retry={() => void flows.refetch()}>
        <Stack gap="md">
          <Select
            label={t('studio.scenarios.pick')}
            placeholder={t('studio.scenarios.pickPlaceholder')}
            data={options.map((o) => ({
              value: o.id,
              label: `${o.name}${o.shared ? ` · ${t('studio.scenarios.shared')}` : ''} · ${t('studio.scenarios.stages', { count: o.spec?.stages?.length ?? 0 })}`,
              disabled: o.id === current,
            }))}
            value={chosen}
            onChange={setChosen}
            searchable
            nothingFoundMessage={t('studio.scenarios.empty')}
            leftSection={<IconRoute size={16} aria-hidden />}
            data-autofocus
          />
          {pick && (
            <List type="ordered" size="sm" spacing={4} className={classes.summary}>
              {(pick.spec?.stages ?? []).map((s, i) => (
                <List.Item key={i}>
                  <bdi>{(i18n.language === 'ar' && s.nameAr) || s.name}</bdi>
                </List.Item>
              ))}
            </List>
          )}
          <Group justify="space-between" gap="sm">
            <Anchor component={Link} to="/studio/scenarios" size="sm">
              {t('studio.scenarios.manage')}
            </Anchor>
            <Group gap="sm">
              <Button variant="default" onClick={onClose}>
                {t('app.cancel')}
              </Button>
              <Button onClick={() => pick && onPick(pick.id)} disabled={!pick} loading={busy}>
                {t('studio.scenarios.useIt')}
              </Button>
            </Group>
          </Group>
        </Stack>
      </QueryState>
    </Modal>
  );
}

/** A published form's questions, or a published flow's stages, in order. */
function PartSummary({ kind, part }: { kind: 'form' | 'approval'; part: FormVersion | WorkflowVersion }) {
  const { i18n } = useTranslation();
  const lng = i18n.language;
  const items: ReactNode[] =
    kind === 'form'
      ? (part as FormVersion).schema.fields.map((f) => localized(f.label, lng) || f.key)
      : ((part as WorkflowVersion).spec?.stages ?? []).map((s) => (lng === 'ar' && s.nameAr) || s.name);
  return (
    <List type="ordered" size="sm" spacing={4} className={classes.summary}>
      {items.map((x, i) => (
        <List.Item key={i}>
          <bdi>{x}</bdi>
        </List.Item>
      ))}
    </List>
  );
}

/** What goes to review with this service, the automatic checks, a dry run, and the send button. */
function ReviewStep({ ctx, onSubmit }: { ctx: EditorContext; onSubmit: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation();
  const c = ctx.change;
  const [busy, setBusy] = useState(false);
  const label = (i: ChangeItem) => `${t(`studio.kind.${i.kind}`)}: ${(i18n.language === 'ar' && i.content.nameAr) || i.content.name}`;
  return (
    <Stack gap="lg">
      <Card className={classes.panel}>
        <Stack gap="sm">
          <Text fw={500}>{t('studio.guide.review.includes')}</Text>
          <List size="sm" spacing={4}>
            {c.items.map((i) => (
              <List.Item key={`${i.kind}-${i.versionId}`}>
                <bdi>{label(i)}</bdi>{' '}
                <Text span size="xs" c="var(--app-text-muted)">
                  {i.publishedVersionNo ? t('studio.change.changesTo', { n: i.publishedVersionNo }) : t('studio.change.isNew')}
                </Text>
              </List.Item>
            ))}
          </List>
          {ctx.editable && (
            <Button
              leftSection={<IconSend size={18} className={classes.flipRtl} />}
              onClick={() => {
                setBusy(true);
                void onSubmit().finally(() => setBusy(false));
              }}
              loading={busy}
              className={classes.fit}
            >
              {t('studio.guide.review.send')}
            </Button>
          )}
        </Stack>
      </Card>
      <ValidationCard change={c} />
      <TestRunCard change={c} />
    </Stack>
  );
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/**
 * "New service": a name, a key and a category, then straight into the guided page. The change
 * request that holds the drafts is created here, in the background.
 */
export function NewServiceModal({ app, onClose }: { app: StudioApp; onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const services = useQuery({ queryKey: ['studio', 'services', app.code], queryFn: () => api.get<ServiceSummary[]>(`/studio/apps/${app.code}/services`) });
  const taken = !!code && !!services.data?.some((x) => x.code === code);
  const sysClassName = (app.classes.find((c) => serviceExtension(c.sysClassName)) ?? app.classes[0])?.sysClassName ?? '';

  const create = async () => {
    setBusy(true);
    setError(null);
    let changeId: string | null = null;
    try {
      const c = await api.post<ChangeRequest>(`/studio/apps/${app.code}/changes`, { title: t('studio.guide.newChangeTitle', { name }) });
      changeId = c.id;
      const svc = await createServiceDraft(api, c.id, { code, name, category, sysClassName }, t);
      await qc.invalidateQueries({ queryKey: ['studio'] });
      onClose();
      navigate(designPath(c.id, svc.versionId));
    } catch (e) {
      setError(errorMessage(e, t));
      // Nothing half-made is left behind.
      if (changeId) await api.post(`/studio/changes/${changeId}/withdraw`, {}).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={t('studio.app.newService')} centered>
      <Stack gap="md">
        <TextInput
          label={t('studio.add.name')}
          value={name}
          onChange={(e) => {
            setName(e.currentTarget.value);
            if (!codeTouched) setCode(slug(e.currentTarget.value));
          }}
          required
          data-autofocus
        />
        <TextInput
          label={t('studio.add.code')}
          description={t('studio.add.codeHelp')}
          value={code}
          onChange={(e) => {
            setCodeTouched(true);
            setCode(e.currentTarget.value);
          }}
          dir="ltr"
          error={taken ? t('studio.add.serviceExists', { code }) : undefined}
          required
        />
        <TextInput label={t('studio.service.category')} value={category} onChange={(e) => setCategory(e.currentTarget.value)} required />
        <Text size="sm" c="var(--app-text-muted)">
          {t('studio.guide.newServiceHelp')}
        </Text>
        {error && (
          <Text c="red" size="sm" role="alert">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void create()} loading={busy} disabled={!name.trim() || !code || taken || !category.trim()}>
            {t('studio.guide.start')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
