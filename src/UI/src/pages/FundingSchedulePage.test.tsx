import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultMonthlyRecords, type Account } from '../domain/account';
import { createMockAccountRepository } from '../domain/accountRepository';
import type { IncomeSource } from '../domain/incomeSource';
import { createMockIncomeSourceRepository } from '../domain/incomeSourceRepository';
import { createProjectionPeriod } from '../domain/projectionPeriod';
import { FundingSchedulePage } from './FundingSchedulePage';

const account = (overrides: Partial<Account>): Account => ({
  id: 'acc-test',
  name: 'Test Account',
  type: 'Checking',
  startingBalance: 0,
  startDate: '2026-01-01',
  yieldRate: 0,
  assignedIncomeSourceIds: [],
  columns: [],
  monthlyRecords: defaultMonthlyRecords(),
  createdAt: '2026-06-30T00:00:00.000Z',
  updatedAt: '2026-06-30T00:00:00.000Z',
  ...overrides,
});

const incomeSource = (overrides: Partial<IncomeSource> = {}): IncomeSource => ({
  id: 'income-source-primary',
  name: 'Primary Employer',
  type: 'Salary',
  cadence: 'Bi-weekly',
  periods: [
    {
      id: 'period-1',
      startDate: '2025-01-01',
      yearlyGrossAmount: 80000,
      netPercentage: 75,
    },
  ],
  status: 'Active',
  createdAt: '2026-06-30T00:00:00.000Z',
  updatedAt: '2026-06-30T00:00:00.000Z',
  ...overrides,
});

