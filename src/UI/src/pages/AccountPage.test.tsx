import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '../styles.css';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BudgetRepository } from '../domain/budgetRepository';
import { createMockAccountRepository } from '../domain/accountRepository';
import { type Account, defaultMonthlyRecords } from '../domain/account';
import type { PaySchedule } from '../domain/incomeSource';
import type { IncomeSourceRepository } from '../domain/incomeSourceRepository';
import { AccountPage } from './AccountPage';

const renderPage = (
  initialAccounts?: Account[],
  defaultViewMode: 'aggregate' | 'account' = 'account',
  incomeEndDate?: string,
  paySchedule?: PaySchedule,
) => {
  const repository = createMockAccountRepository({ initialAccounts });
  const mockIncomeRepository: IncomeSourceRepository = {
    listIncomeSources: () => Promise.resolve([
      {
        id: 'income-source-primary',
        name: 'Primary job',
        type: 'Salary',
        cadence: 'Bi-weekly',
        paySchedule,
        periods: [
          {
            id: 'primary-period',
            startDate: '2026-01-01',
            endDate: incomeEndDate,
            yearlyGrossAmount: 120000,
            netPercentage: 75,
          }
        ],
        status: 'Active',
        createdAt: '2026-06-30T00:00:00.000Z',
        updatedAt: '2026-06-30T00:00:00.000Z',
      }
    ]),
    createIncomeSource: () => Promise.reject(),
    updateIncomeSource: () => Promise.reject(),
    setIncomeSourceStatus: () => Promise.reject(),
  };

  const mockBudgetRepository: BudgetRepository = {
    listCategoriesWithSubCategories: () => Promise.resolve([
      {
        id: 'cat-housing',
        name: 'Housing',
        colorHex: '#4de3ff',
        icon: 'home',
        isEssential: true,
        createdAt: '2026-06-30T00:00:00.000Z',
        updatedAt: '2026-06-30T00:00:00.000Z',
        subCategories: [
          {
            id: 'sub-house',
            categoryId: 'cat-housing',
            name: 'Rent',
            monthlyAmountUsd: 1350,
            createdAt: '2026-06-30T00:00:00.000Z',
            updatedAt: '2026-06-30T00:00:00.000Z',
          },
          {
            id: 'sub-hoa',
            categoryId: 'cat-housing',
            name: 'HOA',
            monthlyAmountUsd: 100,
            createdAt: '2026-06-30T00:00:00.000Z',
            updatedAt: '2026-06-30T00:00:00.000Z',
          }
        ]
      }
    ]),
    createCategory: () => Promise.reject(),
    updateCategory: () => Promise.reject(),
    saveCategoryDraft: () => Promise.reject(),
    deleteCategory: () => Promise.reject(),
    createSubCategory: () => Promise.reject(),
    updateSubCategory: () => Promise.reject(),
    deleteSubCategory: () => Promise.reject(),
  };

  render(
    <AccountPage
      accountRepository={repository}
      budgetRepository={mockBudgetRepository}
      incomeRepository={mockIncomeRepository}
      defaultViewMode={defaultViewMode}
    />,
  );

  return repository;
};

const bankAccount = (overrides: Partial<Account> = {}): Account => ({
  id: 'checking',
  name: 'Checking',
  type: 'Checking',
  startingBalance: 1000,
  startDate: '2026-01-01',
  yieldRate: 0,
  assignedIncomeSourceIds: [],
  columns: [],
  monthlyRecords: defaultMonthlyRecords(),
  createdAt: '',
  updatedAt: '',
  ...overrides,
});

