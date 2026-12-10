import { describe, expect, it } from 'vitest';
import { fieldsFromLines, splitLabel } from './paperFields';

const L = (text: string, confidence = 0.9) => ({ text, confidence });

describe('paper form reading', () => {
  it('splits a bilingual label', () => {
    expect(splitLabel('Reason / السبب:')).toEqual({ en: 'Reason', ar: 'السبب' });
    expect(splitLabel('Employee name')).toEqual({ en: 'Employee name', ar: '' });
  });

  it('turns a leave form into a title and typed fields, skipping the signature', () => {
    const r = fieldsFromLines([
      L('طلب إجازة / Leave Request'),
      L('Employee name / اسم الموظف: ____________', 0.98),
      L('Type of leave ☐ Annual ☐ Sick ☐ Unpaid', 0.94),
      L('From ______ To ______', 0.91),
      L('Reason / السبب: ____________________', 0.72),
      L('Number of days: ____'),
      L('Signature / التوقيع: ____________'),
    ]);
    expect(r.title).toEqual({ en: 'Leave Request', ar: 'طلب إجازة' });
    expect(r.fields.map((f) => [f.label.en, f.type])).toEqual([
      ['Employee name', 'text'],
      ['Type of leave', 'select'],
      ['From', 'date'],
      ['To', 'date'],
      ['Reason', 'textarea'],
      ['Number of days', 'number'],
    ]);
    expect(r.fields[1]!.options!.map((o) => o.en)).toEqual(['Annual', 'Sick', 'Unpaid']);
    expect(r.fields[4]!.label.ar).toBe('السبب');
    expect(r.fields[0]!.prefill).toBe('requester.displayName');
    expect(r.skipped).toEqual(['Signature / التوقيع']);
  });

  it('reads what text recognition really returns: marks, colons at the edge, shuffled tick boxes, no writing lines', () => {
    const W = (s: string) => s.split(' ').map((text, i) => ({ text, x: i * 10 }));
    const r = fieldsFromLines([
      { text: '\u200eLeave Request\u200f | طلب إجازة', confidence: 0.96 },
      {
        text: ':اسم الموظف / \u200eEmployee name\u200f',
        confidence: 0.95,
        words: [
          { text: 'Employee', x: 0 },
          { text: 'name', x: 10 },
          { text: '/', x: 20 },
          { text: 'الموظف', x: 30 },
          { text: ':اسم', x: 40 },
        ],
      },
      {
        text: '\u200eSick OJ Unpaid\u200f لا \u200eType of leave: 0 Annual\u200f',
        confidence: 0.86,
        words: W('Type of leave: 0 Annual\u200f لا\u200f \u200eSick OJ Unpaid'),
      },
      { text: '\u200eFrom To\u200f', confidence: 0.96, words: W('From To') },
      { text: '\u200eNumber of days:\u200f', confidence: 0.96, words: W('Number of days:') },
      { text: ':السبب / \u200eReason\u200f', confidence: 0.89 },
      { text: ':التوقيع / \u200eSignature\u200f', confidence: 0.9 },
    ]);
    expect(r.title).toEqual({ en: 'Leave Request', ar: 'طلب إجازة' });
    expect(r.fields.map((f) => [f.label.en, f.label.ar, f.type])).toEqual([
      ['Employee name', 'اسم الموظف', 'text'],
      ['Type of leave', '', 'select'],
      ['From', '', 'date'],
      ['To', '', 'date'],
      ['Number of days', '', 'number'],
      ['Reason', 'السبب', 'textarea'],
    ]);
    expect(r.fields[1]!.options!.map((o) => o.en)).toEqual(['Annual', 'Sick', 'Unpaid']);
    expect(r.skipped).toHaveLength(1);
  });

  it('reads an Arabic-only form', () => {
    const r = fieldsFromLines([L('نموذج طلب'), L('تاريخ الطلب: ........'), L('المبلغ المطلوب: ........'), L('ملاحظات: ........')]);
    expect(r.fields.map((f) => [f.label.ar, f.type])).toEqual([
      ['تاريخ الطلب', 'date'],
      ['المبلغ المطلوب', 'number'],
      ['ملاحظات', 'textarea'],
    ]);
  });
});
