import { ActionIcon, Badge, Button, Group, MultiSelect, NumberInput, Select, Stack, TagsInput, Text, TextInput } from '@mantine/core';
import { compile } from '@shared/expression/expression';
import { IconArrowDown, IconArrowUp, IconCircleCheck, IconFlask, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LocalizedText } from '../api/types';
import type { ApproverRule, RouteMatch, RouteOp, RouteSpec } from './api';
import { ApproverRulesEditor, ExpressionInput } from './components';
import type { RawField } from './formModel';
import classes from './RoutingRules.module.css';

type Option = { value: string; label: LocalizedText };

/** Field types a rule can read, and the comparisons each offers (the first is the default). */
const OPS: Record<string, RouteOp[]> = {
  select: ['in', 'not_in'],
  multiselect: ['contains'],
  text: ['in', 'not_in', 'contains'],
  textarea: ['contains'],
  email: ['in', 'not_in', 'contains'],
  number: ['gt', 'gte', 'lt', 'lte', 'eq'],
  boolean: ['eq'],
};

export const routableFields = (fields: RawField[]) => fields.filter((f) => f.type in OPS);

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * The expression a rule runs, in the platform's expression language. Text is compared
 * without regard to case, so "ACME" and "Acme" match the same rule; choices compare exactly.
 */
export function compileMatch(m: RouteMatch, type: string): string {
  const f = m.field;
  const text = type === 'text' || type === 'email' || type === 'textarea';
  const strs = m.values.map((v) => String(v));
  switch (m.op) {
    case 'in':
    case 'not_in': {
      const list = `[${(text ? strs.map((s) => s.toLowerCase()) : strs).map(quote).join(', ')}]`;
      return `${text ? `lower(${f})` : f} ${m.op === 'in' ? 'in' : 'not in'} ${list}`;
    }
    case 'contains': {
      const parts = strs.map((s) => (text ? `contains(lower(${f}), ${quote(s.toLowerCase())})` : `contains(${f}, ${quote(s)})`));
      return parts.length === 1 ? parts[0]! : `(${parts.join(' or ')})`;
    }
    case 'eq':
      return type === 'boolean' ? `${f} == ${m.values[0] === 'true' || m.values[0] === 1 ? 'true' : 'false'}` : `${f} == ${Number(m.values[0])}`;
    default: {
      const sym = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[m.op];
      return `${f} ${sym} ${Number(m.values[0])}`;
    }
  }
}

/** Which rule a request with these answers goes to: its index, or null for "Otherwise". */
export function matchRoute(routes: RouteSpec[], data: Record<string, unknown>): number | null {
  for (const [i, r] of routes.entries()) {
    try {
      if (compile(r.when).test(data)) return i;
    } catch {
      // a rule that cannot be evaluated does not match (same as the server)
    }
  }
  return null;
}

/**
 * Routing rules for a stage: "If [field] [is one of / is more than / ...] [values], send to
 * [person / group / role]". Tried in order, the first match wins, and "Otherwise" (the
 * stage's own approvers) takes the rest. Each rule is stored as an expression the engine
 * runs, plus the plain rule it was built from so it can be edited again.
 */
