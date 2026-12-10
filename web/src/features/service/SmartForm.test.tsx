import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FieldSpec, FormSchema } from '../../api/types';
import i18n from '../../i18n/i18n';
import { theme } from '../../theme/theme';
import { type FormValues, missingRequired, SmartForm, submittableValues } from './SmartForm';

const field = (f: Partial<FieldSpec> & Pick<FieldSpec, 'key' | 'type' | 'label'>): FieldSpec => ({ required: false, readOnly: false, config: {}, ...f });

/** The IT equipment form from the demo seed, cut down to what the rules touch. */
const form: FormSchema = {
  fields: [
    field({
      key: 'item',
      type: 'select',
      label: { en: 'Equipment', ar: 'الجهاز' },
      required: true,
      config: {
        options: [
          { value: 'laptop', label: { en: 'Laptop', ar: 'حاسوب محمول' } },
          { value: 'other', label: { en: 'Something else', ar: 'جهاز آخر' } },
        ],
      },
    }),
    field({
      key: 'otherItem',
      type: 'text',
      label: { en: 'Describe the equipment', ar: 'صف الجهاز' },
      visibleWhen: "item == 'other'",
      requiredWhen: "item == 'other'",
    }),
    field({ key: 'reason', type: 'textarea', label: { en: 'Why do you need it?', ar: 'سبب الطلب' }, required: true }),
  ],
};

function Harness({ initial = {} }: { initial?: FormValues }) {
  const [values, setValues] = useState<FormValues>(initial);
  return (
    <MantineProvider theme={theme}>
      <SmartForm form={form} values={values} onChange={setValues} errors={{}} />
    </MantineProvider>
  );
}

const message = (label: string) => `${label} is required`;

describe('SmartForm', () => {
  beforeEach(() => void i18n.changeLanguage('en'));
  afterEach(() => void i18n.changeLanguage('en'));

  it('hides a conditional field until its condition holds, then shows it as required', async () => {
    const { rerender } = render(<Harness />);
    expect(screen.queryByLabelText(/Describe the equipment/)).toBeNull();

    rerender(<Harness key="other" initial={{ item: 'other' }} />);
    const input = screen.getByLabelText(/Describe the equipment/);
    expect(input).toBeRequired();
  });

  it('passes typed text to the parent', async () => {
    render(<Harness initial={{ item: 'other' }} />);
    await userEvent.type(screen.getByLabelText(/Describe the equipment/), 'Dock');
    expect(screen.getByLabelText(/Describe the equipment/)).toHaveValue('Dock');
  });

  it('draws Arabic labels when the language is Arabic', async () => {
    await i18n.changeLanguage('ar');
    render(<Harness initial={{ item: 'other' }} />);
    expect(screen.getByLabelText(/صف الجهاز/)).toBeInTheDocument();
    expect(screen.getByLabelText(/سبب الطلب/)).toBeInTheDocument();
  });
});

describe('submittableValues', () => {
  it('drops answers to hidden fields and empty answers, and trims text', () => {
    expect(submittableValues(form, { item: 'laptop', otherItem: 'left over', reason: '  New starter  ' })).toEqual({ item: 'laptop', reason: 'New starter' });
    expect(submittableValues(form, { item: 'other', otherItem: 'Dock', reason: '' })).toEqual({ item: 'other', otherItem: 'Dock' });
  });
});

describe('missingRequired', () => {
  it('reports only visible required fields that are empty', () => {
    expect(missingRequired(form, { item: 'laptop' }, message, 'en')).toEqual({ reason: 'Why do you need it? is required' });
    expect(missingRequired(form, { item: 'other', reason: 'x' }, message, 'en')).toEqual({ otherItem: 'Describe the equipment is required' });
    expect(missingRequired(form, { item: 'other', reason: 'x' }, message, 'ar')).toEqual({ otherItem: 'صف الجهاز is required' });
  });
});
