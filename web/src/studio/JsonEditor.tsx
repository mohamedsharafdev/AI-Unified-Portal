import { Button, Group, Modal, Text } from '@mantine/core';
import { IconAlertCircle, IconBraces, IconCircleCheck } from '@tabler/icons-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import classes from './JsonEditor.module.css';
import type { RawForm } from './formModel';

export interface JsonProblem {
  line: number | null;
  message: string;
}

/**
 * Checks form JSON as it is typed: that it parses (with the line of the first mistake), and that
 * it has the shape of a form (a fields list; each field with a key, a known type and an English
 * label; no key twice). The server checks the rest when the draft is saved.
 */
export function checkFormJson(
  text: string,
  types: string[],
  t: (k: string, o?: Record<string, unknown>) => string,
): { form: RawForm | null; problem: JsonProblem | null } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const lineCol = /line (\d+)/.exec(msg);
    const pos = /position (\d+)/.exec(msg);
    const line = lineCol ? Number(lineCol[1]) : pos ? text.slice(0, Number(pos[1])).split('\n').length : null;
    return {
      form: null,
      problem: { line, message: t('studio.json.syntax', { detail: msg.replace(/\s*\(line \d+ column \d+\)/, '').replace(/ in JSON at position \d+/, '') }) },
    };
  }
  const lineOf = (needle: string) => {
    const i = text.indexOf(needle);
    return i < 0 ? null : text.slice(0, i).split('\n').length;
  };
  if (!value || typeof value !== 'object' || !Array.isArray((value as RawForm).fields))
    return { form: null, problem: { line: 1, message: t('studio.json.noFields') } };
  const seen = new Set<string>();
  for (const [i, f] of (value as RawForm).fields.entries()) {
    const key = f && typeof f === 'object' ? (f as { key?: unknown }).key : undefined;
    const where = typeof key === 'string' ? lineOf(`"${key}"`) : null;
    if (typeof key !== 'string' || !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(key))
      return { form: null, problem: { line: where, message: t('studio.json.badKey', { n: i + 1 }) } };
    if (seen.has(key)) return { form: null, problem: { line: where, message: t('studio.json.dupKey', { key }) } };
    seen.add(key);
    if (!types.includes(String(f.type))) return { form: null, problem: { line: where, message: t('studio.json.badType', { key, types: types.join(', ') }) } };
    if (!f.label || typeof f.label !== 'object' || typeof f.label.en !== 'string' || !f.label.en.trim())
      return { form: null, problem: { line: where, message: t('studio.json.noLabel', { key }) } };
  }
  return { form: value as RawForm, problem: null };
}

/** Edit as JSON: for power users; the form as text, checked as you type, applied to the designer. */
export function JsonEditor({
  opened,
  onClose,
  name,
  form,
  types,
  readOnly,
  onApply,
}: {
  opened: boolean;
  onClose: () => void;
  name: string;
  form: RawForm;
  types: string[];
  readOnly: boolean;
  onApply: (form: RawForm) => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal.Root opened={opened} onClose={onClose} size="xl" padding={0}>
      <Modal.Overlay />
      <Modal.Content aria-label={t('studio.json.title', { name })}>
        <Modal.Body className={classes.body}>
          {opened && <Editor name={name} form={form} types={types} readOnly={readOnly} onClose={onClose} onApply={onApply} />}
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}

function Editor({
  name,
  form,
  types,
  readOnly,
  onClose,
  onApply,
}: {
  name: string;
  form: RawForm;
  types: string[];
  readOnly: boolean;
  onClose: () => void;
  onApply: (form: RawForm) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => JSON.stringify(form, null, 2));
  const gutter = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  // Puts the cursor at the start of a line and scrolls it into view.
  const goTo = (line: number) => {
    const el = area.current;
    if (!el) return;
    const at = text
      .split('\n')
      .slice(0, line - 1)
      .reduce((n, l) => n + l.length + 1, 0);
    el.focus();
    el.setSelectionRange(at, at);
    el.scrollTop = Math.max(0, (line - 4) * parseFloat(getComputedStyle(el).lineHeight || '21'));
  };
  const { form: parsed, problem } = useMemo(() => checkFormJson(text, types, (k, o) => t(k, o ?? {})), [text, types, t]);
  const lines = text.split('\n').length;
  return (
    <>
      <Group className={classes.head} justify="space-between" wrap="nowrap">
        <Group gap={8} wrap="nowrap">
          <IconBraces size={18} aria-hidden />
          <Text fw={600} truncate>
            <bdi>{name}</bdi> · form.json
          </Text>
        </Group>
        <Group gap="sm" wrap="nowrap">
          <Button variant="default" onClick={onClose}>
            {t('studio.json.back')}
          </Button>
          {!readOnly && (
            <Button
              disabled={!parsed}
              onClick={() => {
                if (parsed) onApply(parsed);
                onClose();
              }}
            >
              {t('studio.json.apply')}
            </Button>
          )}
        </Group>
      </Group>
      <div className={classes.code} dir="ltr">
        <div className={classes.gutter} ref={gutter} aria-hidden>
          {Array.from({ length: lines }, (_, i) => (
            <span key={i} data-bad={problem?.line === i + 1 || undefined}>
              {i + 1}
            </span>
          ))}
        </div>
        <textarea
          ref={area}
          className={classes.text}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          onScroll={(e) => {
            if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
          }}
          spellCheck={false}
          readOnly={readOnly}
          aria-label={t('studio.json.label')}
          aria-invalid={!!problem}
          aria-describedby="json-status"
          wrap="off"
        />
      </div>
      <div id="json-status" className={classes.status} data-bad={problem ? '' : undefined} role="status">
        {problem ? <IconAlertCircle size={18} aria-hidden /> : <IconCircleCheck size={18} aria-hidden />}
        <Text size="sm">
          {problem
            ? problem.line
              ? t('studio.json.atLine', { line: problem.line, message: problem.message })
              : problem.message
            : t('studio.json.ok', { count: parsed?.fields.length ?? 0 })}
        </Text>
        {problem?.line && (
          <Button size="compact-sm" variant="subtle" color="red" onClick={() => goTo(problem.line!)}>
            {t('studio.json.goTo', { line: problem.line })}
          </Button>
        )}
      </div>
    </>
  );
}