describe('FundingSchedulePage', () => {
  beforeEach(() => vi.setSystemTime(new Date(2026, 10, 29, 12)));
  afterEach(() => vi.useRealTimers());

  it('creates and deletes investment accounts from the investing workflow', async () => {
    const repository = createMockAccountRepository({
      initialAccounts: [
        account({
          id: 'checking-one',
          name: 'Primary Checking',
          type: 'Checking',
        }),
      ],
    });
    const incomeRepository = createMockIncomeSourceRepository({
      initialSources: [incomeSource()],
    });

    render(
      <FundingSchedulePage
        accountRepository={repository}
        incomeRepository={incomeRepository}
      />,
    );

    expect(
      await screen.findByRole('heading', { name: 'After-Tax Accounts' }),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /add account/i }));
    await userEvent.type(screen.getByLabelText(/account name/i), 'Company 401k');
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /investment account type/i }),
      '401k',
    );
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /brokerage/i }), 'eTrade');
    await userEvent.type(screen.getByLabelText(/yearly contribution/i), '12000');
    await userEvent.selectOptions(screen.getByLabelText(/^employer$/i), 'income-source-primary');
    await userEvent.clear(screen.getByLabelText(/match rate/i));
    await userEvent.type(screen.getByLabelText(/match rate/i), '50');
    await userEvent.clear(screen.getByLabelText(/match cap/i));
    await userEvent.type(screen.getByLabelText(/match cap/i), '6');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('heading', { name: 'Before-Tax Accounts' })).toBeInTheDocument();
    expect(screen.getAllByText('Company 401k')[0]).toBeInTheDocument();

    let accounts = await repository.listAccounts();
    const createdAccount = accounts.find((item) => item.name === 'Company 401k');
    expect(createdAccount?.type).toBe('Investment');
    expect(createdAccount?.investmentAccountType).toBe('401k');
    expect(createdAccount?.investmentBrokerage).toBe('eTrade');
    expect(createdAccount?.startingBalance).toBe(0);
    expect(createdAccount?.yearlyContribution).toBe(12000);
    expect(createdAccount?.employerIncomeSourceId).toBe('income-source-primary');
    expect(createdAccount?.employerMatchRatePercent).toBe(50);
    expect(createdAccount?.employerMatchCapPercent).toBe(6);
    expect(createdAccount?.employerMatchStartDate).toBe('2026-01-01');

    vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
    await userEvent.click(screen.getByRole('button', { name: /delete company 401k/i }));

    await waitFor(() => {
      expect(screen.queryByText('Company 401k')).not.toBeInTheDocument();
    });
    accounts = await repository.listAccounts();
    expect(accounts.some((item) => item.name === 'Company 401k')).toBe(false);
  });

  it('aggregates checking investment amounts and saves non-payroll allocations', async () => {
    vi.setSystemTime(new Date(2026, 6, 1, 12));
    const checkingOne = account({
      id: 'checking-one',
      name: 'Primary Checking',
      type: 'Checking',
    });
    checkingOne.monthlyRecords[8].invest = 2000;
    const checkingTwo = account({
      id: 'checking-two',
      name: 'Secondary Checking',
      type: 'Checking',
    });
    checkingTwo.monthlyRecords[8].invest = 2000;

    const taxable = account({
      id: 'taxable',
      name: 'Brokerage',
      type: 'Investment',
      investmentAccountType: 'Taxable',
    });
    const ira = account({
      id: 'ira',
      name: 'Roth IRA',
      type: 'Investment',
      investmentAccountType: 'IRA',
    });
    const hsa = account({
      id: 'hsa',
      name: 'Health HSA',
      type: 'Investment',
      investmentAccountType: 'HSA',
      yearlyContribution: 3600,
      employerIncomeSourceId: 'income-source-primary',
      employerMatchRatePercent: 50,
      employerMatchCapPercent: 6,
      employerMatchStartDate: '2026-01-01',
    });

    const repository = createMockAccountRepository({
      initialAccounts: [checkingOne, checkingTwo, taxable, ira, hsa],
    });
    const incomeRepository = createMockIncomeSourceRepository({
      initialSources: [incomeSource()],
    });

    render(
      <FundingSchedulePage
        accountRepository={repository}
        incomeRepository={incomeRepository}
      />,
    );

    expect((await screen.findAllByText('Brokerage'))[0]).toBeInTheDocument();
    expect(screen.queryAllByText('Health HSA')).toHaveLength(0);
    expect(screen.getByRole('tab', { name: 'After-Tax Accounts' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Before-Tax Accounts' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'HSA' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'After-Tax Accounts' })).toBeInTheDocument();
    expect(screen.getAllByText(/Current Contributions:/i)[0]).toBeInTheDocument();
    expect(screen.getAllByText('$4,000.00')[0]).toBeInTheDocument();
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(screen.getByText('% Income (Gross)')).toBeInTheDocument();
    expect(screen.getByText('% Income (Net)')).toBeInTheDocument();
    expect(screen.getByLabelText('Brokerage Sep-26 allocation')).toBeInTheDocument();
    expect(screen.getByLabelText('Roth IRA Sep-26 allocation')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Brokerage Sep-26 allocation'), '3500');
    await userEvent.type(screen.getByLabelText('Roth IRA Sep-26 allocation'), '1000');

    await userEvent.click(screen.getByRole('tab', { name: 'Before-Tax Accounts' }));
    expect(screen.getByRole('heading', { name: 'Before-Tax Accounts' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Roth IRA Sep-26 allocation')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Brokerage Sep-26 allocation')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /remaining/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'HSA' }));
    expect(screen.getByRole('heading', { name: 'HSA Accounts' })).toBeInTheDocument();
    expect(
      screen.getByText((_, element) =>
        element?.textContent === 'Current Contributions: $3,150.00',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: /health hsa employee/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: /health hsa employer match/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /remaining/i })).not.toBeInTheDocument();
    expect(screen.getAllByText('$300.00')[0]).toBeInTheDocument();
    expect(screen.getAllByText('$150.00')[0]).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /save changes/i })).not.toBeDisabled();
    });

    const accounts = await repository.listAccounts();
    expect(
      accounts.find((item) => item.id === 'taxable')?.monthlyRecords[8].invest,
    ).toBe(3500);
    expect(accounts.find((item) => item.id === 'ira')?.monthlyRecords[8].invest).toBe(500);
  });

  it('supports shared table column movement and allocation fill-down', async () => {
    const checking = account({
      id: 'checking-one',
      name: 'Primary Checking',
      type: 'Checking',
    });
    checking.monthlyRecords = defaultMonthlyRecords().map((record) => ({
      ...record,
      invest: 1200,
    }));

    const taxable = account({
      id: 'taxable',
      name: 'Brokerage',
      type: 'Investment',
      investmentAccountType: 'Taxable',
    });
    const ira = account({
      id: 'ira',
      name: 'Roth IRA',
      type: 'Investment',
      investmentAccountType: 'IRA',
    });

    const repository = createMockAccountRepository({
      initialAccounts: [checking, taxable, ira],
    });
    const incomeRepository = createMockIncomeSourceRepository({
      initialSources: [incomeSource()],
    });

    render(
      <FundingSchedulePage
        accountRepository={repository}
        incomeRepository={incomeRepository}
      />,
    );

    expect((await screen.findAllByText('Brokerage'))[0]).toBeInTheDocument();

    let columnHeaders = screen.getAllByRole('columnheader');
    expect(columnHeaders[2]).toHaveTextContent('Brokerage');
    expect(columnHeaders[3]).toHaveTextContent('Roth IRA');

    await userEvent.hover(columnHeaders[3]);
    await userEvent.click(screen.getByRole('button', { name: /move roth ira left/i }));

    columnHeaders = screen.getAllByRole('columnheader');
    expect(columnHeaders[2]).toHaveTextContent('Roth IRA');
    expect(columnHeaders[3]).toHaveTextContent('Brokerage');

    const januaryBrokerageCell = screen.getByLabelText('Brokerage Jan-26 allocation');
    await userEvent.click(januaryBrokerageCell);
    await userEvent.clear(januaryBrokerageCell);
    await userEvent.type(januaryBrokerageCell, '500');
    await userEvent.click(
      screen.getByRole('button', {
        name: /auto-populate brokerage from jan-26 down/i,
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    expect(accounts.find((item) => item.id === 'taxable')?.monthlyRecords.map(
      (record) => record.invest,
    )).toEqual(Array(12).fill(500));
  });

  it('splits before-tax payroll accounts into employee and employer match columns', async () => {
    const payroll401k = account({
      id: 'payroll-401k',
      name: 'Company 401k',
      type: 'Investment',
      investmentAccountType: '401k',
      yearlyContribution: 12000,
      employerIncomeSourceId: 'income-source-primary',
      employerMatchRatePercent: 50,
      employerMatchCapPercent: 6,
      employerMatchStartDate: '2026-01-01',
    });

    const repository = createMockAccountRepository({
      initialAccounts: [payroll401k],
    });
    const incomeRepository = createMockIncomeSourceRepository({
      initialSources: [incomeSource()],
    });

    render(
      <FundingSchedulePage
        accountRepository={repository}
        incomeRepository={incomeRepository}
      />,
    );

    await userEvent.click(await screen.findByRole('tab', { name: 'Before-Tax Accounts' }));

    expect(
      screen.getByRole('columnheader', { name: /company 401k employee/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: /company 401k employer match/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /remaining/i })).not.toBeInTheDocument();
    expect(screen.getAllByText('$1,000.00')[0]).toBeInTheDocument();
    expect(screen.getAllByText('$200.00')[0]).toBeInTheDocument();
  });
  it('presents yearly aggregate statistics and selects an allocation value for editing', async () => {
    const checking = account({
      id: 'checking-one',
      name: 'Primary Checking',
      type: 'Checking',
    });
    checking.monthlyRecords[0].invest = 1000;
    const taxable = account({
      id: 'taxable',
      name: 'Brokerage',
      type: 'Investment',
      investmentAccountType: 'Taxable',
    });
    taxable.monthlyRecords[0].invest = 500;

    const repository = createMockAccountRepository({
      initialAccounts: [checking, taxable],
    });
    const incomeRepository = createMockIncomeSourceRepository({
      initialSources: [incomeSource()],
    });

    render(
      <FundingSchedulePage
        accountRepository={repository}
        incomeRepository={incomeRepository}
      />,
    );

    expect(await screen.findByRole('heading', { name: 'Yearly Aggregate Statistics' })).toBeInTheDocument();
    const summary = screen.getByLabelText('Funding schedule summary');
    expect(summary).toHaveTextContent('All Accounts');
    expect(summary.querySelector('.funding-schedule-summary-card-all')).toBeInTheDocument();
    expect(summary.querySelector('.funding-schedule-summary-card-tax-advantaged')).toBeInTheDocument();
    expect(screen.queryByText('All Accounts / Year')).not.toBeInTheDocument();

    const allocation = screen.getByLabelText('Brokerage Jan-26 allocation');
    await userEvent.click(allocation);

    expect(allocation).toHaveValue('500');
    expect(allocation).toHaveProperty('selectionStart', 0);
    expect(allocation).toHaveProperty('selectionEnd', 3);
  });
  it('creates a fixed income pension and compounds growth monthly with saved special contributions', async () => {
    const repository = createMockAccountRepository({ initialAccounts: [] });
    const incomeRepository = createMockIncomeSourceRepository({ initialSources: [] });

    render(
      <FundingSchedulePage
        accountRepository={repository}
        incomeRepository={incomeRepository}
      />,
    );

    await userEvent.click(await screen.findByRole('tab', { name: 'Pension' }));
    await userEvent.click(screen.getByRole('button', { name: /add account/i }));

    expect(screen.queryByRole('combobox', { name: /investment account type/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/brokerage/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/manage holdings/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/start month/i)).toHaveValue('2026-01');

    await userEvent.click(screen.getByRole('button', { name: /create account/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('starting balance');
    expect(screen.getByLabelText(/starting balance/i)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/annual growth/i)).toHaveAttribute('aria-invalid', 'true');

    await userEvent.type(screen.getByLabelText(/account name/i), 'City Pension');
    await userEvent.type(screen.getByLabelText(/starting balance/i), '10000');
    await userEvent.type(screen.getByLabelText(/annual growth/i), '4');
    await userEvent.type(screen.getByLabelText(/^employer$/i), 'City of Chicago');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('heading', { name: 'City Pension Projection' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'City Pension pension projection' })).toBeInTheDocument();
    expect(screen.getAllByText('$33.33')[0]).toBeInTheDocument();
    expect(screen.getAllByText('$10,033.33')[0]).toBeInTheDocument();

    const januaryContribution = screen.getByLabelText('City Pension Jan-26 contribution');
    await userEvent.type(januaryContribution, '100');
    expect(screen.getAllByText('$10,133.33')[0]).toBeInTheDocument();
    expect(screen.getAllByText('$10,167.11')[0]).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    const saved = (await repository.listAccounts())[0];
    expect(saved.investmentAccountType).toBe('Pension');
    expect(saved.employerName).toBe('City of Chicago');
    expect(saved.manageHoldings).toBe(false);
    expect(saved.investmentBrokerage).toBeUndefined();
    expect(saved.monthlyRecords[0].invest).toBe(100);
  });

  it('fills through the rolling window with each month’s funding budget and keeps offscreen records', async () => {
    const previous = defaultMonthlyRecords()[0];
    const checking = account({
      id: 'checking',
      monthlyRecords: [
        { ...previous, invest: 999 },
        { ...previous, month: 'Dec-26', invest: 500 },
        { ...previous, month: 'Jan-27', invest: 200 },
        { ...previous, month: 'Feb-27', invest: 400 },
      ],
    });
    const brokerage = account({
      id: 'brokerage',
      name: 'Brokerage',
      type: 'Investment',
      investmentAccountType: 'Taxable',
      monthlyRecords: [
        { ...previous, invest: 77 },
        { ...previous, month: 'May-27', invest: 275 },
      ],
    });
    const repository = createMockAccountRepository({ initialAccounts: [checking, brokerage] });
    const incomeRepository = createMockIncomeSourceRepository({ initialSources: [] });
    const page = (year: number, mode: 'calendar' | 'rolling' = 'calendar') => (
      <FundingSchedulePage accountRepository={repository} incomeRepository={incomeRepository}
        period={createProjectionPeriod('2026-11', year, mode)} />
    );
    const { rerender } = render(page(2026));
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Brokerage Dec-26 allocation'), '350');

    rerender(page(2026, 'rolling'));
    const table = screen.getByRole('table', { name: 'After-Tax Accounts funding schedule' });
    expect(table).toHaveAccessibleDescription('Rolling year · May 2026–Apr 2027');
    expect(within(table).getAllByRole('rowheader').map((month) => month.textContent)).toEqual([
      'May-26', 'Jun-26', 'Jul-26', 'Aug-26', 'Sep-26', 'Oct-26',
      'Nov-26', 'Dec-26', 'Jan-27', 'Feb-27', 'Mar-27', 'Apr-27',
    ]);
    expect(table.querySelector('[aria-current="date"]')).toHaveTextContent('Nov-26');
    await user.click(screen.getByLabelText('Brokerage Dec-26 allocation'));
    await user.click(screen.getByRole('button', { name: /auto-populate brokerage from dec-26 down/i }));

    rerender(page(2027));
    expect(screen.getByRole('table')).toHaveAccessibleDescription('Calendar year 2027');
    expect(screen.queryByText(/Current Contributions:/)).not.toBeInTheDocument();
    expect(screen.getByText('Planned Contributions: $825.00')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /save changes/i })).toBeEnabled());

    await user.click(screen.getByRole('button', { name: 'Edit Brokerage' }));
    const accountName = screen.getByLabelText('Account Name');
    await user.clear(accountName);
    await user.type(accountName, 'Updated Brokerage');
    await user.click(screen.getByRole('button', { name: /save account/i }));
    await screen.findByRole('button', { name: 'Edit Updated Brokerage' });

    const saved = (await repository.listAccounts()).find(({ id }) => id === 'brokerage');
    const allocations = Object.fromEntries(saved?.monthlyRecords.map((record) => [record.month, record.invest]) ?? []);
    expect(allocations).toEqual({
      'Jan-26': 77, 'Dec-26': 350, 'Jan-27': 200, 'Feb-27': 350, 'Mar-27': 0, 'Apr-27': 0, 'May-27': 275,
    });
  });

  it('persists an HSA contribution change and applies it in calendar and rolling periods', async () => {
    const hsa = account({
      id: 'hsa',
      name: 'Health HSA',
      type: 'Investment',
      investmentAccountType: 'HSA',
      yearlyContribution: 4400,
    });
    const accountRepository = createMockAccountRepository({ initialAccounts: [hsa] });
    const incomeRepository = createMockIncomeSourceRepository({ initialSources: [] });
    const page = (year: number, mode: 'calendar' | 'rolling' = 'calendar') => (
      <FundingSchedulePage accountRepository={accountRepository} incomeRepository={incomeRepository}
        period={createProjectionPeriod('2026-11', year, mode)} />
    );
    const { rerender } = render(page(2026));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'HSA' }));
    await user.click(screen.getByRole('button', { name: 'Edit Health HSA' }));

    const dialog = within(screen.getByRole('dialog', { name: 'Edit Account' }));
    expect(dialog.getByLabelText('Default Yearly Contribution')).toHaveValue('4400');
    await user.click(dialog.getByRole('button', { name: 'Add Contribution Change' }));
    const change = within(dialog.getByRole('group', { name: 'Contribution change 1' }));
    const year = change.getByLabelText('Effective Year');
    expect(year).toHaveFocus();
    await user.type(year, '2027');
    await user.type(change.getByLabelText('Annual Amount'), '9,000');
    await user.click(dialog.getByRole('button', { name: 'Save Account' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect((await accountRepository.listAccounts())[0]).toMatchObject({
      yearlyContribution: 4400,
      yearlyContributionChanges: { 2027: 9000 },
    });

    expect(screen.getByText('Planned Contributions: $4,400.00')).toBeInTheDocument();
    rerender(page(2027));
    expect(screen.getByText('Planned Contributions: $9,000.00')).toBeInTheDocument();
    rerender(page(2028));
    expect(screen.getByText('Planned Contributions: $9,000.00')).toBeInTheDocument();
    rerender(page(2026, 'rolling'));
    expect(screen.getByText(/\$4,400\.00 for 2026, \$9,000\.00 for 2027/)).toBeInTheDocument();
    expect(screen.getByText('Planned Contributions: $5,933.33')).toBeInTheDocument();
    const employeeAmount = (month: string) => within(screen.getByRole('rowheader', { name: month }).closest('tr')!)
      .getAllByRole('cell')[0];
    expect(employeeAmount('Dec-26')).toHaveTextContent('$366.67');
    expect(employeeAmount('Jan-27')).toHaveTextContent('$750.00');
  });

  it('validates contribution changes and supports zero and removing saved years', async () => {
    const payroll = account({
      id: 'payroll',
      name: 'Company 401k',
      type: 'Investment',
      investmentAccountType: '401k',
      yearlyContribution: 2400,
      yearlyContributionChanges: { 2027: 12000 },
    });
    const accountRepository = createMockAccountRepository({ initialAccounts: [payroll] });
    const incomeRepository = createMockIncomeSourceRepository({ initialSources: [] });
    render(<FundingSchedulePage accountRepository={accountRepository} incomeRepository={incomeRepository}
      period={createProjectionPeriod('2026-11', 2028)} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Before-Tax Accounts' }));
    await user.click(screen.getByRole('button', { name: 'Edit Company 401k' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Account' }));
    const add = dialog.getByRole('button', { name: 'Add Contribution Change' });
    const save = dialog.getByRole('button', { name: 'Save Account' });
    await user.click(add);

    const change = within(dialog.getByRole('group', { name: 'Contribution change 2' }));
    const year = change.getByLabelText('Effective Year');
    const amount = change.getByLabelText('Annual Amount');
    await user.click(save);
    expect(year).toHaveFocus();
    expect(year).toHaveAccessibleDescription('Enter a four-digit effective year.');
    await user.type(year, '2027');
    await user.click(save);
    expect(year).toHaveAccessibleDescription('A contribution change already exists for 2027.');

    await user.clear(year);
    await user.type(year, '2028');
    await user.type(amount, '1.001');
    await user.click(save);
    expect(amount).toHaveFocus();
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    expect((await accountRepository.listAccounts())[0].yearlyContributionChanges).toEqual({ 2027: 12000 });

    await user.clear(amount);
    await user.type(amount, '0');
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect((await accountRepository.listAccounts())[0].yearlyContributionChanges).toEqual({ 2027: 12000, 2028: 0 });
    expect(screen.getByText(/\$0\.00 yearly/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit Company 401k' }));
    const reopened = within(screen.getByRole('dialog', { name: 'Edit Account' }));
    await user.click(reopened.getByRole('button', { name: 'Remove contribution change 2' }));
    expect(reopened.getByRole('button', { name: 'Add Contribution Change' })).toHaveFocus();
    await user.click(reopened.getByRole('button', { name: 'Remove contribution change 1' }));
    await user.click(reopened.getByRole('button', { name: 'Save Account' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect((await accountRepository.listAccounts())[0].yearlyContributionChanges).toEqual({});
    expect(screen.getByText('Planned Contributions: $2,400.00')).toBeInTheDocument();
  });

  it('uses the opening month, dated employer pay, and changing yearly contributions for match and percentages', async () => {
    const payroll = account({
      id: 'payroll',
      name: 'Company 401k',
      type: 'Investment',
      investmentAccountType: '401k',
      startDate: '2026-06-01',
      yearlyContribution: 12000,
      yearlyContributionChanges: { 2027: 3600 },
      employerIncomeSourceId: 'income-source-primary',
      employerMatchRatePercent: 50,
      employerMatchCapPercent: 6,
      employerMatchStartDate: '2026-12-01',
    });
    const accountRepository = createMockAccountRepository({ initialAccounts: [payroll] });
    const incomeRepository = createMockIncomeSourceRepository({
      initialSources: [incomeSource({
        periods: [
          { id: 'prior', startDate: '2025-01-01', endDate: '2026-12-31', yearlyGrossAmount: 80000, netPercentage: 75 },
          { id: 'next', startDate: '2027-01-01', yearlyGrossAmount: 120000, netPercentage: 75 },
        ],
      })],
    });
    render(<FundingSchedulePage accountRepository={accountRepository} incomeRepository={incomeRepository}
      period={createProjectionPeriod('2026-11', 2026, 'rolling')} />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Before-Tax Accounts' }));

    const monthCells = (month: string) => within(screen.getByRole('rowheader', { name: month }).closest('tr')!)
      .getAllByRole('cell').map((cell) => cell.textContent?.trim());
    expect(monthCells('May-26')[0]).toMatch(/\$\s+-/);
    expect(monthCells('Nov-26').slice(0, 2)).toEqual(['$1,000.00', '$   -']);
    expect(monthCells('Dec-26').slice(0, 2)).toEqual(['$1,000.00', '$200.00']);
    expect(monthCells('Jan-27').slice(0, 2)).toEqual(['$300.00', '$150.00']);
    expect(screen.getByText('Current Contributions: $6,000.00')).toBeInTheDocument();
    expect(screen.getByText('Planned Contributions: $9,000.00')).toBeInTheDocument();
    expect(screen.getByLabelText('Funding schedule summary')).toHaveTextContent('9.6% gross');
  });

  it('carries pension growth and dated special contributions into the selected year', async () => {
    const previous = defaultMonthlyRecords()[0];
    const accountRepository = createMockAccountRepository({
      initialAccounts: [account({
        id: 'pension',
        name: 'City Pension',
        type: 'Investment',
        investmentAccountType: 'Pension',
        startDate: '2026-12-01',
        startingBalance: 10000,
        yieldRate: 12,
        monthlyRecords: [
          { ...previous, month: 'Dec-26', invest: 100 },
          { ...previous, month: 'Jan-27', invest: 300 },
        ],
      })],
    });
    const incomeRepository = createMockIncomeSourceRepository({ initialSources: [] });
    const page = (year: number, mode: 'calendar' | 'rolling') => (
      <FundingSchedulePage accountRepository={accountRepository} incomeRepository={incomeRepository}
        period={createProjectionPeriod('2026-11', year, mode)} />
    );
    const { rerender } = render(page(2026, 'rolling'));
    await userEvent.click(await screen.findByRole('tab', { name: 'Pension' }));
    expect(screen.getByLabelText('City Pension Nov-26 contribution')).toBeDisabled();

    rerender(page(2027, 'calendar'));
    const january = screen.getByRole('rowheader', { name: 'Jan-27' }).closest('tr')!;
    const cells = within(january).getAllByRole('cell');
    expect(cells[0]).toHaveTextContent('$10,200.00');
    expect(cells[1]).toHaveTextContent('$102.00');
    expect(cells[3]).toHaveTextContent('$10,602.00');
  });
});
