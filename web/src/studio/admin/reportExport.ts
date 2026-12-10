/**
 * Builds the Excel and Word files of a report in the browser (free, open-source
 * libraries loaded only when someone exports: ExcelJS and docx, both MIT).
 */

export interface Bilingual {
  en: string;
  ar?: string;
}

export interface ReportData {
  title: Bilingual;
  columns: { key: string; label: Bilingual; unit: 'count' | 'hours' | 'percent' }[];
  rows: { key: string; label: Bilingual; values: Record<string, number | null> }[];
  totals: Record<string, number | null>;
}

export interface ReportRequest {
  number: string;
  service: string;
  serviceName: Bilingual;
  requester: string;
  department: string | null;
  submittedAt: string;
  state: string;
  outcome: string | null;
  stage: string | null;
  closedAt: string | null;
  hoursToClose: number | null;
  overdue: boolean;
  values: Record<string, unknown>;
}

export interface ReportFormField {
  key: string;
  label: Bilingual;
  type: string;
  services: string[];
  options?: { value: string; label: Bilingual }[];
}

export interface RequestList {
  fields: ReportFormField[];
  rows: ReportRequest[];
  truncated: boolean;
}

/** A column of the request list as the user arranged it: on or off, in order, with their own heading. */
export interface ExportColumn {
  key: string;
  /** "common" columns every request has; "form" columns come from the services' forms. */
  kind: 'common' | 'form';
  label: string;
  /** True once the user typed their own heading; otherwise the heading follows the file's language. */
  renamed?: boolean;
  on: boolean;
}

export interface ExportOptions {
  format: 'xlsx' | 'docx';
  lang: 'en' | 'ar';
  calendar: 'gregory' | 'islamic';
  sections: { summary: boolean; list: boolean };
  columns: ExportColumn[];
  title: string;
  subtitle: string;
  /** Headings and words in the file's language. */
  words: {
    service: string;
    total: string;
    summary: string;
    list: string;
    yes: string;
    no: string;
    generated: string;
    state: Record<string, string>;
  };
}

export const COMMON_COLUMNS = ['number', 'service', 'requester', 'department', 'submittedAt', 'state', 'stage', 'closedAt', 'hoursToClose', 'overdue'] as const;

const text = (b: Bilingual | undefined, lng: string) => (b ? (lng === 'ar' && b.ar) || b.en : '');

export function formatDay(iso: string | null, o: Pick<ExportOptions, 'lang' | 'calendar'>): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat(o.lang === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', {
    calendar: o.calendar === 'islamic' ? 'islamic-umalqura' : 'gregory',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(iso));
}

