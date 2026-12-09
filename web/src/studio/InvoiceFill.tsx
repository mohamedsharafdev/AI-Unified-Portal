import { Badge, Button, FileButton, Group, Loader, Select, Stack, Switch, Table, TagsInput, Text } from '@mantine/core';
import { IconFileInvoice, IconScan } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_ANCHORS, type FilledValue, type InvoicePart, LOW_CONFIDENCE } from '../features/service/invoice/invoiceParse';
import type { RawField } from './formModel';
import classes from './InvoiceFill.module.css';

const PARTS: InvoicePart[] = ['seller', 'vatNumber', 'date', 'total', 'vat', 'invoiceNumber', 'label'];
export const INVOICE_FIELD_TYPES = ['text', 'textarea', 'number', 'date'];

/**
 * "Fill from an attached invoice" for one field: which attachment, what to read (a ZATCA
 * QR value, the invoice number, or the text after chosen words), and a try-out with a
 * sample invoice that shows what every linked field would get. Reading happens in the
 * requester's browser; no paid or outside service is used.
 */
export function InvoiceFill({
  field,
  fields,
  index,
  onChange,
}: {
  field: RawField;
  fields: RawField[];
  index: number;
  onChange: (p: Partial<RawField>) => void;
}) {
  const { t, i18n } = useTranslation();
  const sources = fields.slice(0, index).filter((f) => f.type === 'attachment');
  const cfg = field.fromInvoice;
  const [sample, setSample] = useState<{ name: string; busy: boolean; values?: Record<string, FilledValue>; source?: string | null; failed?: boolean } | null>(
    null,
  );
  if (!INVOICE_FIELD_TYPES.includes(field.type)) return null;
  const label = (f: RawField) => (i18n.language === 'ar' && f.label.ar) || f.label.en || f.key;

  if (!sources.length)
    return (
      <Text size="xs" c="dimmed" className={classes.hint}>
        <IconFileInvoice size={14} aria-hidden /> {t('studio.invoice.needsAttachment')}
      </Text>
    );

  const linked = cfg ? fields.filter((f) => f.fromInvoice?.attachment === cfg.attachment) : [];
  const trySample = async (file: File | null) => {
    if (!file || !cfg) return;
    setSample({ name: file.name, busy: true });
    try {
      const { readInvoice } = await import('../features/service/invoice/readInvoice');
      const res = await readInvoice(
        file,
        linked.map((f) => ({ key: f.key, type: f.type, read: f.fromInvoice!.read, anchors: f.fromInvoice!.anchors })),
      );
      setSample({ name: file.name, busy: false, values: res.values, source: res.source });
    } catch {
      setSample({ name: file.name, busy: false, failed: true });
    }
  };

  return (
    <Stack gap="sm" className={classes.box} data-on={cfg ? true : undefined}>
      <Switch
        label={t('studio.invoice.toggle')}
        description={t('studio.invoice.toggleHelp')}
        checked={!!cfg}
        onChange={(e) =>
          onChange({ fromInvoice: e.currentTarget.checked ? { attachment: sources.at(-1)!.key, read: defaultPart(field) } : undefined, prefill: undefined })
        }
        thumbIcon={cfg ? <IconScan size={10} /> : undefined}
      />
      {cfg && (
        <>
          <Group grow align="flex-start" gap="sm" wrap="wrap">
            <Select
              label={t('studio.invoice.attachment')}
              data={sources.map((f) => ({ value: f.key, label: label(f) }))}
              value={cfg.attachment}
              onChange={(v) => v && onChange({ fromInvoice: { ...cfg, attachment: v } })}
              allowDeselect={false}
              miw={180}
            />
            <Select
              label={t('studio.invoice.read')}
              data={PARTS.map((p) => ({ value: p, label: t(`studio.invoice.part.${p}`) }))}
              value={cfg.read}
              onChange={(v) => v && onChange({ fromInvoice: { ...cfg, read: v as InvoicePart } })}
              allowDeselect={false}
              miw={180}
            />
          </Group>
          <TagsInput
            label={cfg.read === 'label' ? t('studio.invoice.anchors') : t('studio.invoice.moreAnchors')}
            description={
              cfg.read === 'label' ? t('studio.invoice.anchorsHelp') : t('studio.invoice.defaults', { words: DEFAULT_ANCHORS[cfg.read].slice(0, 4).join('، ') })
            }
            placeholder={cfg.read === 'label' ? 'رقم أمر الشراء, PO number' : undefined}
            value={cfg.anchors ?? []}
            onChange={(anchors) => onChange({ fromInvoice: { ...cfg, anchors: anchors.length ? anchors : undefined } })}
            splitChars={[',', '،']}
            error={cfg.read === 'label' && !cfg.anchors?.length ? t('studio.invoice.anchorsNeeded') : undefined}
            clearable
          />

          <div className={classes.sample}>
            <Group justify="space-between" gap="xs">
              <Text size="sm" fw={600}>
                {t('studio.invoice.tryTitle')}
              </Text>
              <FileButton onChange={(f) => void trySample(f)} accept="application/pdf,image/png,image/jpeg,image/webp">
                {(props) => (
                  <Button {...props} size="compact-sm" variant="light" leftSection={<IconFileInvoice size={14} />} loading={sample?.busy}>
                    {sample ? t('studio.invoice.tryAnother') : t('studio.invoice.try')}
                  </Button>
                )}
              </FileButton>
            </Group>
            <Text size="xs" c="dimmed">
              {t('studio.invoice.tryHelp')}
            </Text>
            {sample?.busy && (
              <Group gap={8} mt="xs">
                <Loader size={14} />
                <Text size="sm">{t('form.invoice.reading')}</Text>
              </Group>
            )}
            {sample && !sample.busy && (
              <Table mt="xs" fz="sm" className={classes.table}>
                <Table.Tbody>
                  {linked.map((f) => {
                    const v = sample.values?.[f.key];
                    return (
                      <Table.Tr key={f.key} data-current={f.key === field.key || undefined}>
                        <Table.Td>{label(f)}</Table.Td>
                        <Table.Td>
                          {v ? (
                            <Group gap={6} wrap="nowrap">
                              <bdi className={v.confidence < LOW_CONFIDENCE ? classes.low : undefined}>{String(v.value)}</bdi>
                              <Badge size="xs" variant="light" color={v.confidence < LOW_CONFIDENCE ? 'gold' : 'brand'} tt="none">
                                {t(`studio.invoice.src.${v.source}`)}
                              </Badge>
                            </Group>
                          ) : (
                            <Text size="sm" c="dimmed">
                              {t('studio.invoice.notFound')}
                            </Text>
                          )}
                        </Table.Td>
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            )}
          </div>
        </>
      )}
    </Stack>
  );
}

/** A sensible first choice from the field's type and label. */
function defaultPart(f: RawField): InvoicePart {
  const l = `${f.label.en} ${f.label.ar ?? ''}`.toLowerCase();
  if (f.type === 'date') return 'date';
  if (/vat|tax|ضريب/.test(l) && f.type === 'number') return 'vat';
  if (f.type === 'number') return 'total';
  if (/vat|tax|ضريب/.test(l)) return 'vatNumber';
  if (/invoice|فاتور/.test(l)) return 'invoiceNumber';
  if (/supplier|vendor|seller|company|مورد|شرك|بائع/.test(l)) return 'seller';
  return 'label';
}