describe('AccountPage', () => {
  beforeEach(() => vi.setSystemTime(new Date(2026, 10, 29, 12)));
  afterEach(() => vi.useRealTimers());

  const movedPaycheck: PaySchedule = {
    startDate: '2026-01-02',
    overrides: [{ scheduledDate: '2026-01-30', date: '2026-02-02', amount: 1234.56 }],
  };

  it('posts edited paychecks to their effective months in the assigned checking account', async () => {
    const user = userEvent.setup();
    const repository = renderPage([
      bankAccount({ assignedIncomeSourceIds: ['income-source-primary'], startDate: '2026-01-07' }),
    ], 'account', undefined, movedPaycheck);

    const january = await screen.findByRole('row', { name: /^Jan-26\b/ });
    const february = screen.getByRole('row', { name: /^Feb-26\b/ });
    expect(within(january).getAllByRole('cell')[2]).toHaveTextContent('$3,461.54');
    expect(within(february).getAllByRole('cell')[2]).toHaveTextContent('$8,157.64');

    await user.click(screen.getByText('Scheduled income transactions'));
    const transactions = screen.getByRole('table', { name: 'Scheduled income transactions' });
    expect(within(transactions).getByRole('row', { name: /2026-02-02 Primary job \$1,234\.56/ })).toBeInTheDocument();
    expect(within(transactions).queryByText('2026-01-30')).not.toBeInTheDocument();
    expect(within(transactions).queryByText('2026-01-02')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Additional Income Jan-26'), '10');
    const save = screen.getByRole('button', { name: /save changes/i });
    await user.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    const [saved] = await repository.listAccounts();
    expect(saved.monthlyRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ month: 'Jan-26', credit: 3461.54, additionalIncome: 10 }),
      expect.objectContaining({ month: 'Feb-26', credit: 8157.64 }),
    ]));
  });

  it('adds assigned scheduled deposits to savings alongside manual interest', async () => {
    const savings = bankAccount({
      type: 'Savings',
      name: 'Savings',
      assignedIncomeSourceIds: ['income-source-primary'],
      startDate: '2026-01-07',
    });
    savings.monthlyRecords[0].credit = 25;
    const repository = renderPage([savings], 'account', undefined, movedPaycheck);
    const january = await screen.findByRole('row', { name: /^Jan-26\b/ });
    expect(screen.getByRole('columnheader', { name: 'Scheduled Income' })).toBeInTheDocument();
    expect(screen.getByText('Total Interest').nextElementSibling).toHaveTextContent('$25.00');
    expect(screen.getByText('Total Scheduled Income')).toBeInTheDocument();
    expect(within(january).getByDisplayValue('$25.00')).toBeInTheDocument();
    expect(within(january).getByText('$3,461.54')).toBeInTheDocument();
    expect(within(january).getAllByRole('cell').slice(-1)[0]).toHaveTextContent('$4,486.54');
    expect((await repository.listAccounts())[0].monthlyRecords[0].credit).toBe(25);
  });

  it('does not carry derived checking credits into savings as manual interest', async () => {
    const user = userEvent.setup();
    const checking = bankAccount({
      assignedIncomeSourceIds: ['income-source-primary'],
      startDate: '2026-01-07',
    });
    checking.monthlyRecords[0].credit = 3461.54;
    const repository = renderPage([checking], 'account', undefined, movedPaycheck);
    await user.click(await screen.findByRole('button', { name: 'Edit account' }));
    await user.selectOptions(screen.getByLabelText('Account Type'), 'Savings');
    await user.click(screen.getByRole('button', { name: 'Save Account' }));
    await screen.findByRole('columnheader', { name: 'Interest' });

    const [saved] = await repository.listAccounts();
    expect(saved.monthlyRecords[0].credit).toBe(0);
    expect(within(screen.getByRole('row', { name: /^Jan-26\b/ })).getAllByRole('cell').slice(-1)[0])
      .toHaveTextContent('$4,461.54');
  });

  it('updates an account from the edit modal', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: /edit liberty federal credit union/i }),
    );

    const nameInput = screen.getByLabelText(/account name/i);
    const balanceInput = screen.getByLabelText(/starting balance/i);

    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Updated Checking');
    await userEvent.clear(balanceInput);
    await userEvent.type(balanceInput, '45000');
    await userEvent.click(screen.getByRole('button', { name: /save account/i }));

    expect(
      await screen.findByRole('button', { name: /edit updated checking/i }),
    ).toBeInTheDocument();

    const accounts = await repository.listAccounts();
    const updatedAccount = accounts.find((account) => account.id === 'acc-lfcu');

    expect(updatedAccount?.name).toBe('Updated Checking');
    expect(updatedAccount?.startingBalance).toBe(45000);
  });

  it('opens add account with a fresh draft instead of editing an existing account', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: /edit liberty federal credit union/i }),
    );
    await userEvent.click(screen.getByRole('button', { name: /cancel/i }));

    await userEvent.click(screen.getByRole('button', { name: /^add account$/i }));

    expect(screen.getByRole('heading', { name: /add new account/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/account name/i)).toHaveValue('');

    await userEvent.type(screen.getByLabelText(/account name/i), 'Travel Savings');
    await userEvent.type(screen.getByLabelText(/starting balance/i), '1200');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(
      await screen.findByRole('button', { name: /edit travel savings/i }),
    ).toBeInTheDocument();

    const accounts = await repository.listAccounts();

    expect(accounts).toHaveLength(4);
    expect(accounts.some((account) => account.name === 'Liberty Federal Credit Union')).toBe(true);
    expect(accounts.some((account) => account.name === 'Travel Savings')).toBe(true);
    expect(accounts.find((account) => account.name === 'Travel Savings')?.columns).toEqual([]);
  });

  it('hides investment accounts from the bank account workspace', async () => {
    const accounts: Account[] = [
      {
        id: 'acc-checking',
        name: 'Primary Checking',
        type: 'Checking',
        startingBalance: 1000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '2026-06-30T00:00:00.000Z',
        updatedAt: '2026-06-30T00:00:00.000Z',
      },
      {
        id: 'acc-investment',
        name: 'Brokerage',
        type: 'Investment',
        investmentAccountType: 'Taxable',
        startingBalance: 10000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '2026-06-30T00:00:00.000Z',
        updatedAt: '2026-06-30T00:00:00.000Z',
      },
    ];

    renderPage(accounts);

    expect(await screen.findByText('Primary Checking')).toBeInTheDocument();
    expect(screen.queryByText('Brokerage')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^add account$/i }));

    expect(screen.getByRole('option', { name: 'Checking' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Savings' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Investment' })).not.toBeInTheDocument();
  });

  it('keeps checking account details out of the workspace and surfaces savings APY in totals', async () => {
    renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();
    expect(screen.queryByLabelText(/account details/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Start Month')).not.toBeInTheDocument();
    expect(screen.queryByText('Yield / APY')).not.toBeInTheDocument();

    await userEvent.click(screen.getByText('High-Yield Savings'));
    expect(screen.getByText('Yield / APY')).toBeInTheDocument();
    expect(screen.getByText(/^\d+(?:\.\d+)?%$/)).toBeInTheDocument();
  });

  it('keeps selector current balance tied to the account current-month net total', async () => {
    vi.setSystemTime(new Date(2026, 6, 1, 12));
    renderPage();

    const primaryName = await screen.findByText('Liberty Federal Credit Union');
    const primarySelector = primaryName.closest('.account-selector-item');

    expect(primarySelector).toHaveTextContent('Current Balance: ($6,985.00)');

    await userEvent.click(screen.getByText('High-Yield Savings'));

    expect(primarySelector).toHaveTextContent('Current Balance: ($6,985.00)');
  });

  it('does not credit income to accounts without an assigned income source', async () => {
    renderPage();

    await screen.findByText('Liberty Federal Credit Union');
    await userEvent.click(screen.getByText('Secondary Checking'));

    expect(screen.getByText('Total Credits').nextElementSibling).toHaveTextContent(/\$\s*-/);
  });

  it('enforces account name and starting balance limits in the modal', async () => {
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: /^add account$/i }));

    const nameInput = screen.getByLabelText(/account name/i) as HTMLInputElement;
    const balanceInput = screen.getByLabelText(/starting balance/i) as HTMLInputElement;
    const saveButton = screen.getByRole('button', { name: /create account/i });

    expect(nameInput.maxLength).toBe(100);
    expect(balanceInput.maxLength).toBe(14);

    await userEvent.type(nameInput, 'Bounded account');
    await userEvent.type(balanceInput, '1000000000');

    expect(saveButton).toBeDisabled();

    await userEvent.clear(balanceInput);
    await userEvent.type(balanceInput, '999999999.99');

    expect(saveButton).toBeEnabled();
  });

  it('only allows an income source to be credited to one account', async () => {
    renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /edit liberty federal credit union/i }));

    expect(screen.getByLabelText(/primary job/i)).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: /cancel/i }));

    await userEvent.click(screen.getByRole('button', { name: /^add account$/i }));

    expect(screen.getByLabelText(/primary job/i)).toBeDisabled();
    expect(screen.getByText(/assigned to liberty federal credit union/i)).toBeInTheDocument();
  });

  it('lets account columns be added and moved in the ledger table', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^add$/i }));
    await userEvent.type(screen.getByLabelText(/new account column name/i), 'Travel');
    await userEvent.click(screen.getByRole('button', { name: /add column/i }));

    const travelHeader = screen.getByRole('columnheader', { name: /travel/i });
    expect(travelHeader).toBeInTheDocument();

    await userEvent.hover(travelHeader);
    await userEvent.click(screen.getByRole('button', { name: /move travel left/i }));
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    const updatedAccount = accounts.find((account) => account.id === 'acc-lfcu');
    const columnNames = updatedAccount?.columns.map((column) => column.name);

    expect(columnNames?.slice(-2)).toEqual(['Travel', 'Misc']);
  });

  it('removes account columns from the ledger table', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /remove house/i }));
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    const updatedAccount = accounts.find((account) => account.id === 'acc-lfcu');

    expect(updatedAccount?.columns.some((column) => column.name === 'House')).toBe(false);
    expect(updatedAccount?.monthlyRecords.some((record) => 'house' in record.outflows)).toBe(false);
  });

  it('hides an expired expense at the selected month and keeps its values through save, rollover, and restoration', async () => {
    const record = defaultMonthlyRecords()[0];
    const repository = renderPage([bankAccount({
      columns: [{ id: 'loan', name: 'Student Loan' }],
      monthlyRecords: [
        { ...record, month: 'Dec-26', outflows: { loan: 300 } },
        { ...record, month: 'Jan-27', outflows: { loan: 900 } },
      ],
    })]);
    const user = userEvent.setup();
    const manage = await screen.findByRole('button', { name: 'Manage columns' });
    await user.click(manage);
    const dialog = screen.getByRole('dialog', { name: 'Manage ledger columns' });
    const hideMonth = within(dialog).getByLabelText(/Student Loan\s*Hide from month/i);
    expect(hideMonth).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toHaveFocus();
    await user.tab();
    expect(hideMonth).toHaveFocus();
    fireEvent.change(hideMonth, { target: { value: '2027-01' } });
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(manage).toHaveFocus();
    expect(screen.getByRole('columnheader', { name: /Student Loan/ })).toBeInTheDocument();
    expect((await repository.listAccounts())[0].columns[0].hiddenFromMonth).toBeUndefined();

    const periodSwitch = screen.getByRole('switch', { name: 'Rolling year' });
    await user.click(periodSwitch);
    expect(screen.getByRole('columnheader', { name: /Student Loan/ })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Student Loan Jan-27' })).not.toBeInTheDocument();
    expect(screen.getByText('Hidden for Jan-27')).toBeInTheDocument();
    const december = screen.getByRole('textbox', { name: 'Student Loan Dec-26' });
    await user.clear(december);
    await user.type(december, '325');
    await user.click(screen.getByRole('button', { name: 'Auto-populate Student Loan from Dec-26 down' }));
    expect(screen.getByText('Total Expenses').nextElementSibling).toHaveTextContent('-$325.00');

    await user.click(periodSwitch);
    await user.click(screen.getByRole('button', { name: 'Next year' }));
    expect(screen.queryByRole('columnheader', { name: /Student Loan/ })).not.toBeInTheDocument();
    const save = screen.getByRole('button', { name: /save changes/i });
    await user.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    let [saved] = await repository.listAccounts();
    expect(saved.columns).toEqual([expect.objectContaining({ id: 'loan', hiddenFromMonth: '2027-01' })]);
    expect(saved.monthlyRecords.map(({ month, outflows }) => [month, outflows.loan]))
      .toEqual([['Dec-26', 325], ['Jan-27', 900]]);

    await user.click(manage);
    const restoredDialog = screen.getByRole('dialog', { name: 'Manage ledger columns' });
    expect(within(restoredDialog).getByLabelText(/Student Loan\s*Hide from month/i)).toHaveValue('2027-01');
    await user.click(within(restoredDialog).getByRole('button', { name: 'Clear hide month for Student Loan' }));
    await user.click(within(restoredDialog).getByRole('button', { name: 'Apply' }));
    expect(screen.getByRole('textbox', { name: 'Student Loan Jan-27' })).toHaveValue('$900.00');
    await user.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    [saved] = await repository.listAccounts();
    expect(saved.columns[0].hiddenFromMonth).toBeNull();
    expect(saved.monthlyRecords[1].outflows.loan).toBe(900);
  });

  it('moves focus to the same ledger column in the next row when pressing Enter', async () => {
    renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    const firstInvestCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="invest-0"]');
    const secondInvestCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="invest-1"]');

    expect(firstInvestCell).not.toBeNull();
    expect(secondInvestCell).not.toBeNull();

    await userEvent.click(firstInvestCell!);
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(secondInvestCell).toHaveFocus());
  });

  it('shows the starting balance as current balance when an account has no monthly rows', async () => {
    renderPage([
      {
        id: 'acc-empty',
        name: 'Sparse Checking',
        type: 'Checking',
        startingBalance: 100,
        startDate: '2026-07-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        columns: [],
        monthlyRecords: [],
        createdAt: '2026-06-30T00:00:00.000Z',
        updatedAt: '2026-06-30T00:00:00.000Z',
      },
    ]);

    const accountName = await screen.findByText('Sparse Checking');
    const selector = accountName.closest('.account-selector-item');

    expect(selector).toHaveTextContent('Current Balance: $100.00');
  });

  it('auto-populates an editable ledger value down through future rows', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    const januaryInvestCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="invest-0"]');
    expect(januaryInvestCell).not.toBeNull();

    await userEvent.click(januaryInvestCell!);
    await userEvent.clear(januaryInvestCell!);
    await userEvent.type(januaryInvestCell!, '500');
    await userEvent.click(
      screen.getByRole('button', { name: /auto-populate invest from jan-26 down/i }),
    );
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    const updatedAccount = accounts.find((account) => account.id === 'acc-lfcu');

    expect(updatedAccount?.monthlyRecords.map((record) => record.invest)).toEqual(
      Array(12).fill(500),
    );
  });

  it('auto-populates an account column value down through future rows', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    const januaryHouseCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="outflow-house-0"]');
    expect(januaryHouseCell).not.toBeNull();

    await userEvent.click(januaryHouseCell!);
    await userEvent.clear(januaryHouseCell!);
    await userEvent.type(januaryHouseCell!, '500');
    await userEvent.click(
      screen.getByRole('button', { name: /auto-populate house from jan-26 down/i }),
    );
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    const updatedAccount = accounts.find((account) => account.id === 'acc-lfcu');

    expect(updatedAccount?.monthlyRecords.map((record) => record.outflows.house)).toEqual(
      Array(12).fill(500),
    );
  });

  it('associates a budget sub-category to the account as a populated ledger column', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^add$/i }));
    await userEvent.click(screen.getByLabelText(/add budget item/i));
    await userEvent.selectOptions(screen.getByLabelText(/budget category to associate/i), 'cat-housing');
    await userEvent.selectOptions(screen.getByLabelText(/budget sub-category to associate/i), 'sub-hoa');
    await userEvent.click(screen.getByRole('button', { name: /add column/i }));

    expect(screen.getByRole('columnheader', { name: /hoa/i })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    const updatedAccount = accounts.find((account) => account.id === 'acc-lfcu');

    expect(updatedAccount?.columns.some((column) => column.name === 'HOA')).toBe(true);
    expect(
      updatedAccount?.monthlyRecords.map(
        (record) => record.outflows['budget-sub-category-sub-hoa'],
      ),
    ).toEqual(Array(12).fill(100));
  });

  it('associates a whole budget category to the account as a populated ledger column', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^add$/i }));
    await userEvent.click(screen.getByLabelText(/add budget item/i));
    await userEvent.selectOptions(screen.getByLabelText(/budget category to associate/i), 'cat-housing');
    await userEvent.click(screen.getByRole('button', { name: /add column/i }));

    expect(screen.getByRole('columnheader', { name: /housing/i })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    const updatedAccount = accounts.find((account) => account.id === 'acc-lfcu');

    expect(updatedAccount?.columns.some((column) => column.name === 'Housing')).toBe(true);
    expect(
      updatedAccount?.monthlyRecords.map(
        (record) => record.outflows['budget-category-cat-housing'],
      ),
    ).toEqual(Array(12).fill(1450));
  });

  it('hides Savings column for Savings accounts and disables it for Checking without associated savings', async () => {
    const mockAccounts: Account[] = [
      {
        id: 'acc-checking-no-savings',
        name: 'Checking No Savings',
        type: 'Checking',
        startingBalance: 1000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        savingsAccountId: '',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'acc-savings',
        name: 'Morgan Stanley Premium Savings',
        type: 'Savings',
        startingBalance: 5000,
        startDate: '2026-01-01',
        yieldRate: 4.5,
        assignedIncomeSourceIds: [],
        savingsAccountId: '',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'acc-checking-with-savings',
        name: 'Checking With Savings',
        type: 'Checking',
        startingBalance: 2000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        savingsAccountId: 'acc-savings',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
    ];

    renderPage(mockAccounts);

    expect(await screen.findByText('Checking No Savings')).toBeInTheDocument();

    const firstSavingsCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]');
    expect(firstSavingsCell).toBeDisabled();

    await userEvent.click(screen.getByText('Morgan Stanley Premium Savings'));
    const secondSavingsCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]');
    expect(secondSavingsCell).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /^savings$/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByText('Checking With Savings'));
    const thirdSavingsCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]');
    expect(thirdSavingsCell).not.toBeDisabled();
  });

  it('credits the savings amount to the net balance when account type is Savings', async () => {
    const mockAccounts: Account[] = [
      {
        id: 'acc-savings-test',
        name: 'High Yield Savings',
        type: 'Savings',
        startingBalance: 10000,
        startDate: '2026-01-01',
        yieldRate: 4.5,
        assignedIncomeSourceIds: [],
        savingsAccountId: '',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
    ];

    mockAccounts[0].monthlyRecords[0].savings = 500;

    renderPage(mockAccounts);

    expect(await screen.findByText('High Yield Savings')).toBeInTheDocument();
    expect(screen.getAllByText('$10,500.00').length).toBeGreaterThan(0);
  });

  it('shows transferred savings as a read-only credit column before Interest for Savings accounts', async () => {
    const mockAccounts: Account[] = [
      {
        id: 'acc-savings-interest',
        name: 'Interest Savings',
        type: 'Savings',
        startingBalance: 10000,
        startDate: '2026-01-01',
        yieldRate: 4.5,
        assignedIncomeSourceIds: [],
        savingsAccountId: '',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
    ];

    mockAccounts[0].monthlyRecords[0].savings = 500;
    const repository = renderPage(mockAccounts);

    expect(await screen.findByText('Interest Savings')).toBeInTheDocument();

    expect(screen.getByRole('columnheader', { name: /interest/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /savings added/i })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /^credit$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /expenses/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /^savings$/i })).not.toBeInTheDocument();
    expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$10,500.00').length).toBeGreaterThan(0);
    expect(document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]')).toBeNull();

    const januaryInterestCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="interest-0"]');
    expect(januaryInterestCell).not.toBeNull();

    await userEvent.clear(januaryInterestCell!);
    await userEvent.type(januaryInterestCell!, '25');
    expect(screen.getAllByText('$10,525.00').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const accounts = await repository.listAccounts();
    expect(accounts.find((account) => account.id === 'acc-savings-interest')?.monthlyRecords[0].credit).toBe(25);
  });

  it('saves checking account savings amounts into the associated savings account savings column', async () => {
    const mockAccounts: Account[] = [
      {
        id: 'acc-checking-with-savings',
        name: 'Checking With Savings',
        type: 'Checking',
        startingBalance: 2000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        savingsAccountId: 'acc-savings-test',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'acc-savings-test',
        name: 'Morgan Stanley Premium Savings',
        type: 'Savings',
        startingBalance: 5000,
        startDate: '2026-01-01',
        yieldRate: 4.5,
        assignedIncomeSourceIds: [],
        savingsAccountId: '',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
    ];

    const repository = renderPage(mockAccounts);

    expect(await screen.findByText('Checking With Savings')).toBeInTheDocument();

    const januarySavingsCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]');
    expect(januarySavingsCell).not.toBeDisabled();
    
    await userEvent.clear(januarySavingsCell!);
    await userEvent.type(januarySavingsCell!, '400');
    
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await userEvent.click(screen.getByText('Morgan Stanley Premium Savings'));

    const savingsCellSavingsAcc = document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]');
    expect(savingsCellSavingsAcc).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /^savings$/i })).not.toBeInTheDocument();
    expect(screen.getAllByText('$5,400.00').length).toBeGreaterThan(0);

    const accounts = await repository.listAccounts();
    const updatedSavingsAcc = accounts.find((acc) => acc.id === 'acc-savings-test');
    expect(updatedSavingsAcc?.monthlyRecords[0].savings).toBe(400);
  });

  it('aggregates savings amounts across multiple checking accounts associated with the same savings account', async () => {
    const mockAccounts: Account[] = [
      {
        id: 'acc-checking-1',
        name: 'Checking 1',
        type: 'Checking',
        startingBalance: 2000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        savingsAccountId: 'acc-savings-test',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'acc-checking-2',
        name: 'Checking 2',
        type: 'Checking',
        startingBalance: 3000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: [],
        savingsAccountId: 'acc-savings-test',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'acc-savings-test',
        name: 'Morgan Stanley Premium Savings',
        type: 'Savings',
        startingBalance: 5000,
        startDate: '2026-01-01',
        yieldRate: 4.5,
        assignedIncomeSourceIds: [],
        savingsAccountId: '',
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
    ];

    mockAccounts[1].monthlyRecords[0].savings = 100;

    const repository = renderPage(mockAccounts);

    expect(await screen.findByText('Checking 1')).toBeInTheDocument();

    const januarySavingsCell = document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]');
    await userEvent.clear(januarySavingsCell!);
    await userEvent.type(januarySavingsCell!, '100');
    
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await userEvent.click(screen.getByText('Morgan Stanley Premium Savings'));

    const savingsCellSavingsAcc = document.querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]');
    expect(savingsCellSavingsAcc).toBeNull();
    expect(screen.getAllByText('$5,200.00').length).toBeGreaterThan(0);

    const accounts = await repository.listAccounts();
    const updatedSavingsAcc = accounts.find((acc) => acc.id === 'acc-savings-test');
    expect(updatedSavingsAcc?.monthlyRecords[0].savings).toBe(200);
  });

  it('renders Bank Dashboard with a derived account minimum and coverage chart', async () => {
    vi.setSystemTime(new Date(2026, 6, 1, 12));
    const mockAccounts: Account[] = [
      {
        id: 'acc-checking-1',
        name: 'Chase Checking',
        type: 'Checking',
        startingBalance: 10000,
        startDate: '2026-01-01',
        yieldRate: 0,
        assignedIncomeSourceIds: ['income-source-primary'],
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'acc-savings-1',
        name: 'Marcus HYS',
        type: 'Savings',
        startingBalance: 20000,
        startDate: '2026-01-01',
        yieldRate: 4.5,
        assignedIncomeSourceIds: [],
        columns: [],
        monthlyRecords: defaultMonthlyRecords(),
        createdAt: '',
        updatedAt: '',
      }
    ];

    renderPage(mockAccounts, 'aggregate');

    // 1. Verify Bank Dashboard header and details
    expect(await screen.findByText('Bank Dashboard', { selector: 'h2' })).toBeInTheDocument();
    expect(screen.getByText('Combined view of all checking and savings accounts.')).toBeInTheDocument();

    const projectionChart = screen.getByRole('img', { name: 'Aggregate bank balance projection by month. Current month: Jul-26' });
    expect(projectionChart).toHaveAccessibleName('Aggregate bank balance projection by month. Current month: Jul-26');
    const currentMonth = projectionChart.querySelector('[aria-current="date"]');
    expect(currentMonth).not.toBeNull();
    expect(projectionChart.querySelectorAll('[aria-current="date"]')).toHaveLength(1);
    const currentMonthLabel = within(currentMonth as HTMLElement).getByText('Jul-26');
    expect(currentMonthLabel).toHaveClass('bank-projection-current-label');
    expect(getComputedStyle(currentMonthLabel).color).toBe('rgb(56, 189, 248)');
    expect(within(projectionChart).getByText('Aug-26')).not.toHaveClass('bank-projection-current-label');
    expect(currentMonth).not.toHaveClass('bank-projection-current');

    // 2. Verify emergency fund coverage multiples:
    // Total aggregate balance is $82,500.00.
    // Monthly net income (from primary job active source) is $120,000 / 12 * 75% = $7,500.
    // Income Coverage: 82,500 / 7,500 = 11.0 months.
    // Monthly budget is $1,450.00 (Rent 1350 + HOA 100).
    // Essential and Total Budget Coverage: 82,500 / 1,450 = 56.9 months.
    expect(screen.getAllByText('$82,500.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$7,500.00').length).toBeGreaterThan(0);
    expect(screen.getByText('11.0 months')).toBeInTheDocument();
    expect(screen.getByText('Essential')).toBeInTheDocument();
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(screen.getAllByText('56.9 months')).toHaveLength(2);

    // Minimums are derived from saved accounts; legacy thresholds have no default.
    expect(screen.queryByLabelText('Minimum threshold')).not.toBeInTheDocument();
    const minimumTotal = screen.getByRole('region', { name: 'Total Account Minimum' });
    expect(minimumTotal).toHaveTextContent('$0.00');
    expect(minimumTotal).toHaveTextContent('No account minimums configured');

    // 4. Verify Account Breakdown table has the accounts
    expect(screen.getByText('Chase Checking')).toBeInTheDocument();
    expect(screen.getByText('Marcus HYS')).toBeInTheDocument();

    // 5. Verify clicking a row switches viewMode to 'account' and displays the account details
    await userEvent.click(screen.getByText('Chase Checking'));
    expect(screen.queryByText('Combined view of all checking and savings accounts.')).not.toBeInTheDocument();
    expect(screen.getByText('Select Account')).toBeInTheDocument();
    expect(screen.getAllByText('Chase Checking').length).toBeGreaterThan(0);
  });
  it('shares Rolling across both views and remembers the account year when returning to Calendar', async () => {
    renderPage([bankAccount({ minimumAmount: 500 })]);
    const user = userEvent.setup();
    const switchControl = screen.getByRole('switch', { name: 'Rolling year' });
    const ledgerMonths = () => within(screen.getByRole('table')).getAllByRole('row').slice(1)
      .map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(await screen.findByRole('region', { name: 'Calendar year 2026' })).toBeInTheDocument();
    expect(switchControl).not.toBeChecked();
    expect(ledgerMonths()).toHaveLength(12);
    expect(ledgerMonths()).toEqual(expect.arrayContaining(['Jan-26', 'Dec-26']));

    await user.click(screen.getByRole('button', { name: 'Previous year' }));
    expect(screen.getByRole('region', { name: 'Calendar year 2025' })).toBeInTheDocument();
    expect(screen.getByLabelText('Additional Income Jan-25')).toBeDisabled();
    await user.dblClick(screen.getByRole('button', { name: 'Next year' }));
    expect(screen.getByRole('region', { name: 'Calendar year 2027' })).toBeInTheDocument();
    expect(ledgerMonths()[0]).toBe('Jan-27');
    expect(ledgerMonths().slice(-1)[0]).toBe('Dec-27');
    expect(screen.getByRole('region', { name: 'Account Minimum' })).toHaveTextContent('November 2026');
    expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled();

    await user.tab();
    expect(switchControl).toHaveFocus();
    await user.keyboard(' ');
    expect(switchControl).toBeChecked();
    expect(switchControl).toHaveFocus();
    const rollingMonths = ['May-26', 'Jun-26', 'Jul-26', 'Aug-26', 'Sep-26', 'Oct-26',
      'Nov-26', 'Dec-26', 'Jan-27', 'Feb-27', 'Mar-27', 'Apr-27'];
    expect(ledgerMonths()).toEqual(rollingMonths);
    expect(screen.getByRole('region', { name: 'Rolling year · May 2026–Apr 2027' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next year' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Bank Dashboard' }));
    const chart = screen.getByRole('img', { name: /aggregate bank balance projection/i });
    expect(chart).toHaveAccessibleDescription(/Rolling year · May 2026–Apr 2027/);
    expect(Array.from(chart.querySelectorAll('.passive-income-bar-item > span:nth-last-child(2)'), (label) => label.textContent))
      .toEqual(rollingMonths);
    expect(chart.querySelector('[aria-current="date"]')).toHaveTextContent('Nov-26');
    await user.click(switchControl);
    expect(chart).toHaveAccessibleDescription(/Calendar year 2026/);
    expect(within(chart).getByText('Jan-26')).toBeInTheDocument();
    expect(within(chart).queryByText('Jan-27')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Single Account View' }));
    expect(screen.getByRole('region', { name: 'Calendar year 2027' })).toBeInTheDocument();
  });

  it('moves the rolling window across a year boundary when the current month changes', async () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59));
    renderPage([bankAccount()], 'aggregate');
    const chart = await screen.findByRole('img', { name: /aggregate bank balance projection/i });
    await userEvent.click(screen.getByRole('switch', { name: 'Rolling year' }));
    expect(chart).toHaveAccessibleDescription(/Rolling year · Jun 2026–May 2027/);
    vi.setSystemTime(new Date(2027, 0, 1, 0, 1));
    fireEvent.focus(window);
    expect(chart).toHaveAccessibleDescription(/Rolling year · Jul 2026–Jun 2027/);
    expect(chart.querySelector('[aria-current="date"]')).toHaveTextContent('Jan-27');
    await userEvent.click(screen.getByRole('switch', { name: 'Rolling year' }));
    expect(chart).toHaveAccessibleDescription(/Calendar year 2027/);
  });

  it('carries balances across years and saves cross-year drafts and linked transfers by month', async () => {
    const checking = bankAccount({
      assignedIncomeSourceIds: ['income-source-primary'],
      savingsAccountId: 'savings',
      monthlyRecords: defaultMonthlyRecords().map((record) => ({
        ...record,
        additionalIncome: record.month === 'Dec-26' ? 200 : 0,
      })),
    });
    const savings = bankAccount({ id: 'savings', name: 'Travel Savings', type: 'Savings', startingBalance: 500 });
    const repository = renderPage([checking, savings], 'account', '2026-12-31');
    const user = userEvent.setup();
    const row = (month: string) => screen.getByRole('row', { name: new RegExp(`^${month}\\b`) });
    await screen.findByText('Dec-26');
    await user.type(screen.getByLabelText('Additional Income Nov-26'), '50');
    await user.click(screen.getByRole('button', { name: 'Next year' }));
    expect(within(row('Jan-27')).getAllByRole('cell')[1]).toHaveTextContent('$91,250.00');
    expect(within(row('Jan-27')).getAllByRole('cell').slice(-1)[0]).toHaveTextContent('$91,250.00');
    await user.type(screen.getByLabelText('Additional Income Jan-27'), '300');
    await user.type(row('Jan-27').querySelector<HTMLInputElement>('[data-ledger-cell="savings-0"]')!, '100');

    await user.click(screen.getByRole('switch', { name: 'Rolling year' }));
    const summary = screen.getByRole('region', { name: 'Rolling year · May 2026–Apr 2027' });
    expect(within(summary).getByText('Total Credits').nextElementSibling).toHaveTextContent('$60,550.00');
    expect(within(row('Jan-27')).getAllByRole('cell').slice(-1)[0]).toHaveTextContent('$91,450.00');
    const save = screen.getByRole('button', { name: /save changes/i });
    await user.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    const saved = await repository.listAccounts();
    expect(saved.find(({ id }) => id === checking.id)?.monthlyRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ month: 'Nov-26', additionalIncome: 50 }),
      expect.objectContaining({ month: 'Dec-26', additionalIncome: 200 }),
      expect.objectContaining({ month: 'Jan-27', additionalIncome: 300, credit: 0, savings: 100 }),
    ]));
    expect(saved.find(({ id }) => id === savings.id)?.monthlyRecords).toContainEqual(
      expect.objectContaining({ month: 'Jan-27', savings: 100 }),
    );
    await user.click(screen.getByRole('tab', { name: 'Bank Dashboard' }));
    const chart = screen.getByRole('img', { name: /aggregate bank balance projection/i });
    expect(chart).toHaveAccessibleDescription(/Jan 2027 \$92,050.00/);
  });

  it('adds, persists, and includes monthly Additional Income in checking totals', async () => {
    const repository = renderPage();

    expect(await screen.findByText('Liberty Federal Credit Union')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /additional income/i })).toBeInTheDocument();

    const januaryAdditionalIncome = document.querySelector<HTMLInputElement>(
      '[data-ledger-cell="additional-income-0"]',
    );
    expect(januaryAdditionalIncome).not.toBeNull();

    await userEvent.clear(januaryAdditionalIncome!);
    await userEvent.type(januaryAdditionalIncome!, '250');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const updated = (await repository.listAccounts()).find((account) => account.id === 'acc-lfcu');
    expect(updated?.monthlyRecords[0].additionalIncome).toBe(250);
    expect(screen.getAllByText('$26,877.00').length).toBeGreaterThan(0);
  });
});