export function RoutingRules({
  routes,
  otherwise,
  onChange,
  fields,
}: {
  routes: RouteSpec[];
  otherwise: ApproverRule[];
  onChange: (p: { routes?: RouteSpec[]; approvers?: ApproverRule[] }) => void;
  fields: RawField[];
}) {
  const { t, i18n } = useTranslation();
  const usable = routableFields(fields);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const label = (f: RawField) => (i18n.language === 'ar' && f.label.ar) || f.label.en || f.key;

  const blank = (): RouteSpec => {
    const f = usable[0]!;
    const match: RouteMatch = { field: f.key, op: OPS[f.type]![0]!, values: [] };
    return { when: 'false', match, approvers: [{ type: 'user', userId: '' }] };
  };
  const set = (i: number, r: RouteSpec) => onChange({ routes: routes.map((x, j) => (j === i ? r : x)) });
  const setMatch = (i: number, m: RouteMatch) => {
    const type = byKey.get(m.field)?.type ?? 'text';
    // Until values are given the rule matches nothing ("false"), so a half-made rule never routes a request.
    set(i, { ...routes[i]!, match: m, when: m.values.length ? compileMatch(m, type) : 'false' });
  };
  const move = (i: number, to: number) => {
    if (to < 0 || to >= routes.length) return;
    const next = [...routes];
    const [r] = next.splice(i, 1);
    next.splice(to, 0, r!);
    onChange({ routes: next });
  };

  const [sample, setSample] = useState<Record<string, unknown>>({});
  const tried = useMemo(() => new Set(routes.flatMap((r) => (r.match ? [r.match.field] : []))), [routes]);
  const winner = Object.keys(sample).length ? matchRoute(routes, sample) : undefined;

  return (
    <Stack gap="sm">
      <ol className={classes.rules}>
        {routes.map((r, i) => {
          const f = r.match ? byKey.get(r.match.field) : undefined;
          return (
            <li key={i} className={classes.rule} data-hit={winner === i || undefined}>
              <Group justify="space-between" gap="xs" wrap="nowrap" className={classes.ruleHead}>
                <Group gap={8} wrap="nowrap">
                  <span className={classes.num} aria-hidden>
                    {i + 1}
                  </span>
                  <Text fw={600} size="sm">
                    {t('studio.route.if')}
                  </Text>
                  {winner === i && (
                    <Badge size="sm" className={classes.hit} leftSection={<IconCircleCheck size={12} />}>
                      {t('studio.route.thisOne')}
                    </Badge>
                  )}
                </Group>
                <Group gap={2} wrap="nowrap">
                  <ActionIcon variant="subtle" color="gray" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={t('studio.route.up', { n: i + 1 })}>
                    <IconArrowUp size={16} />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    onClick={() => move(i, i + 1)}
                    disabled={i === routes.length - 1}
                    aria-label={t('studio.route.down', { n: i + 1 })}
                  >
                    <IconArrowDown size={16} />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    onClick={() => onChange({ routes: routes.filter((_, j) => j !== i) })}
                    aria-label={t('studio.route.remove', { n: i + 1 })}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              </Group>

              {r.match && f ? (
                <div className={classes.when}>
                  <Select
                    aria-label={t('studio.route.field')}
                    data={usable.map((x) => ({ value: x.key, label: label(x) }))}
                    value={r.match.field}
                    onChange={(v) => {
                      const nf = v ? byKey.get(v) : undefined;
                      if (nf) setMatch(i, { field: nf.key, op: OPS[nf.type]![0]!, values: [] });
                    }}
                    allowDeselect={false}
                    searchable
                    className={classes.whenField}
                  />
                  <Select
                    aria-label={t('studio.route.op')}
                    data={OPS[f.type]!.map((o) => ({ value: o, label: t(`studio.route.ops.${o}`) }))}
                    value={r.match.op}
                    onChange={(v) => v && setMatch(i, { ...r.match!, op: v as RouteOp })}
                    allowDeselect={false}
                    className={classes.whenOp}
                  />
                  <div className={classes.whenValues}>
                    <ValuesInput field={f} match={r.match} onChange={(values) => setMatch(i, { ...r.match!, values })} />
                  </div>
                </div>
              ) : (
                <ExpressionInput
                  label={t('studio.route.expression')}
                  value={r.when}
                  onChange={(when) => set(i, { ...r, when })}
                  fields={fields.map((x) => x.key)}
                />
              )}

              <ApproverRulesEditor label={t('studio.route.sendTo')} value={r.approvers} onChange={(approvers) => set(i, { ...r, approvers })} required />
            </li>
          );
        })}
        <li className={classes.rule} data-otherwise data-hit={winner === null || undefined}>
          <Group gap={8} className={classes.ruleHead}>
            <span className={classes.num} aria-hidden>
              ↳
            </span>
            <Text fw={600} size="sm">
              {t('studio.route.otherwise')}
            </Text>
            <Text size="xs" c="dimmed">
              {t('studio.route.otherwiseHelp')}
            </Text>
            {winner === null && (
              <Badge size="sm" className={classes.hit} leftSection={<IconCircleCheck size={12} />}>
                {t('studio.route.thisOne')}
              </Badge>
            )}
          </Group>
          <ApproverRulesEditor label={t('studio.route.sendTo')} value={otherwise} onChange={(approvers) => onChange({ approvers })} required />
        </li>
      </ol>

      <Button
        variant="light"
        leftSection={<IconPlus size={16} />}
        onClick={() => onChange({ routes: [...routes, blank()] })}
        className={classes.add}
        disabled={!usable.length}
      >
        {t('studio.route.add')}
      </Button>

      {tried.size > 0 && (
        <section className={classes.tryIt} aria-labelledby="try-it">
          <Group gap={8} mb="xs">
            <IconFlask size={18} stroke={1.6} className={classes.tryIcon} />
            <Text fw={600} size="sm" id="try-it">
              {t('studio.route.tryIt')}
            </Text>
            <Text size="xs" c="dimmed">
              {t('studio.route.tryHelp')}
            </Text>
          </Group>
          <div className={classes.tryGrid}>
            {[...tried].map((k) => {
              const f = byKey.get(k);
              if (!f) return null;
              const v = sample[k];
              const put = (x: unknown) => setSample((s) => ({ ...s, [k]: x }));
              const opts = (f.options as Option[] | undefined) ?? [];
              if (f.type === 'number')
                return <NumberInput key={k} label={label(f)} value={typeof v === 'number' ? v : ''} onChange={(x) => put(x === '' ? null : Number(x))} />;
              if (f.type === 'boolean')
                return (
                  <Select
                    key={k}
                    label={label(f)}
                    data={[
                      { value: 'true', label: t('form.yes') },
                      { value: 'false', label: t('form.no') },
                    ]}
                    value={v === undefined ? null : String(v)}
                    onChange={(x) => put(x === 'true')}
                  />
                );
              if (f.type === 'select')
                return (
                  <Select
                    key={k}
                    label={label(f)}
                    data={opts.map((o) => ({ value: o.value, label: (i18n.language === 'ar' && o.label.ar) || o.label.en }))}
                    value={(v as string) ?? null}
                    onChange={put}
                    clearable
                  />
                );
              if (f.type === 'multiselect')
                return (
                  <MultiSelect
                    key={k}
                    label={label(f)}
                    data={opts.map((o) => ({ value: o.value, label: (i18n.language === 'ar' && o.label.ar) || o.label.en }))}
                    value={(v as string[]) ?? []}
                    onChange={put}
                  />
                );
              return <TextInput key={k} label={label(f)} value={(v as string) ?? ''} onChange={(e) => put(e.currentTarget.value)} />;
            })}
          </div>
          <Text size="sm" mt="sm" className={classes.verdict} aria-live="polite">
            {winner === undefined
              ? t('studio.route.tryEmpty')
              : winner === null
                ? t('studio.route.goesOtherwise')
                : t('studio.route.goesTo', { n: winner + 1 })}
          </Text>
        </section>
      )}
    </Stack>
  );
}

