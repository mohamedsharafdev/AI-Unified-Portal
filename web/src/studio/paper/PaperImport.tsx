import { Badge, Button, Checkbox, FileButton, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { IconCamera, IconScan } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localized } from '../../app/format';
import { keyFromLabel, type RawField } from '../formModel';
import classes from './PaperImport.module.css';
import type { PaperField, PaperReading } from './paperFields';

/** Below this, a field is marked "check" (the reading or the type may be wrong). */
const SURE = 0.8;

type Step = { at: 'pick' } | { at: 'reading' } | { at: 'review'; image: string; size: { w: number; h: number }; reading: PaperReading } | { at: 'failed' };

/**
 * Import from paper: a photo (or PDF) of a paper form becomes fields. Read on this device
 * (text recognition in Arabic and English, no outside service); the admin unticks what they
 * do not want, then the fields are added after the selected one, to be refined as usual.
 */
export function PaperImport({ opened, onClose, keys, onAdd }: { opened: boolean; onClose: () => void; keys: string[]; onAdd: (fields: RawField[]) => void }) {
  const { t, i18n } = useTranslation();
  const [step, setStep] = useState<Step>({ at: 'pick' });
  const [skip, setSkip] = useState<Set<number>>(new Set());

  const read = async (file: File | null) => {
    if (!file) return;
    setStep({ at: 'reading' });
    setSkip(new Set());
    try {
      const { isPdf, recognise, renderImage, renderPdf } = await import('../../features/ocr/pageReader');
      const { fieldsFromLines } = await import('./paperFields');
      const page = isPdf(file) ? await renderPdf(file) : { canvas: await renderImage(file), lines: [] };
      // A PDF made on a computer has its own text; a scan or photo is read.
      const lines = page.lines.length > 2 ? page.lines : await recognise(page.canvas);
      setStep({
        at: 'review',
        image: page.canvas.toDataURL('image/jpeg', 0.85),
        size: { w: page.canvas.width, h: page.canvas.height },
        reading: fieldsFromLines(lines),
      });
    } catch {
      setStep({ at: 'failed' });
    }
  };

  const close = () => {
    onClose();
    setStep({ at: 'pick' });
  };
  const chosen = step.at === 'review' ? step.reading.fields.filter((_, i) => !skip.has(i)) : [];
  const add = () => {
    const used = [...keys];
    const out = chosen.map((f) => toRaw(f, used));
    onAdd(out);
    close();
  };
  const typeText = (f: PaperField) =>
    [
      t(`studio.fieldType.${f.type}`, f.type),
      f.options ? f.options.map((o) => localized({ en: o.en || o.ar, ar: o.ar }, i18n.language)).join(', ') : null,
      f.prefill ? t('studio.paper.fromProfile') : null,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <Modal
      opened={opened}
      onClose={close}
      size="xl"
      title={
        <Group gap={8}>
          <IconScan size={18} aria-hidden />
          <Text fw={600}>{t('studio.paper.title')}</Text>
          {step.at === 'review' && (
            <Text size="sm" c="var(--app-text-muted)">
              {t('studio.paper.step2')}
            </Text>
          )}
        </Group>
      }
    >
      {(step.at === 'pick' || step.at === 'failed') && (
        <Stack align="center" gap="md" py="xl" className={classes.pick}>
          <span className={classes.pickIcon} aria-hidden>
            <IconCamera size={28} />
          </span>
          <Text fw={600}>{t('studio.paper.pickTitle')}</Text>
          <Text size="sm" c="var(--app-text-muted)" ta="center" maw={420}>
            {t('studio.paper.pickHint')}
          </Text>
          {step.at === 'failed' && (
            <Text size="sm" c="var(--app-danger)" role="alert">
              {t('studio.paper.failed')}
            </Text>
          )}
          <FileButton onChange={(f) => void read(f)} accept="image/*,application/pdf" capture="environment">
            {(props) => (
              <Button {...props} leftSection={<IconCamera size={16} />}>
                {t('studio.paper.pick')}
              </Button>
            )}
          </FileButton>
          <Text size="xs" c="var(--app-text-muted)">
            {t('studio.paper.private')}
          </Text>
        </Stack>
      )}

      {step.at === 'reading' && (
        <Stack align="center" gap="sm" py="xl" role="status">
          <Loader size="md" />
          <Text>{t('studio.paper.reading')}</Text>
          <Text size="sm" c="var(--app-text-muted)">
            {t('studio.paper.readingHint')}
          </Text>
        </Stack>
      )}

      {step.at === 'review' && (
        <>
          <div className={classes.review}>
            <div className={classes.photo}>
              <div className={classes.sheet} style={{ aspectRatio: `${step.size.w} / ${step.size.h}` }}>
                <img src={step.image} alt={t('studio.paper.photoAlt')} />
                {step.reading.fields.map((f, i) =>
                  f.box && (i === 0 || f.box !== step.reading.fields[i - 1]!.box) ? (
                    <span
                      key={i}
                      className={classes.box}
                      data-off={skip.has(i) || undefined}
                      style={{
                        left: `${(f.box.x / step.size.w) * 100}%`,
                        top: `${(f.box.y / step.size.h) * 100}%`,
                        width: `${(f.box.w / step.size.w) * 100}%`,
                        height: `${(f.box.h / step.size.h) * 100}%`,
                      }}
                      aria-hidden
                    >
                      <b>{i + 1}</b>
                    </span>
                  ) : null,
                )}
              </div>
            </div>
            <div className={classes.found}>
              {step.reading.fields.length === 0 ? (
                <Text size="sm">{t('studio.paper.none')}</Text>
              ) : (
                <>
                  <Text size="sm" c="var(--app-text-muted)" mb="sm">
                    {t('studio.paper.found', { count: step.reading.fields.length })}
                  </Text>
                  <ol className={classes.list}>
                    {step.reading.fields.map((f, i) => {
                      const pct = Math.round(f.confidence * 100);
                      return (
                        <li key={i} className={classes.item} data-off={skip.has(i) || undefined}>
                          <Checkbox
                            checked={!skip.has(i)}
                            onChange={() =>
                              setSkip((s) => {
                                const n = new Set(s);
                                if (n.has(i)) n.delete(i);
                                else n.add(i);
                                return n;
                              })
                            }
                            aria-label={t('studio.paper.keep', { name: f.label.en || f.label.ar })}
                          />
                          <span className={classes.num} aria-hidden>
                            {i + 1}
                          </span>
                          <span className={classes.text}>
                            <Text fw={500}>
                              <bdi>{localized({ en: f.label.en || f.label.ar, ar: f.label.ar }, i18n.language)}</bdi>
                            </Text>
                            <Text size="sm" c="var(--app-text-muted)">
                              {typeText(f)}
                            </Text>
                          </span>
                          <Badge variant="light" color={f.confidence >= SURE ? 'brand' : 'yellow'} className={classes.pct}>
                            {f.confidence >= SURE ? `${pct}%` : t('studio.paper.check', { pct })}
                          </Badge>
                        </li>
                      );
                    })}
                  </ol>
                </>
              )}
            </div>
          </div>
          <Group justify="space-between" mt="md" className={classes.foot}>
            <Text size="sm" c="var(--app-text-muted)">
              {step.reading.skipped.length > 0 ? t('studio.paper.skipped', { names: step.reading.skipped.join('، ') }) : t('studio.paper.after')}
            </Text>
            <Group gap="sm">
              <FileButton onChange={(f) => void read(f)} accept="image/*,application/pdf" capture="environment">
                {(props) => (
                  <Button {...props} variant="default">
                    {t('studio.paper.retake')}
                  </Button>
                )}
              </FileButton>
              <Button onClick={add} disabled={chosen.length === 0}>
                {t('studio.paper.add', { count: chosen.length })}
              </Button>
            </Group>
          </Group>
        </>
      )}
    </Modal>
  );
}

/** A found field as a designer field: a key from its English (else Arabic) label, options with keys, the profile prefill. */
function toRaw(f: PaperField, used: string[]): RawField {
  const key = keyFromLabel(f.label.en || f.label.ar, used);
  used.push(key);
  const raw: RawField = { key, type: f.type, label: { en: f.label.en || f.label.ar, ar: f.label.ar } };
  if (f.options) {
    const optKeys: string[] = [];
    raw.options = f.options.map((o) => {
      const value = keyFromLabel(o.en || o.ar, optKeys);
      optKeys.push(value);
      return { value, label: { en: o.en || o.ar, ar: o.ar } };
    });
  }
  if (f.prefill) raw.prefill = f.prefill;
  return raw;
}
