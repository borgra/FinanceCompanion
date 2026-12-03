import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { IncomeSource } from '../../domain/incomeSource';
import { createMockIncomeSourceRepository } from '../../domain/incomeSourceRepository';
import { IncomeSourcesPage } from './IncomeSourcesPage';

const renderPage = (initialSources: IncomeSource[] = []) => {
  const repository = createMockIncomeSourceRepository({ initialSources });
  render(<IncomeSourcesPage repository={repository} />);
  return repository;
};

const source = (
  overrides: Partial<IncomeSource> & Pick<IncomeSource, 'id' | 'name'>,
): IncomeSource => {
  const { id, name, ...rest } = overrides;

  return {
    id,
    name,
    type: 'Salary',
    cadence: 'Bi-weekly',
    periods: [
      {
        id: `${id}-period-1`,
        startDate: '2026-01-01',
        yearlyGrossAmount: 130000,
        netPercentage: 72,
      },
    ],
    status: 'Active',
    createdAt: '2026-06-30T00:00:00.000Z',
    updatedAt: '2026-06-30T00:00:00.000Z',
    ...rest,
  };
};

async function fillRequiredCreateFields() {
  await userEvent.type(screen.getByLabelText(/source name/i), 'Main job');
  await userEvent.type(screen.getByLabelText(/start date/i), '2026-01-01');
  await userEvent.type(screen.getByLabelText(/yearly gross pay/i), '130000');
  await userEvent.type(screen.getByLabelText(/net percentage/i), '72');
}

const payDate = (date: string) => screen.getByLabelText(`Pay date for ${date} paycheck`);
const netPay = (date: string) => screen.getByLabelText(`Net pay amount for ${date} paycheck`);
const scheduleYear = (year: string) => fireEvent.change(screen.getByLabelText('Schedule year'), { target: { value: year } });