/** The value of one cell of the request list, as text or number, in the file's language. */
export function cellValue(r: ReportRequest, c: ExportColumn, fields: Map<string, ReportFormField>, o: ExportOptions): string | number {
  if (c.kind === 'common') {
    switch (c.key) {
      case 'number':
        return r.number;
      case 'service':
        return text(r.serviceName, o.lang);
      case 'requester':
        return r.requester;
      case 'department':
        return r.department ?? '';
      case 'submittedAt':
        return formatDay(r.submittedAt, o);
      case 'closedAt':
        return formatDay(r.closedAt, o);
      case 'state':
        return o.words.state[r.outcome ?? r.state] ?? r.outcome ?? r.state;
      case 'stage':
        return r.stage ?? '';
      case 'hoursToClose':
        return r.hoursToClose ?? '';
      case 'overdue':
        return r.overdue ? o.words.yes : o.words.no;
    }
    return '';
  }
  const v = r.values[c.key];
  const f = fields.get(c.key);
  if (v === undefined || v === null) return '';
  if (typeof v === 'boolean') return v ? o.words.yes : o.words.no;
  if (typeof v === 'number') return v;
  if (f?.options) {
    const pick = (x: unknown) => text(f.options!.find((p) => p.value === x)?.label, o.lang) || String(x);
    return Array.isArray(v) ? v.map(pick).join(', ') : pick(v);
  }
  if (f?.type === 'date' && typeof v === 'string') return formatDay(v, o);
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

const summaryCell = (v: number | null | undefined, unit: string) => (v === null || v === undefined ? '' : unit === 'percent' ? `${v}%` : v);

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const NAVY = '0F2A5C';
const BLUE = '2557B2';
const GREY = 'F6F8FB';

export async function exportReport(report: ReportData, list: RequestList | null, o: ExportOptions, fileBase: string): Promise<void> {
  const fields = new Map((list?.fields ?? []).map((f) => [f.key, f]));
  const cols = o.columns.filter((c) => c.on);
  if (o.format === 'xlsx') await toExcel(report, list, o, cols, fields, fileBase);
  else await toWord(report, list, o, cols, fields, fileBase);
}

async function toExcel(
  report: ReportData,
  list: RequestList | null,
  o: ExportOptions,
  cols: ExportColumn[],
  fields: Map<string, ReportFormField>,
  fileBase: string,
) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Masar';
  wb.created = new Date();
  const rtl = o.lang === 'ar';
  const head = (ws: import('exceljs').Worksheet, row: number) => {
    const r = ws.getRow(row);
    r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${NAVY}` } };
    r.alignment = { vertical: 'middle' };
    r.height = 22;
  };
  const titleRows = (ws: import('exceljs').Worksheet, span: number) => {
    ws.addRow([o.title]).font = { bold: true, size: 15, color: { argb: `FF${NAVY}` } };
    ws.addRow([o.subtitle]).font = { color: { argb: 'FF56627A' } };
    ws.addRow([]);
    ws.mergeCells(1, 1, 1, Math.max(span, 1));
    ws.mergeCells(2, 1, 2, Math.max(span, 1));
  };
  if (o.sections.summary) {
    const ws = wb.addWorksheet(o.words.summary, { views: [{ rightToLeft: rtl, state: 'frozen', ySplit: 4 }] });
    titleRows(ws, report.columns.length + 1);
    ws.addRow([o.words.service, ...report.columns.map((c) => text(c.label, o.lang))]);
    head(ws, 4);
    for (const r of report.rows) ws.addRow([text(r.label, o.lang), ...report.columns.map((c) => summaryCell(r.values[c.key], c.unit))]);
    const t = ws.addRow([o.words.total, ...report.columns.map((c) => summaryCell(report.totals[c.key], c.unit))]);
    t.font = { bold: true };
    t.border = { top: { style: 'thin', color: { argb: `FF${NAVY}` } } };
    ws.columns.forEach((c, i) => (c.width = i === 0 ? 30 : 16));
  }
  if (o.sections.list && list) {
    const ws = wb.addWorksheet(o.words.list, { views: [{ rightToLeft: rtl, state: 'frozen', ySplit: 4 }] });
    titleRows(ws, cols.length);
    ws.addRow(cols.map((c) => c.label));
    head(ws, 4);
    list.rows.forEach((r, i) => {
      const row = ws.addRow(cols.map((c) => cellValue(r, c, fields, o)));
      if (i % 2) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${GREY}` } };
    });
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: Math.max(cols.length, 1) } };
    ws.columns.forEach((c, i) => {
      const k = cols[i];
      c.width = k?.key === 'number' ? 16 : k?.kind === 'form' ? 24 : 20;
    });
  }
  const buf = await wb.xlsx.writeBuffer();
  download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileBase}.xlsx`);
}

async function toWord(
  report: ReportData,
  list: RequestList | null,
  o: ExportOptions,
  cols: ExportColumn[],
  fields: Map<string, ReportFormField>,
  fileBase: string,
) {
  const d = await import('docx');
  const rtl = o.lang === 'ar';
  const font = rtl ? 'Arial' : 'Calibri';
  const run = (t: string | number, opts: { bold?: boolean; color?: string; size?: number } = {}) =>
    new d.TextRun({ text: String(t), bold: opts.bold, color: opts.color, size: opts.size ?? 18, font, rightToLeft: rtl });
  const para = (
    t: string | number,
    opts: { bold?: boolean; color?: string; size?: number; align?: (typeof d.AlignmentType)[keyof typeof d.AlignmentType] } = {},
  ) => new d.Paragraph({ children: [run(t, opts)], bidirectional: rtl, alignment: opts.align });
  const cell = (t: string | number, headCell = false, shade?: string) =>
    new d.TableCell({
      children: [para(t, { bold: headCell, color: headCell ? 'FFFFFF' : '122040', size: 17 })],
      shading: headCell
        ? { fill: NAVY, type: d.ShadingType.CLEAR, color: 'auto' }
        : shade
          ? { fill: shade, type: d.ShadingType.CLEAR, color: 'auto' }
          : undefined,
      margins: { top: 60, bottom: 60, left: 90, right: 90 },
    });
  const table = (header: string[], rows: (string | number)[][], boldLast = false) =>
    new d.Table({
      width: { size: 100, type: d.WidthType.PERCENTAGE },
      visuallyRightToLeft: rtl,
      rows: [
        new d.TableRow({ tableHeader: true, children: header.map((h) => cell(h, true)) }),
        ...rows.map(
          (r, i) =>
            new d.TableRow({
              children: r.map((v) => {
                const c = cell(v, false, i % 2 ? GREY : undefined);
                return boldLast && i === rows.length - 1
                  ? new d.TableCell({ children: [para(v, { bold: true, size: 17 })], margins: { top: 60, bottom: 60, left: 90, right: 90 } })
                  : c;
              }),
            }),
        ),
      ],
    });
  const children: (import('docx').Paragraph | import('docx').Table)[] = [
    para(o.title, { bold: true, size: 34, color: NAVY }),
    para(o.subtitle, { color: '56627A', size: 19 }),
    new d.Paragraph({ border: { bottom: { color: NAVY, size: 12, style: d.BorderStyle.SINGLE, space: 4 } }, children: [] }),
  ];
  if (o.sections.summary) {
    const total = report.totals;
    const cards = report.columns.slice(0, 4);
    children.push(new d.Paragraph({ children: [] }));
    children.push(
      new d.Table({
        width: { size: 100, type: d.WidthType.PERCENTAGE },
        visuallyRightToLeft: rtl,
        rows: [
          new d.TableRow({
            children: cards.map(
              (c) =>
                new d.TableCell({
                  children: [
                    para(text(c.label, o.lang), { color: '56627A', size: 16 }),
                    para(summaryCell(total[c.key], c.unit), { bold: true, size: 30, color: BLUE }),
                  ],
                  margins: { top: 100, bottom: 100, left: 120, right: 120 },
                  borders: {
                    top: { style: d.BorderStyle.SINGLE, size: 4, color: 'E4E9F2' },
                    bottom: { style: d.BorderStyle.SINGLE, size: 4, color: 'E4E9F2' },
                    left: { style: d.BorderStyle.SINGLE, size: 4, color: 'E4E9F2' },
                    right: { style: d.BorderStyle.SINGLE, size: 4, color: 'E4E9F2' },
                  },
                }),
            ),
          }),
        ],
      }),
    );
    children.push(new d.Paragraph({ children: [] }));
    children.push(para(o.words.summary, { bold: true, size: 24, color: NAVY }));
    children.push(
      table(
        [o.words.service, ...report.columns.map((c) => text(c.label, o.lang))],
        [
          ...report.rows.map((r) => [text(r.label, o.lang), ...report.columns.map((c) => summaryCell(r.values[c.key], c.unit))]),
          [o.words.total, ...report.columns.map((c) => summaryCell(report.totals[c.key], c.unit))],
        ],
        true,
      ),
    );
  }
  if (o.sections.list && list) {
    children.push(new d.Paragraph({ children: [] }));
    children.push(para(o.words.list, { bold: true, size: 24, color: NAVY }));
    children.push(
      table(
        cols.map((c) => c.label),
        list.rows.map((r) => cols.map((c) => cellValue(r, c, fields, o))),
      ),
    );
  }
  children.push(new d.Paragraph({ children: [] }));
  children.push(para(o.words.generated, { color: '8A93A6', size: 15 }));
  const wide = o.sections.list && cols.length > 6;
  const doc = new d.Document({
    creator: 'Masar',
    title: o.title,
    sections: [
      {
        properties: {
          page: {
            size: { orientation: wide ? d.PageOrientation.LANDSCAPE : d.PageOrientation.PORTRAIT },
            margin: { top: 900, bottom: 900, left: 900, right: 900 },
          },
        },
        children,
      },
    ],
  });
  const blob = await d.Packer.toBlob(doc);
  download(blob, `${fileBase}.docx`);
}
