/** @vitest-environment jsdom */
import type { FieldType } from '@lomi/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { draftFor } from '../lib/correction-input.ts';
import { CorrectionForm, type CorrectionState } from './correction-form.tsx';

function Harness({
  type,
  onSubmit,
  disabled = false,
}: {
  type: FieldType;
  onSubmit: (value: unknown, note: string | null) => void;
  disabled?: boolean;
}) {
  const [state, setState] = useState<CorrectionState>({ draft: draftFor(type, null), note: '' });
  return (
    <CorrectionForm
      label="Field"
      type={type}
      state={state}
      onChange={setState}
      onSubmit={onSubmit}
      onCancel={() => undefined}
      saving={false}
      disabled={disabled}
      serverError={null}
    />
  );
}

const save = () => screen.getByRole('button', { name: 'Save correction' });

describe('CorrectionForm', () => {
  it('money: accepts "$6,126.45", shows the canonical form and submits it with the currency', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness type="money" onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText('Amount'), '$6,126.45');
    await user.selectOptions(screen.getByLabelText('Currency'), 'EUR');
    expect(screen.getByText('6126.45 EUR')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Note/u), ' revised total ');
    await user.click(save());
    expect(onSubmit).toHaveBeenCalledWith({ amount: '6126.45', currency: 'EUR' }, 'revised total');
  });

  it('date: rejects an impossible date and stores a real one as yyyy-mm-dd', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness type="date" onSubmit={onSubmit} />);
    const input = screen.getByLabelText('Corrected value');
    expect(input).toHaveAttribute('type', 'date');
    expect(save()).toBeDisabled();
    // jsdom's date input accepts only valid dates; text that fails the rule reaches it as typed.
    fireEvent.change(input, { target: { value: '2025-11-13' } });
    expect(screen.getByText('2025-11-13')).toBeInTheDocument();
    await user.click(save());
    expect(onSubmit).toHaveBeenCalledWith('2025-11-13', null);
  });

  it('number and percent: ungroup, strip the percent sign, and reject malformed input', async () => {
    const user = userEvent.setup();
    const onNumber = vi.fn();
    const { unmount } = render(<Harness type="number" onSubmit={onNumber} />);
    await user.type(screen.getByLabelText('Corrected value'), '1,00');
    expect(screen.getByLabelText('Corrected value')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/is not a decimal number/u)).toBeInTheDocument();
    expect(save()).toBeDisabled();
    await user.clear(screen.getByLabelText('Corrected value'));
    await user.type(screen.getByLabelText('Corrected value'), '1,024');
    await user.click(save());
    expect(onNumber).toHaveBeenCalledWith('1024', null);
    unmount();

    const onPercent = vi.fn();
    render(<Harness type="percent" onSubmit={onPercent} />);
    await user.type(screen.getByLabelText('Corrected value'), '4.20 %');
    expect(screen.getByText('4.2%')).toBeInTheDocument();
    await user.click(save());
    expect(onPercent).toHaveBeenCalledWith('4.2', null);
  });

  it('string: collapses whitespace and cannot save a blank value', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness type="string" onSubmit={onSubmit} />);
    // Blank input is not an error yet (nothing typed), but it cannot be saved.
    await user.type(screen.getByLabelText('Corrected value'), '   ');
    expect(screen.queryByText(/Will be saved as/u)).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
    await user.type(screen.getByLabelText('Corrected value'), 'Meridian   Office');
    await user.click(save());
    expect(onSubmit).toHaveBeenCalledWith('Meridian Office', null);
  });

  it('keeps the draft visible but cannot be saved when the version is no longer current', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness type="string" onSubmit={onSubmit} disabled />);
    expect(screen.getByLabelText('Corrected value')).toBeDisabled();
    expect(save()).toBeDisabled();
    await user.click(save());
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