describe('IncomeSourcesPage', () => {
  it('starts from an empty state and creates an income source', async () => {
    renderPage();

    expect(await screen.findByText(/no income sources yet/i)).toBeInTheDocument();

    await userEvent.click(
      screen.getAllByRole('button', { name: /add income source/i })[0],
    );
    await fillRequiredCreateFields();
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('Main job')).toBeInTheDocument();
    expect(screen.getByText('$10,833.33')).toBeInTheDocument();
    expect(screen.getByText('$130,000.00')).toBeInTheDocument();
    expect(screen.getByText('$7,800.00')).toBeInTheDocument();
    expect(screen.getByText('$93,600.00')).toBeInTheDocument();
    expect(screen.getByText('72%')).toBeInTheDocument();
    expect(screen.getByText(/1 period/i)).toBeInTheDocument();
  });

  it('blocks blank required fields and invalid period values', async () => {
    renderPage();

    await userEvent.click(
      await screen.findByRole('button', { name: /add income source/i }),
    );
    await userEvent.type(screen.getByLabelText(/yearly gross pay/i), '-1');
    await userEvent.type(screen.getByLabelText(/net percentage/i), '101');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(screen.getByText(/enter a source name/i)).toBeInTheDocument();
    expect(screen.getByText(/enter a start date/i)).toBeInTheDocument();
    expect(screen.getByText(/enter a positive yearly gross amount/i)).toBeInTheDocument();
    expect(screen.getByText(/enter a net percentage greater than 0 and up to 100/i)).toBeInTheDocument();
  });

  it('keeps salary type fixed and defaults pay frequency to bi-weekly when setting up a schedule', async () => {
    renderPage();

    await userEvent.click(
      await screen.findByRole('button', { name: /add income source/i }),
    );

    expect(screen.getByText('Salary')).toBeInTheDocument();
    expect(screen.queryByLabelText(/source type/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /pay frequency/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/payment timing note/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/notes/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/start date/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/end date/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /set up pay schedule/i }));
    expect(screen.getByLabelText('First payday')).toHaveFocus();
    expect(screen.getByRole('combobox', { name: /pay frequency/i })).toHaveValue('Bi-weekly');
  });

  it('saves multiple inline edits together and keeps them through year changes and a failed save', async () => {
    const user = userEvent.setup();
    const repository = renderPage([source({ id: 'main', name: 'Main job' })]);
    const update = vi.spyOn(repository, 'updateIncomeSource');

    await user.click(await screen.findByRole('button', { name: /expand main job source/i }));
    await user.click(screen.getByRole('button', { name: /set up pay schedule/i }));
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    expect(screen.getByText('Enter the first payday.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('First payday'), { target: { value: '2026-01-31' } });
    await user.selectOptions(screen.getByRole('combobox', { name: /pay frequency/i }), 'Monthly');
    scheduleYear('2026');
    expect(netPay('2026-02-28')).toHaveValue('7800.00');
    expect(screen.queryByRole('button', { name: /apply edit/i })).not.toBeInTheDocument();
    fireEvent.change(payDate('2026-02-28'), { target: { value: '2027-01-02' } });
    fireEvent.change(netPay('2026-02-28'), { target: { value: '1650.555' } });
    await user.click(screen.getByRole('button', { name: 'Next year' }));
    fireEvent.change(netPay('2027-01-31'), { target: { value: '2000' } });
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/up to two decimal places/i);
    expect(update).not.toHaveBeenCalled();
    expect(netPay('2026-02-28')).toHaveFocus();
    expect(netPay('2026-02-28')).toHaveValue('1650.555');
    expect(payDate('2026-02-28')).toHaveValue('2027-01-02');
    fireEvent.change(netPay('2026-02-28'), { target: { value: '1650.55' } });

    const grossPay = screen.getByLabelText(/yearly gross pay/i);
    fireEvent.change(grossPay, { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter a positive yearly gross amount.')).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
    fireEvent.change(grossPay, { target: { value: '130000' } });

    update.mockRejectedValueOnce(new Error('Try saving again.'));
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    expect(await screen.findByText('Try saving again.')).toBeInTheDocument();
    expect(netPay('2026-02-28')).toHaveValue('1650.55');
    expect(payDate('2026-02-28')).toHaveValue('2027-01-02');
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    await user.click(await screen.findByRole('button', { name: /expand main job source/i }));
    expect(update).toHaveBeenCalledTimes(2);
    const [saved] = await repository.listIncomeSources();
    expect(saved.cadence).toBe('Monthly');
    expect(saved.paySchedule).toEqual({
      startDate: '2026-01-31',
      overrides: [
        { scheduledDate: '2026-02-28', date: '2027-01-02', amount: 1650.55 },
        { scheduledDate: '2027-01-31', amount: 2000 },
      ],
    });

    scheduleYear('2027');
    expect(within(screen.getByRole('table', { name: 'Pay schedule for 2027' })).getByDisplayValue('2027-01-02')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset 2026-02-28 paycheck to schedule' }));
    expect(payDate('2026-02-28')).toHaveValue('2026-02-28');
    expect(netPay('2026-02-28')).toHaveValue('7800.00');
    fireEvent.change(screen.getByLabelText(/yearly gross pay/i), { target: { value: '140000' } });
    expect(netPay('2026-02-28')).toHaveValue('8400.00');
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    await screen.findByRole('button', { name: /expand main job source/i });
    expect((await repository.listIncomeSources())[0].paySchedule?.overrides)
      .toEqual([{ scheduledDate: '2027-01-31', amount: 2000 }]);
  });

  it('browses full calendar years and keeps an adjusted payday in its effective year', async () => {
    const user = userEvent.setup();
    renderPage([source({
      id: 'main',
      name: 'Main job',
      cadence: 'Monthly',
      periods: [{ id: 'salary', startDate: '2025-01-01', yearlyGrossAmount: 120_000, netPercentage: 75 }],
      paySchedule: {
        startDate: '2025-01-31',
        overrides: [{ scheduledDate: '2026-12-31', date: '2027-01-02', amount: 1250 }],
      },
    })]);

    await user.click(await screen.findByRole('button', { name: /expand main job source/i }));
    const navigation = screen.getByRole('group', { name: 'Calendar year' });
    const year = within(navigation).getByRole('textbox', { name: 'Schedule year' });
    const previous = within(navigation).getByRole('button', { name: 'Previous year' });
    const next = within(navigation).getByRole('button', { name: 'Next year' });
    const dates = () => within(screen.getByRole('table', { name: /pay schedule for/i }))
      .getAllByRole('row').slice(1).map((row) => row.querySelector('input[type="date"]')?.getAttribute('value'));

    fireEvent.change(year, { target: { value: '2025' } });
    expect(dates()).toHaveLength(12);
    expect(dates()[0]).toBe('2025-01-31');
    expect(dates()[11]).toBe('2025-12-31');

    await user.click(next);
    expect(next).toHaveFocus();
    expect(year).toHaveValue('2026');
    expect(dates()).toHaveLength(11);
    expect(dates()[0]).toBe('2026-01-31');
    expect(dates()[10]).toBe('2026-11-30');

    await user.keyboard('{Enter}');
    expect(year).toHaveValue('2027');
    expect(dates()[0]).toBe('2027-01-02');
    expect(dates()).toHaveLength(13);

    await user.click(previous);
    expect(year).toHaveValue('2026');
    await user.click(previous);
    expect(year).toHaveValue('2025');
    expect(previous).toBeDisabled();
    fireEvent.change(year, { target: { value: '2024' } });
    expect(screen.getByText('Enter 2025 or a later year.')).toBeInTheDocument();
    expect(dates()[0]).toBe('2025-01-31');
    fireEvent.blur(year);
    expect(year).toHaveValue('2025');
  });

  it('updates net pay across salary periods and enforces both ends of the source date range', async () => {
    const user = userEvent.setup();
    const repository = renderPage([source({
      id: 'main',
      name: 'Main job',
      cadence: 'Monthly',
      periods: [
        { id: 'salary', startDate: '2025-12-01', endDate: '2026-01-31', yearlyGrossAmount: 60_000, netPercentage: 80 },
        { id: 'raise', startDate: '2026-02-01', endDate: '2026-04-15', yearlyGrossAmount: 90_000, netPercentage: 80 },
      ],
      paySchedule: { startDate: '2025-11-30', overrides: [] },
    })]);

    await user.click(await screen.findByRole('button', { name: /expand main job source/i }));
    const year = screen.getByRole('textbox', { name: 'Schedule year' });
    fireEvent.change(year, { target: { value: '2026' } });
    expect(screen.getByRole('button', { name: 'Next year' })).toBeDisabled();
    expect(netPay('2026-01-30')).toHaveValue('4000.00');
    expect(netPay('2026-02-28')).toHaveValue('6000.00');
    expect(screen.queryByLabelText('Pay date for 2026-04-30 paycheck')).not.toBeInTheDocument();
    const date = payDate('2026-02-28');
    expect(date).toHaveAttribute('min', '2025-12-01');
    expect(date).toHaveAttribute('max', '2026-04-15');
    fireEvent.change(date, { target: { value: '2026-04-16' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(date).toHaveAccessibleDescription('Enter a pay date from 2025-12-01 through 2026-04-15.');
    fireEvent.change(date, { target: { value: '2026-04-15' } });
    await user.click(screen.getByRole('button', { name: 'Previous year' }));
    expect(year).toHaveValue('2025');
    expect(screen.getByRole('button', { name: 'Previous year' })).toBeDisabled();
    expect(screen.queryByLabelText('Pay date for 2025-11-30 paycheck')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: /expand main job source/i });
    expect((await repository.listIncomeSources())[0].paySchedule?.overrides)
      .toEqual([{ scheduledDate: '2026-02-28', date: '2026-04-15' }]);
  });

  it('protects unsaved paycheck edits when the income source is collapsed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const user = userEvent.setup();
    renderPage([source({
      id: 'main',
      name: 'Main job',
      cadence: 'Monthly',
      paySchedule: { startDate: '2026-01-01', overrides: [] },
    })]);

    await user.click(await screen.findByRole('button', { name: /expand main job source/i }));
    fireEvent.change(screen.getByLabelText('Schedule year'), { target: { value: '2026' } });
    fireEvent.change(netPay('2026-01-01'), { target: { value: '1650.55' } });

    const collapse = screen.getByRole('button', { name: /collapse main job source/i });
    await user.click(collapse);
    expect(netPay('2026-01-01')).toHaveValue('1650.55');
    await user.click(collapse);
    expect(screen.queryByLabelText('Net pay amount for 2026-01-01 paycheck')).not.toBeInTheDocument();
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockRestore();
  });

  it('finds an invalid inline edit in the original year after the date range is shortened', async () => {
    const user = userEvent.setup();
    renderPage([source({
      id: 'main',
      name: 'Main job',
      cadence: 'Monthly',
      periods: [{ id: 'salary', startDate: '2025-12-01', yearlyGrossAmount: 120_000, netPercentage: 75 }],
      paySchedule: {
        startDate: '2025-12-01',
        overrides: [{ scheduledDate: '2025-12-01', date: '2027-01-02' }],
      },
    })]);

    await user.click(await screen.findByRole('button', { name: /expand main job source/i }));
    scheduleYear('2027');
    fireEvent.change(netPay('2025-12-01'), { target: { value: '1.001' } });
    fireEvent.change(screen.getByLabelText(/end date/i), { target: { value: '2026-12-31' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Schedule year')).toHaveValue('2025');
    expect(netPay('2025-12-01')).toHaveFocus();
    expect(netPay('2025-12-01')).toHaveValue('1.001');
  });

  it('requires resolving paycheck edits invalidated by a new frequency and keeps matching edits', async () => {
    const user = userEvent.setup();
    const repository = renderPage([source({
      id: 'main',
      name: 'Main job',
      paySchedule: {
        startDate: '2026-01-01',
        overrides: [{ scheduledDate: '2026-01-01', amount: 0 }, { scheduledDate: '2026-01-15', amount: 100 }],
      },
    })]);

    await user.click(await screen.findByRole('button', { name: /expand main job source/i }));
    await user.selectOptions(screen.getByRole('combobox', { name: /pay frequency/i }), 'Monthly');
    expect(screen.getByRole('alert')).toHaveTextContent(/one edited payday/i);

    await user.click(screen.getByRole('button', { name: /^save$/i }));
    expect((await repository.listIncomeSources())[0].cadence).toBe('Bi-weekly');
    await user.click(screen.getByRole('button', { name: /reset incompatible edits/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    await screen.findByRole('button', { name: /expand main job source/i });
    const [saved] = await repository.listIncomeSources();
    expect(saved.cadence).toBe('Monthly');
    expect(saved.paySchedule?.overrides).toEqual([{ scheduledDate: '2026-01-01', amount: 0 }]);
  });

  it('adds multiple non-overlapping periods under one source', async () => {
    const repository = renderPage();

    await userEvent.click(
      await screen.findByRole('button', { name: /add income source/i }),
    );
    await fillRequiredCreateFields();
    await userEvent.type(screen.getByLabelText(/end date/i), '2026-12-31');
    await userEvent.click(screen.getByRole('button', { name: /add period/i }));

    const startDates = screen.getAllByLabelText(/start date/i);
    const yearlyGrossFields = screen.getAllByLabelText(/yearly gross pay/i);
    const netPercentageFields = screen.getAllByLabelText(/net percentage/i);

    await userEvent.type(startDates[1], '2027-01-01');
    await userEvent.type(yearlyGrossFields[1], '140000');
    await userEvent.type(netPercentageFields[1], '73');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('Main job')).toBeInTheDocument();
    expect(screen.getByText(/2 periods/i)).toBeInTheDocument();
    const [savedSource] = await repository.listIncomeSources();
    expect(savedSource.periods).toHaveLength(2);
  });

  it('blocks overlapping periods for the same source', async () => {
    renderPage();

    await userEvent.click(
      await screen.findByRole('button', { name: /add income source/i }),
    );
    await fillRequiredCreateFields();
    await userEvent.type(screen.getByLabelText(/end date/i), '2026-12-31');
    await userEvent.click(screen.getByRole('button', { name: /add period/i }));

    const startDates = screen.getAllByLabelText(/start date/i);
    const yearlyGrossFields = screen.getAllByLabelText(/yearly gross pay/i);
    const netPercentageFields = screen.getAllByLabelText(/net percentage/i);

    await userEvent.type(startDates[1], '2026-06-01');
    await userEvent.type(yearlyGrossFields[1], '140000');
    await userEvent.type(netPercentageFields[1], '73');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(
      screen.getAllByText(/periods cannot overlap for the same source/i),
    ).toHaveLength(2);
  });

  it('sorts active sources first and filters by status', async () => {
    renderPage([
      source({ id: '2', name: 'Zoo side work', status: 'Inactive' }),
      source({ id: '1', name: 'Alpha job', status: 'Active' }),
      source({ id: '3', name: 'Beta job', status: 'Active' }),
    ]);

    await screen.findByText('Alpha job');
    const rows = screen.getAllByRole('article');
    expect(within(rows[0]).getByText('Alpha job')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Beta job')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Inactive' }));
    expect(screen.getByText('Zoo side work')).toBeInTheDocument();
    expect(screen.queryByText('Alpha job')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'All' }));
    expect(screen.getByText('Alpha job')).toBeInTheDocument();
    expect(screen.getByText('Zoo side work')).toBeInTheDocument();
  });

  it('starts income source rows collapsed and expands inline for editing', async () => {
    renderPage([source({ id: 'stable-id', name: 'Main job' })]);

    expect(await screen.findByText('Main job')).toBeInTheDocument();
    expect(screen.queryByLabelText(/source name/i)).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: /expand main job source/i }),
    );

    expect(await screen.findByLabelText(/source name/i)).toHaveValue('Main job');
    expect(
      screen.getByRole('button', { name: /collapse main job source/i }),
    ).toHaveAttribute('aria-expanded', 'true');
  });

  it('can collapse an expanded income source row', async () => {
    const user = userEvent.setup();
    renderPage([source({ id: 'stable-id', name: 'Main job' })]);

    await user.click(
      await screen.findByRole('button', { name: /expand main job source/i }),
    );
    expect(await screen.findByLabelText(/source name/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /collapse main job source/i }));

    expect(screen.queryByLabelText(/source name/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /expand main job source/i }),
    ).toHaveAttribute('aria-expanded', 'false');
  });

  it('edits an income source without changing identity', async () => {
    const repository = renderPage([
      source({ id: 'stable-id', name: 'Old name' }),
    ]);

    await userEvent.click(
      await screen.findByRole('button', { name: /expand old name source/i }),
    );
    await userEvent.clear(screen.getByLabelText(/source name/i));
    await userEvent.type(screen.getByLabelText(/source name/i), 'New name');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('New name')).toBeInTheDocument();
    const [savedSource] = await repository.listIncomeSources();
    expect(savedSource.id).toBe('stable-id');
  });

  it('does not show status action buttons on collapsed source rows', async () => {
    renderPage([source({ id: '1', name: 'Main job' })]);

    expect(await screen.findByText('Main job')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark inactive/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reactivate/i })).not.toBeInTheDocument();
  });

  it('deactivates and reactivates sources through the expanded form', async () => {
    renderPage([source({ id: '1', name: 'Main job' })]);

    await userEvent.click(
      await screen.findByRole('button', { name: /expand main job source/i }),
    );
    await userEvent.click(screen.getByLabelText('Inactive'));
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText(/no active sources/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Inactive' }));
    await userEvent.click(screen.getByRole('button', { name: /expand main job source/i }));
    await userEvent.click(screen.getByLabelText('Active'));
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('Main job')).toBeInTheDocument();
    expect(within(screen.getByRole('article')).getByText('Active')).toBeInTheDocument();
  });

  it('preserves values after save failure and allows retry', async () => {
    let shouldFail = true;
    const repository = createMockIncomeSourceRepository({
      shouldFail: () => shouldFail,
    });
    render(<IncomeSourcesPage repository={repository} />);

    await userEvent.click(
      await screen.findByRole('button', { name: /add income source/i }),
    );
    await fillRequiredCreateFields();
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/unable to save/i);
    expect(screen.getByDisplayValue('Main job')).toBeInTheDocument();

    shouldFail = false;
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(await screen.findByText('Main job')).toBeInTheDocument();
  });

  it('warns before discarding unsaved form changes', async () => {
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderPage();

    await userEvent.click(
      await screen.findByRole('button', { name: /add income source/i }),
    );
    await userEvent.type(screen.getByLabelText(/source name/i), 'Draft source');
    await userEvent.click(screen.getByRole('button', { name: /cancel/i }));

    expect(screen.getByDisplayValue('Draft source')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(await screen.findByText(/no income sources yet/i)).toBeInTheDocument();
  });

  it('keeps filter controls keyboard reachable', async () => {
    renderPage([source({ id: '1', name: 'Main job' })]);
    await screen.findByText('Main job');

    await userEvent.tab();
    expect(screen.getByRole('button', { name: /add income source/i })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('tab', { name: 'All' })).toHaveFocus();
  });
});

describe('decimal Net Percentage', () => {
  it('saves a decimal Net Percentage without rounding it', async () => {
    const repository = renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /add income source/i }));
    await userEvent.type(screen.getByLabelText(/source name/i), 'Decimal pay');
    await userEvent.type(screen.getByLabelText(/start date/i), '2026-01-01');
    await userEvent.type(screen.getByLabelText(/yearly gross pay/i), '130000');
    await userEvent.type(screen.getByLabelText(/net percentage/i), '72.55');

    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    const [savedSource] = await repository.listIncomeSources();
    expect(savedSource.periods[0].netPercentage).toBe(72.55);
  });
});