function ValuesInput({ field, match, onChange }: { field: RawField; match: RouteMatch; onChange: (v: (string | number)[]) => void }) {
  const { t, i18n } = useTranslation();
  const opts = ((field.options as Option[] | undefined) ?? []).map((o) => ({ value: o.value, label: (i18n.language === 'ar' && o.label.ar) || o.label.en }));
  if (field.type === 'number')
    return (
      <NumberInput
        aria-label={t('studio.route.value')}
        placeholder="5000"
        value={typeof match.values[0] === 'number' ? match.values[0] : ''}
        onChange={(x) => onChange(x === '' ? [] : [Number(x)])}
        thousandSeparator=","
      />
    );
  if (field.type === 'boolean')
    return (
      <Select
        aria-label={t('studio.route.value')}
        data={[
          { value: 'true', label: t('form.yes') },
          { value: 'false', label: t('form.no') },
        ]}
        value={match.values[0] === undefined ? null : String(match.values[0])}
        onChange={(x) => onChange(x ? [x] : [])}
      />
    );
  if (field.type === 'select' || field.type === 'multiselect')
    return (
      <MultiSelect
        aria-label={t('studio.route.values')}
        placeholder={match.values.length ? undefined : t('studio.route.pick')}
        data={opts}
        value={match.values.map(String)}
        onChange={onChange}
        searchable
      />
    );
  return (
    <TagsInput
      aria-label={t('studio.route.values')}
      placeholder={match.values.length ? undefined : t('studio.route.typeValues')}
      value={match.values.map(String)}
      onChange={onChange}
      splitChars={[',', '،', ';']}
      clearable
    />
  );
}
