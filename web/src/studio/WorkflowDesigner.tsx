import '@xyflow/react/dist/style.css';
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Group,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import {
  IconArrowDown,
  IconArrowsSplit,
  IconArrowUp,
  IconCheck,
  IconFileText,
  IconPlus,
  IconTrash,
  IconUser,
  IconUserCheck,
  IconUsers,
  IconUsersGroup,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Background, Controls, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from '@xyflow/react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CommentAction, CommentMode } from '../api/types';
import { useSession } from '../app/session';
import { useUserNames } from '../components/useUserNames';

const COMMENT_ACTIONS: CommentAction[] = ['approve', 'reject', 'return', 'assign', 'copy'];
/** What each action asks for when the stage says nothing: a reason to reject or return. */
const DEFAULT_COMMENT: Record<CommentAction, CommentMode> = { approve: 'off', reject: 'required', return: 'required', assign: 'shown', copy: 'shown' };
import type { ApproverRule, FormVersion, StageSpec, WorkflowSpec } from './api';
import { ApproverRulesEditor, ExpressionInput, useRuleText } from './components';
import { EditorShell, type EditorContext, SaveBar, useGuidedEditor, useSaveDraft } from './EditorShell';
import type { RawField, RawForm } from './formModel';
import { RoutingRules, routableFields } from './RoutingRules';
import routing from './RoutingRules.module.css';
import { hoursText, useSlaPolicies, useStageDeadline } from './SlaLibrary';
import classes from './Studio.module.css';

export function WorkflowDesignerPage() {
  const { t } = useTranslation();
  return (
    <EditorShell kind="approval" title={(item) => <bdi>{item.content.name || t('studio.kind.approval')}</bdi>}>
      {(ctx) => <WorkflowDesigner key={ctx.item.versionId} ctx={ctx} />}
    </EditorShell>
  );
}

/** Fields conditions and routing rules may use: the forms in this change, or the form of a service in it that uses this flow. */
function useConditionFields(ctx: EditorContext): RawField[] | null {
  const { api } = useSession();
  const forms = ctx.change.items.filter((i) => i.kind === 'form');
  const svc = ctx.change.items.find((i) => i.kind === 'service' && i.content.approvalDefinitionVersionId === ctx.item.versionId);
  const linked = svc?.content.formVersionId && !forms.some((f) => f.versionId === svc.content.formVersionId) ? svc.content.formVersionId : null;
  const q = useQuery({ queryKey: ['studio', 'form', linked], queryFn: () => api.get<FormVersion>(`/studio/forms/${linked}`), enabled: !!linked });
  const own = svc?.content.formVersionId ? forms.find((f) => f.versionId === svc.content.formVersionId) : forms.length === 1 ? forms[0] : undefined;
  const schema = (own?.content.schema ?? q.data?.schema) as RawForm | undefined;
  return schema ? schema.fields : null;
}

const blankStage = (n: number): StageSpec => ({ key: `stage_${n}`, name: `Stage ${n}`, nameAr: `المرحلة ${n}`, approvers: [{ type: 'manager_of_requester' }] });

/**
 * Workflow Designer: the approval stages as a flow (start, stages in order, end;
 * a stage with a condition can be skipped), and the selected stage's settings:
 * approvers, any/all, condition, SLA, what a return does, comments, escalation.
 */
/** `actions` are extra buttons for the flow bar, e.g. "Use a saved scenario" from the service guide. */
export function WorkflowDesigner({ ctx, actions }: { ctx: EditorContext; actions?: ReactNode }) {
  const { t } = useTranslation();
  const [name, setName] = useState(ctx.item.content.name);
  const [spec, setSpec] = useState<WorkflowSpec>(() => structuredClone((ctx.item.content.spec as WorkflowSpec) ?? { stages: [blankStage(1)] }));
  const [selected, setSelected] = useState(0);
  const [dirty, setDirty] = useState(false);
  const saver = useSaveDraft(ctx);
  const fields = useConditionFields(ctx);
  const ro = !ctx.editable;
  const stage = spec.stages[selected];

  const update = (stages: StageSpec[]) => {
    setSpec({ ...spec, stages });
    setDirty(true);
  };
  const patch = (p: Partial<StageSpec>) =>
    update(
      spec.stages.map((s, i) =>
        i === selected ? (Object.fromEntries(Object.entries({ ...s, ...p }).filter(([, v]) => v !== undefined)) as unknown as StageSpec) : s,
      ),
    );
  const move = (to: number) => {
    if (to < 0 || to >= spec.stages.length) return;
    const next = [...spec.stages];
    const [s] = next.splice(selected, 1);
    next.splice(to, 0, s!);
    update(next);
    setSelected(to);
  };
  // A new stage after the given one (-1: first), selected for editing.
  const insertAfter = (at: number) => {
    let n = spec.stages.length + 1;
    while (spec.stages.some((s) => s.key === `stage_${n}`)) n++;
    update([...spec.stages.slice(0, at + 1), blankStage(n), ...spec.stages.slice(at + 1)]);
    setSelected(at + 1);
  };
  const add = () => insertAfter(selected);
  const remove = () => {
    update(spec.stages.filter((_, i) => i !== selected));
    setSelected(Math.max(0, selected - 1));
  };

  const save = () =>
    saver.save({ name, spec }).then((ok) => {
      if (ok) setDirty(false);
      return ok;
    });
  useGuidedEditor(dirty, save);

  return (
    <>
      <SaveBar dirty={dirty} busy={saver.busy} error={saver.error} issues={saver.issues} onDismiss={saver.clearError} onSave={() => void save()} />
      <div className={classes.flowEditor}>
        <Card className={classes.flowBoard} padding={0}>
          <Group className={classes.flowBar} gap="sm" wrap="wrap" align="flex-end">
            <TextInput
              label={t('studio.flow.name')}
              value={name}
              onChange={(e) => (setName(e.currentTarget.value), setDirty(true))}
              readOnly={ro}
              required
              className={classes.flowName}
            />
            {!ro && (
              <Button variant="default" leftSection={<IconPlus size={16} />} onClick={() => insertAfter(spec.stages.length - 1)}>
                {t('studio.flow.addAtEnd')}
              </Button>
            )}
            {!ro && actions}
          </Group>
          <FlowCanvas stages={spec.stages} selected={selected} onSelect={setSelected} onInsert={ro ? undefined : insertAfter} />
        </Card>

        <Card className={`${classes.panel} ${classes.stagePanel}`} component="section" aria-labelledby="stage-title">
          <Stack gap="md">
            <Group justify="space-between" gap="xs">
              <Title order={2} size="h4" id="stage-title">
                {t('studio.flow.stageOf', { n: selected + 1, count: spec.stages.length })}
              </Title>
              {!ro && (
                <Group gap={4}>
                  <ActionIcon
                    variant="default"
                    size="lg"
                    onClick={() => move(selected - 1)}
                    disabled={selected === 0}
                    aria-label={t('studio.flow.moveEarlier')}
                  >
                    <IconArrowUp size={16} />
                  </ActionIcon>
                  <ActionIcon
                    variant="default"
                    size="lg"
                    onClick={() => move(selected + 1)}
                    disabled={selected >= spec.stages.length - 1}
                    aria-label={t('studio.flow.moveLater')}
                  >
                    <IconArrowDown size={16} />
                  </ActionIcon>
                  <Button variant="light" size="sm" leftSection={<IconPlus size={16} />} onClick={add}>
                    {t('studio.flow.addStage')}
                  </Button>
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    size="lg"
                    onClick={remove}
                    disabled={spec.stages.length === 1}
                    aria-label={t('studio.flow.removeStage')}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              )}
            </Group>
            {stage && <StageEditor key={selected} stage={stage} onChange={patch} fields={fields} readOnly={ro} />}
          </Stack>
        </Card>
      </div>
    </>
  );
}

function StageEditor({
  stage,
  onChange,
  fields,
  readOnly,
}: {
  stage: StageSpec;
  onChange: (p: Partial<StageSpec>) => void;
  fields: RawField[] | null;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const keys = fields ? fields.map((f) => f.key) : null;
  // Rules set aside when switching back to "the same for every request", restored if switched again.
  const [parked, setParked] = useState<StageSpec['routes']>(undefined);
  const routed = stage.routes !== undefined;
  const canRoute = !!fields && routableFields(fields).length > 0;
  const comments = stage.commentRequired ?? { approve: false, reject: true, return: true };
  return (
    <fieldset disabled={readOnly} className={classes.fieldset}>
      <Stack gap="md">
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <TextInput
            label={`${t('studio.flow.stageName')} (${t('studio.common.english')})`}
            value={stage.name}
            onChange={(e) => onChange({ name: e.currentTarget.value })}
            dir="ltr"
            lang="en"
            required
          />
          <TextInput
            label={`${t('studio.flow.stageName')} (${t('studio.common.arabic')})`}
            value={stage.nameAr ?? ''}
            onChange={(e) => onChange({ nameAr: e.currentTarget.value || undefined })}
            dir="rtl"
            lang="ar"
          />
        </SimpleGrid>
        <TextInput
          label={t('studio.flow.key')}
          description={t('studio.flow.keyHelp')}
          value={stage.key}
          onChange={(e) => onChange({ key: e.currentTarget.value })}
          error={/^[a-z][a-z0-9_]{0,62}$/.test(stage.key) ? null : t('studio.flow.keyRule')}
          dir="ltr"
          classNames={{ input: classes.mono }}
        />
        <Stack gap="xs" component="fieldset" className={classes.fieldset}>
          <Text component="legend" fw={500} size="sm" mb={6}>
            {t('studio.route.who')}
          </Text>
          <SegmentedControl
            className={routing.mode}
            value={routed ? 'routes' : 'same'}
            onChange={(v) => {
              if (v === 'routes') onChange({ routes: parked ?? [] });
              else {
                setParked(stage.routes);
                onChange({ routes: undefined });
              }
            }}
            data={[
              { value: 'same', label: t('studio.route.same') },
              { value: 'routes', label: t('studio.route.byAnswers'), disabled: !canRoute && !routed },
            ]}
            disabled={readOnly}
          />
          {!canRoute && !routed && (
            <Text size="xs" c="dimmed">
              {t('studio.route.needsForm')}
            </Text>
          )}
          {routed && fields ? (
            <RoutingRules routes={stage.routes!} otherwise={stage.approvers} fields={fields} onChange={onChange} />
          ) : (
            <ApproverRulesEditor label={t('studio.flow.approvers')} value={stage.approvers} onChange={(approvers: ApproverRule[]) => onChange({ approvers })} />
          )}
        </Stack>
        <div>
          <Text size="sm" fw={500} mb={4} id="rule-label">
            {t('studio.flow.decisionRule')}
          </Text>
          <SegmentedControl
            aria-labelledby="rule-label"
            value={stage.rule ?? 'any'}
            onChange={(v) => onChange({ rule: v as 'any' | 'all' })}
            data={[
              { value: 'any', label: t('studio.flow.ruleAny') },
              { value: 'all', label: t('studio.flow.ruleAll') },
            ]}
            disabled={readOnly}
          />
        </div>
        <ExpressionInput
          label={t('studio.flow.condition')}
          description={t('studio.flow.conditionHelp')}
          value={stage.condition ?? ''}
          onChange={(v) => onChange({ condition: v || undefined })}
          fields={keys}
        />
        <StageDeadline stage={stage} onChange={onChange} readOnly={readOnly} />
        <Select
          label={t('studio.flow.onReturn')}
          data={[
            { value: 'restart', label: t('studio.flow.onReturnRestart') },
            { value: 'resume', label: t('studio.flow.onReturnResume') },
          ]}
          value={stage.onReturn ?? 'restart'}
          onChange={(v) => v && onChange({ onReturn: v as 'restart' | 'resume' })}
          allowDeselect={false}
        />
        <Switch
          label={t('studio.flow.pauseSla')}
          checked={stage.pauseSlaOnReturn ?? true}
          onChange={(e) => onChange({ pauseSlaOnReturn: e.currentTarget.checked })}
        />
        <Stack gap={6} component="fieldset" className={classes.fieldset} data-comment-rules>
          <Text component="legend" size="sm" fw={500}>
            {t('studio.flow.comments')}
          </Text>
          <Text size="xs" c="dimmed">
            {t('studio.flow.commentsHint')}
          </Text>
          {COMMENT_ACTIONS.map((k) => {
            const value: CommentMode = k !== 'assign' && k !== 'copy' && comments[k] ? 'required' : (stage.commentMode?.[k] ?? DEFAULT_COMMENT[k]);
            return (
              <Group key={k} justify="space-between" gap="sm" wrap="nowrap">
                <Text size="sm">{t(`studio.flow.commentAction.${k}`)}</Text>
                <SegmentedControl
                  size="xs"
                  value={value}
                  aria-label={t(`studio.flow.commentAction.${k}`)}
                  data={(['off', 'shown', 'required'] as const).map((v) => ({ value: v, label: t(`studio.flow.commentMode.${v}`) }))}
                  onChange={(v) =>
                    onChange({
                      commentMode: { ...stage.commentMode, [k]: v as CommentMode },
                      ...(k !== 'assign' && k !== 'copy' ? { commentRequired: { ...comments, [k]: v === 'required' } } : {}),
                    })
                  }
                />
              </Group>
            );
          })}
        </Stack>
        {!stage.slaPolicyId && (
          <Switch
            label={t('studio.flow.escalate')}
            description={t('studio.flow.escalateHelp')}
            checked={!!stage.escalation}
            onChange={(e) => onChange({ escalation: e.currentTarget.checked ? { approvers: [{ type: 'manager_of_requester' }] } : undefined })}
          />
        )}
        {stage.escalation && !stage.slaPolicyId && (
          <ApproverRulesEditor
            label={t('studio.flow.escalateTo')}
            value={stage.escalation.approvers}
            onChange={(approvers) => onChange({ escalation: { approvers } })}
          />
        )}
      </Stack>
    </fieldset>
  );
}

/**
 * A stage's deadline: a named one from the shared library (its time, warning and escalation
 * apply, and a change there reaches every stage that uses it), a time for this stage only, or none.
 */
function StageDeadline({ stage, onChange, readOnly }: { stage: StageSpec; onChange: (p: Partial<StageSpec>) => void; readOnly: boolean }) {
  const { t, i18n } = useTranslation();
  const policies = useSlaPolicies();
  const value = stage.slaPolicyId ?? (stage.slaMinutes ? 'custom' : 'none');
  const named = (policies.data ?? []).filter((p) => p.active || p.id === stage.slaPolicyId);
  const chosen = policies.data?.find((p) => p.id === stage.slaPolicyId);
  return (
    <Stack gap="xs">
      <Select
        label={t('studio.sla.stageLabel')}
        description={chosen ? t('studio.sla.stageNamedHelp', { warn: chosen.warningPercent }) : t('studio.flow.slaHelp')}
        data={[
          ...(named.length
            ? [
                {
                  group: t('studio.sla.fromLibrary'),
                  items: named.map((p) => ({ value: p.id, label: `${(i18n.language === 'ar' && p.nameAr) || p.name} · ${hoursText(p.targetMinutes, t)}` })),
                },
              ]
            : []),
          {
            group: t('studio.sla.other'),
            items: [
              { value: 'custom', label: t('studio.sla.custom') },
              { value: 'none', label: t('studio.sla.none') },
            ],
          },
        ]}
        value={value}
        onChange={(v) => {
          if (!v || v === value) return;
          if (v === 'none') onChange({ slaPolicyId: undefined, slaMinutes: undefined });
          else if (v === 'custom') onChange({ slaPolicyId: undefined, slaMinutes: stage.slaMinutes ?? 8 * 60 });
          else onChange({ slaPolicyId: v, slaMinutes: undefined, escalation: undefined });
        }}
        allowDeselect={false}
        disabled={readOnly}
        maw={420}
      />
      {value === 'custom' && (
        <NumberInput
          label={t('studio.flow.sla')}
          value={stage.slaMinutes ? stage.slaMinutes / 60 : ''}
          onChange={(v) => onChange({ slaMinutes: v === '' ? undefined : Math.max(1, Math.round(Number(v) * 60)) })}
          min={0.25}
          step={1}
          decimalScale={2}
          maw={220}
        />
      )}
    </Stack>
  );
}

type StageData = { stage: StageSpec; index: number; summary: string; selected: boolean; onSelect: (i: number) => void; onInsert?: (after: number) => void };

function StageNode({ data }: NodeProps<Node<StageData>>) {
  const { t, i18n } = useTranslation();
  const deadline = useStageDeadline();
  const s = data.stage;
  const first = s.approvers[0]?.type;
  const Icon = first === 'group' ? IconUsersGroup : first === 'role' ? IconUsers : first === 'user' ? IconUserCheck : IconUser;
  return (
    <div className={classes.nodeWrap} dir={i18n.dir()}>
      {s.condition && (
        <span className={classes.ifChip}>
          <b>{t('studio.flow.if')}</b>
          <bdi className={classes.ifText}>{s.condition}</bdi>
        </span>
      )}
      <UnstyledButton
        className={classes.node}
        data-selected={data.selected || undefined}
        onClick={() => data.onSelect(data.index)}
        aria-pressed={data.selected}
      >
        <Handle type="target" position={Position.Top} isConnectable={false} />
        <span className={classes.nodeIcon} aria-hidden>
          <Icon size={18} />
        </span>
        <span className={classes.nodeText}>
          <Text size="sm" fw={700} truncate>
            {(i18n.language === 'ar' && s.nameAr) || s.name}
          </Text>
          <Text size="xs" c="var(--app-text-muted)" lineClamp={1}>
            {data.summary}
            {s.rule === 'all' ? ` · ${t('studio.flow.allShort')}` : ''}
          </Text>
          {!!s.routes?.length && (
            <Badge size="xs" variant="light" tt="none" mt={4} leftSection={<IconArrowsSplit size={10} />}>
              {t('studio.route.badge', { count: s.routes.length })}
            </Badge>
          )}
        </span>
        {deadline(s) ? (
          <span className={classes.slaChip} title={deadline(s) ?? undefined}>
            {deadline(s, true)}
          </span>
        ) : null}
        <Handle type="source" position={Position.Bottom} isConnectable={false} />
      </UnstyledButton>
      {data.onInsert && <InsertButton onClick={() => data.onInsert!(data.index)} />}
    </div>
  );
}

function InsertButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <ActionIcon variant="default" radius="xl" size="sm" className={classes.insert} onClick={onClick} aria-label={t('studio.flow.insertHere')}>
      <IconPlus size={14} />
    </ActionIcon>
  );
}

