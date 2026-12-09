import '@xyflow/react/dist/style.css';
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Checkbox,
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
import { IconArrowDown, IconArrowsSplit, IconArrowUp, IconClock, IconFilter, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Background, Controls, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from '@xyflow/react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../app/session';
import { useUserNames } from '../components/useUserNames';
import type { ApproverRule, FormVersion, StageSpec, WorkflowSpec } from './api';
import { ApproverRulesEditor, ExpressionInput, useGroups } from './components';
import { EditorShell, type EditorContext, SaveBar, useGuidedEditor, useSaveDraft } from './EditorShell';
import type { RawField, RawForm } from './formModel';
import { RoutingRules, routableFields } from './RoutingRules';
import routing from './RoutingRules.module.css';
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
export function WorkflowDesigner({ ctx }: { ctx: EditorContext }) {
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
  const add = () => {
    let n = spec.stages.length + 1;
    while (spec.stages.some((s) => s.key === `stage_${n}`)) n++;
    update([...spec.stages.slice(0, selected + 1), blankStage(n), ...spec.stages.slice(selected + 1)]);
    setSelected(selected + 1);
  };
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
      <div className={classes.editor}>
        <Stack gap="md" className={classes.sticky}>
          <Card className={classes.panel}>
            <TextInput label={t('studio.flow.name')} value={name} onChange={(e) => (setName(e.currentTarget.value), setDirty(true))} readOnly={ro} required />
          </Card>
          <FlowCanvas stages={spec.stages} selected={selected} onSelect={setSelected} />
        </Stack>

        <Card className={classes.panel} component="section" aria-labelledby="stage-title">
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
  const hours = stage.slaMinutes ? stage.slaMinutes / 60 : '';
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
        <NumberInput
          label={t('studio.flow.sla')}
          description={t('studio.flow.slaHelp')}
          value={hours}
          onChange={(v) => onChange({ slaMinutes: v === '' ? undefined : Math.max(1, Math.round(Number(v) * 60)) })}
          min={0.25}
          step={1}
          decimalScale={2}
          maw={220}
        />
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
        <Stack gap={6} component="fieldset" className={classes.fieldset}>
          <Text component="legend" size="sm" fw={500}>
            {t('studio.flow.commentRequired')}
          </Text>
          <Group gap="lg">
            {(['approve', 'reject', 'return'] as const).map((k) => (
              <Checkbox
                key={k}
                label={t(`approval.${k}`)}
                checked={!!comments[k]}
                onChange={(e) => onChange({ commentRequired: { ...comments, [k]: e.currentTarget.checked } })}
              />
            ))}
          </Group>
        </Stack>
        <Switch
          label={t('studio.flow.escalate')}
          description={t('studio.flow.escalateHelp')}
          checked={!!stage.escalation}
          onChange={(e) => onChange({ escalation: e.currentTarget.checked ? { approvers: [{ type: 'manager_of_requester' }] } : undefined })}
        />
        {stage.escalation && (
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

function useRuleText() {
  const { t } = useTranslation();
  const groups = useGroups();
  return (rules: ApproverRule[], nameOf: (id: string) => string) =>
    rules
      .map((r) =>
        r.type === 'group'
          ? (groups.data?.find((g) => g.id === r.groupId)?.name ?? t('studio.flow.rule.group'))
          : r.type === 'user'
            ? nameOf(r.userId)
            : r.type === 'role'
              ? r.role
              : t(`studio.flow.rule.${r.type}`),
      )
      .join(' · ');
}

type StageData = { stage: StageSpec; index: number; summary: string; selected: boolean; onSelect: (i: number) => void };

function StageNode({ data }: NodeProps<Node<StageData>>) {
  const { t, i18n } = useTranslation();
  const s = data.stage;
  return (
    <UnstyledButton
      dir={i18n.dir()}
      className={classes.node}
      data-selected={data.selected || undefined}
      onClick={() => data.onSelect(data.index)}
      aria-pressed={data.selected}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <Group justify="space-between" gap={4} wrap="nowrap">
        <Text size="sm" fw={600} truncate>
          {data.index + 1}. {(i18n.language === 'ar' && s.nameAr) || s.name}
        </Text>
        {s.rule === 'all' && (
          <Badge size="xs" variant="light">
            {t('studio.flow.allShort')}
          </Badge>
        )}
      </Group>
      <Text size="xs" c="var(--app-text-muted)" lineClamp={2}>
        {data.summary}
      </Text>
      <Group gap={6} mt={4}>
        {!!s.routes?.length && (
          <Badge size="xs" variant="light" tt="none" leftSection={<IconArrowsSplit size={10} />}>
            {t('studio.route.badge', { count: s.routes.length })}
          </Badge>
        )}
        {s.condition && (
          <Badge size="xs" color="yellow" variant="light" leftSection={<IconFilter size={10} />}>
            {t('studio.flow.conditional')}
          </Badge>
        )}
        {s.slaMinutes && (
          <Badge size="xs" color="blue" variant="light" tt="none" leftSection={<IconClock size={10} />}>
            {t('studio.flow.hours', { count: Math.round((s.slaMinutes / 60) * 10) / 10 })}
          </Badge>
        )}
      </Group>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </UnstyledButton>
  );
}

function Terminal({ data }: NodeProps<Node<{ label: string; start: boolean }>>) {
  return (
    <div className={classes.terminal}>
      {!data.start && <Handle type="target" position={Position.Top} isConnectable={false} />}
      {data.label}
      {data.start && <Handle type="source" position={Position.Bottom} isConnectable={false} />}
    </div>
  );
}

const nodeTypes = { stage: StageNode, terminal: Terminal };
const STEP = 130;

function FlowCanvas({ stages, selected, onSelect }: { stages: StageSpec[]; selected: number; onSelect: (i: number) => void }) {
  const { t, i18n } = useTranslation();
  const ruleText = useRuleText();
  const nameOf = useUserNames(
    stages.flatMap((s) => [...s.approvers, ...(s.routes ?? []).flatMap((r) => r.approvers)].flatMap((r) => (r.type === 'user' ? [r.userId] : []))),
  );
  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = [
      { id: 'start', type: 'terminal', position: { x: 60, y: 0 }, data: { label: t('studio.flow.start'), start: true }, draggable: false, selectable: false },
      ...stages.map<Node>((s, i) => ({
        id: `s${i}`,
        type: 'stage',
        position: { x: 0, y: 70 + i * STEP },
        data: {
          stage: s,
          index: i,
          summary: s.routes?.length
            ? t('studio.route.summary', { count: s.routes.length, otherwise: ruleText(s.approvers, nameOf) })
            : ruleText(s.approvers, nameOf),
          selected: i === selected,
          onSelect,
        },
        draggable: false,
      })),
      {
        id: 'end',
        type: 'terminal',
        position: { x: 56, y: 70 + stages.length * STEP },
        data: { label: t('studio.flow.end'), start: false },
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
  }, [stages, selected, onSelect, ruleText, nameOf, t]);
  return (
    <div className={classes.canvas} dir="ltr" lang={i18n.language} aria-label={t('studio.flow.canvas')} role="region">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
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