function Terminal({ data }: NodeProps<Node<{ label: string; hint: string; start: boolean; onInsert?: () => void }>>) {
  const { i18n } = useTranslation();
  return (
    <div className={classes.nodeWrap} dir={i18n.dir()}>
      <div className={classes.terminal}>
        {!data.start && <Handle type="target" position={Position.Top} isConnectable={false} />}
        <span className={classes.terminalIcon} aria-hidden>
          {data.start ? <IconFileText size={18} /> : <IconCheck size={18} />}
        </span>
        <span>
          <b>{data.label}</b>
          <small>{data.hint}</small>
        </span>
        {data.start && <Handle type="source" position={Position.Bottom} isConnectable={false} />}
      </div>
      {data.onInsert && <InsertButton onClick={data.onInsert} />}
    </div>
  );
}

const nodeTypes = { stage: StageNode, terminal: Terminal };
const STEP = 170;

function FlowCanvas({
  stages,
  selected,
  onSelect,
  onInsert,
}: {
  stages: StageSpec[];
  selected: number;
  onSelect: (i: number) => void;
  onInsert?: (after: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const ruleText = useRuleText();
  const nameOf = useUserNames(
    stages.flatMap((s) => [...s.approvers, ...(s.routes ?? []).flatMap((r) => r.approvers)].flatMap((r) => (r.type === 'user' ? [r.userId] : []))),
  );
  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = [
      {
        id: 'start',
        type: 'terminal',
        position: { x: 20, y: 0 },
        data: { label: t('studio.flow.start'), hint: t('studio.flow.startHint'), start: true, onInsert: onInsert && (() => onInsert(-1)) },
        draggable: false,
        selectable: false,
      },
      ...stages.map<Node>((s, i) => ({
        id: `s${i}`,
        type: 'stage',
        position: { x: 0, y: 160 + i * STEP },
        data: {
          stage: s,
          index: i,
          summary: s.routes?.length
            ? t('studio.route.summary', { count: s.routes.length, otherwise: ruleText(s.approvers, nameOf) })
            : ruleText(s.approvers, nameOf),
          selected: i === selected,
          onSelect,
          onInsert,
        },
        draggable: false,
      })),
      {
        id: 'end',
        type: 'terminal',
        position: { x: 20, y: 160 + stages.length * STEP },
        data: { label: t('studio.flow.end'), hint: t('studio.flow.endHint'), start: false },
        draggable: false,
        selectable: false,
      },
    ];
    const ids = ['start', ...stages.map((_, i) => `s${i}`), 'end'];
    const arrow = { type: MarkerType.ArrowClosed, width: 16, height: 16 };
    const edges: Edge[] = ids.slice(1).map((id, i) => ({ id: `e${i}`, source: ids[i]!, target: id, markerEnd: arrow }));
    // A conditional stage can be skipped: a dashed bypass from the step before it to the step after it.
    stages.forEach((s, i) => {
      if (s.condition)
        edges.push({
          id: `skip${i}`,
          source: ids[i]!,
          target: ids[i + 2]!,
          type: 'smoothstep',
          style: { strokeDasharray: '5 4' },
          label: t('studio.flow.skipped'),
          markerEnd: arrow,
        });
    });
    return { nodes, edges };
  }, [stages, selected, onSelect, onInsert, ruleText, nameOf, t]);
  return (
    <div className={classes.canvas} dir="ltr" lang={i18n.language} aria-label={t('studio.flow.canvas')} role="region">
      <ReactFlow
        // Fit again when a stage is added or removed.
        key={stages.length}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
        nodesConnectable={false}
        nodesDraggable={false}
        elementsSelectable={false}
        minZoom={0.3}
        maxZoom={1.5}
      >
        <Background gap={20} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
