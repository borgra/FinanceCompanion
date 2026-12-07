import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Account } from '../domain/account';
import { createMockAccountRepository } from '../domain/accountRepository';
import type { Holding, SecurityPayoutDetails } from '../domain/holding';
import { createMockHoldingRepository } from '../domain/holdingRepository';
import { createProjectionPeriod } from '../domain/projectionPeriod';
import { HoldingsPage } from './HoldingsPage';
import { ApiError } from '../api/httpClient';

const account: Account = {
  id: 'account', name: 'Brokerage', type: 'Investment', startingBalance: 0,
  startDate: '2026-01-01', yieldRate: 0, assignedIncomeSourceIds: [],
  investmentAccountType: 'Taxable', manageHoldings: true, yearlyContribution: 0,
  columns: [], monthlyRecords: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

describe('HoldingsPage securities CSV', () => {
  it('limits CSV actions to a single account and shows imported positions and new securities', async () => {
    const user = userEvent.setup();
    const otherAccount = { ...account, id: 'other', name: 'Other brokerage' };
    const accountRepository = createMockAccountRepository({ initialAccounts: [account, otherAccount] });
    const holdingRepository = createMockHoldingRepository();
    const existing = await holdingRepository.createHolding({
      security: { symbol: 'VTI', name: 'Saved fund name', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', price: 100 },
      accountPositions: [{ accountId: otherAccount.id, quantity: 10, costBasis: 90 }],
    });
    const { container } = render(<HoldingsPage accountRepository={accountRepository} holdingRepository={holdingRepository} />);
    const filter = await screen.findByRole('combobox', { name: 'Filter holdings by account' });
    expect(screen.queryByRole('button', { name: /csv/i })).not.toBeInTheDocument();
    await user.selectOptions(filter, account.id);
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Import CSV' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Payments' })).not.toBeInTheDocument();

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const header = 'Account Name,Ticker,Name,Price,Quantity';
    await user.upload(fileInput, new File([`${header}\nOther brokerage,VTI,CSV name,120,2.5`], 'wrong.csv', { type: 'text/csv' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('selected account name');
    expect(await holdingRepository.listHoldings()).toEqual([existing]);

    await user.upload(fileInput, new File([
      `${header}\nBrokerage,vti,CSV name,120,2.5\nBrokerage,NEW,New fund,20,3`,
    ], 'holdings.csv', { type: 'text/csv' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Imported 2 holdings for Brokerage.');
    expect(screen.getByRole('button', { name: 'View VTI security details' })).toHaveTextContent('Saved fund name');
    expect(screen.getByLabelText('VTI price')).toHaveValue('$120.00');
    expect(screen.getByLabelText('VTI quantity for Brokerage')).toHaveValue('2.5');
    expect(screen.getByLabelText('NEW quantity for Brokerage')).toHaveValue('3');
    expect(await holdingRepository.listHoldings()).toMatchObject([
      { id: existing.id, accountPositions: [{ accountId: otherAccount.id, quantity: 10, costBasis: 90 }, { accountId: account.id, quantity: 2.5 }] },
      { security: { symbol: 'NEW', name: 'New fund' }, accountPositions: [{ accountId: account.id, quantity: 3 }] },
    ]);
    await user.selectOptions(filter, '');
    expect(screen.queryByRole('button', { name: /csv/i })).not.toBeInTheDocument();
  });
});

describe('HoldingsPage dividend management', () => {
  it('filters security distributions across years by ex-date while keeping the current holdings snapshot', async () => {
    const user = userEvent.setup();
    const holdingRepository = createMockHoldingRepository();
    const accountRepository = createMockAccountRepository({ initialAccounts: [account] });
    const holding = await holdingRepository.createHolding({
      security: {
        symbol: 'VTI', name: 'VTI Fund', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', price: 100,
        payoutDetails: [
          { exDividendDate: '2026-04-30', paymentDate: '2026-05-05', amount: 1 },
          { exDividendDate: '2026-05-01', amount: 2, mode: 'manual' },
          { exDividendDate: '2027-04-30', paymentDate: '2027-05-05', amount: 3, status: 'projected' },
          { exDividendDate: '2027-05-01', amount: 4, status: 'projected' },
        ],
      },
      accountPositions: [{ accountId: account.id, quantity: 10 }],
    });
    const rollingPeriod = createProjectionPeriod('2026-11', 2026, 'rolling');
    const { rerender } = render(
      <HoldingsPage accountRepository={accountRepository} holdingRepository={holdingRepository} period={rollingPeriod} />,
    );
    expect(await screen.findByRole('region', { name: 'Investment value summary' })).toHaveAccessibleDescription(/current holdings snapshot/i);
    const price = screen.getByLabelText('VTI price');
    await user.clear(price);
    await user.type(price, '222');
    await user.click(screen.getByRole('button', { name: 'View VTI security details' }));
    const distributions = screen.getByRole('region', { name: 'Distributions' });
    expect(distributions).toHaveAccessibleDescription('Rolling year · May 2026–Apr 2027');
    expect(within(distributions).getByText(/2026-05-01 · Actual/)).toBeInTheDocument();
    expect(within(distributions).getByText(/2027-04-30 · Projected/)).toBeInTheDocument();
    expect(within(distributions).queryByText(/2026-04-30 · Actual/)).not.toBeInTheDocument();
    expect(within(distributions).queryByText(/2027-05-01 · Projected/)).not.toBeInTheDocument();

    const calendarPeriod = createProjectionPeriod('2026-11', 2025);
    rerender(<HoldingsPage accountRepository={accountRepository} holdingRepository={holdingRepository} period={calendarPeriod} />);
    expect(distributions).toHaveAccessibleDescription('Calendar year 2025');
    expect(within(distributions).getByText('No distribution events are available for this timeframe.')).toBeInTheDocument();
    const remove = vi.spyOn(holdingRepository, 'removeHoldingPayments');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      await user.click(within(distributions).getByRole('button', { name: 'Remove all payments' }));
      await screen.findByText(/payments removed\. Refresh distributions/i);
      expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/remove all source, manual, and projected payments/i));
      expect(remove).toHaveBeenCalledExactlyOnceWith(holding.id);
      expect((await holdingRepository.listHoldings())[0].security.payoutDetails).toEqual([]);
    } finally { confirm.mockRestore(); }
    await user.click(screen.getByRole('button', { name: 'Close security details' }));
    expect(screen.getByLabelText('VTI price')).toHaveValue('$222.00');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it('shows a server research cooldown while keeping the saved price', async () => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    await repository.createHolding({
      security: { symbol: 'VTI', name: 'VTI', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', price: 100 },
      accountPositions: [{ accountId: account.id, quantity: 10 }],
    });
    vi.spyOn(repository, 'refreshHoldingSecurityDetails').mockRejectedValue(new ApiError('Price research is temporarily limited. Retry in 60 seconds; saved data was preserved.', 429));
    render(<HoldingsPage accountRepository={createMockAccountRepository({ initialAccounts: [account] })} holdingRepository={repository} />);
    await user.click(await screen.findByRole('button', { name: 'Update VTI holding' }));
    expect(await screen.findByText(/Retry in 60 seconds/)).toBeInTheDocument();
    expect(screen.getByLabelText('VTI price')).toHaveValue('$100.00');
    expect(screen.getByRole('button', { name: 'Update VTI holding' })).toBeEnabled();
  });
  it('serializes settings and table saves across modal close without losing drafts or opt-outs', async () => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    await repository.createHolding({
      security: { symbol: 'VTI', name: 'VTI', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', price: 100 },
      accountPositions: [{ accountId: account.id, quantity: 10 }],
    });
    let finishSettings!: () => void;
    let finishTable!: () => void;
    const settingsPending = new Promise<void>((resolve) => { finishSettings = resolve; });
    const tablePending = new Promise<void>((resolve) => { finishTable = resolve; });
    const saveSettings = repository.updateHolding;
    const saveTable = repository.updateHoldingsBatch;
    vi.spyOn(repository, 'updateHolding').mockImplementation(async (id, draft) => { await settingsPending; return saveSettings(id, draft); });
    const batch = vi.spyOn(repository, 'updateHoldingsBatch').mockImplementation(async (changes) => { await tablePending; return saveTable(changes); });
    render(<HoldingsPage accountRepository={createMockAccountRepository({ initialAccounts: [account] })} holdingRepository={repository} />);
    const price = await screen.findByLabelText('VTI price');
    await user.clear(price);
    await user.type(price, '222');
    await user.click(screen.getByRole('button', { name: 'View VTI security details' }));
    await user.click(screen.getByRole('checkbox', { name: 'Manage Dividends' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await user.click(screen.getByRole('button', { name: 'Close security details' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'View VTI security details' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Saving...' }));
    expect(batch).not.toHaveBeenCalled();
    await act(async () => finishSettings());
    await screen.findByText('VTI dividend settings were saved.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('VTI price')).toHaveValue('$222.00');
    expect((await repository.listHoldings())[0]).toMatchObject({ manageDividends: false, security: { price: 100 } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByRole('button', { name: 'View VTI security details' })).toBeDisabled();
    await act(async () => finishTable());
    await screen.findByText('Holdings saved.');
    expect((await repository.listHoldings())[0]).toMatchObject({ manageDividends: false, security: { price: 222 } });
  });

  it('waits for the holding refresh to finish before allowing payment removal in details', async () => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    const holding = await repository.createHolding({
      security: { symbol: 'VTI', name: 'VTI', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', payoutDetails: [{ exDividendDate: '2026-01-01', amount: 1 }] },
      accountPositions: [{ accountId: account.id, quantity: 10 }],
    });
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => { complete = resolve; });
    vi.spyOn(repository, 'refreshHoldingDividends').mockImplementation(async () => { await pending; return holding; });
    const remove = vi.spyOn(repository, 'removeHoldingPayments');
    render(<HoldingsPage accountRepository={createMockAccountRepository({ initialAccounts: [account] })} holdingRepository={repository} />);
    await user.click(await screen.findByRole('button', { name: 'Update VTI dividends' }));
    const details = screen.getByRole('button', { name: 'View VTI security details' });
    expect(details).toBeDisabled();
    await user.click(details);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    await act(async () => complete());
    expect(details).toBeEnabled();
    await user.click(details);
    expect(screen.getByRole('button', { name: 'Remove payments' })).toBeEnabled();
  });

  it.each([false, true])('keeps the current dialog selection after a pending removal (open another: %s)', async (openAnother) => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    const security = {
      symbol: 'VTI', name: 'VTI Fund', exchange: 'NYSE', assetType: 'ETF', currency: 'USD',
      payoutDetails: [{ exDividendDate: '2026-01-01', amount: 1 }],
    };
    await repository.createHolding({ security, accountPositions: [{ accountId: account.id, quantity: 10 }] });
    await repository.createHolding({ security: { ...security, symbol: 'OTHER' }, accountPositions: [{ accountId: account.id, quantity: 3 }] });
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => { complete = resolve; });
    const remove = repository.removeHoldingPayments!;
    vi.spyOn(repository, 'removeHoldingPayments').mockImplementation(async (id) => { await pending; return remove(id); });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      render(<HoldingsPage accountRepository={createMockAccountRepository({ initialAccounts: [account] })} holdingRepository={repository} />);
      await user.click(await screen.findByRole('button', { name: 'View VTI security details' }));
      await user.click(screen.getByRole('button', { name: 'Remove payments' }));
      expect(screen.getByRole('button', { name: 'Removing payments…' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Close security details' }));
      if (openAnother) await user.click(screen.getByRole('button', { name: 'View OTHER security details' }));
      await act(async () => complete());
      await screen.findByText('VTI payments were removed.');
      expect(screen.queryByRole('dialog', { name: 'VTI security details' })).not.toBeInTheDocument();
      if (openAnother) expect(screen.getByRole('dialog', { name: 'OTHER security details' })).toBeInTheDocument();
      else expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally { confirm.mockRestore(); }
  });

  it('removes payments from the selected security modal and keeps unsaved holding changes', async () => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    const payout: SecurityPayoutDetails = { exDividendDate: '2026-01-01', amount: 1, mode: 'manual' };
    const holding = await repository.createHolding({
      security: {
        symbol: 'VTI', name: 'VTI Fund', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', price: 100,
        dividendGrowthRate: 0.05, payoutDetails: [payout], manualPayoutDetails: [payout],
      },
      accountPositions: [{ accountId: account.id, quantity: 10 }],
      manageDividends: false,
    });
    const remove = vi.spyOn(repository, 'removeHoldingPayments');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      render(<HoldingsPage accountRepository={createMockAccountRepository({ initialAccounts: [account] })} holdingRepository={repository} />);
      const price = await screen.findByLabelText('VTI price');
      await user.clear(price);
      await user.type(price, '222');
      await user.click(screen.getByRole('button', { name: 'View VTI security details' }));
      expect(screen.getByText('2026-01-01 · Actual · $1.00 USD per share')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Remove payments' }));
      await screen.findByText('No distribution events are available.');
      expect(remove).toHaveBeenCalledExactlyOnceWith(holding.id);
      expect(screen.getByLabelText('Dividend growth rate (%)')).toHaveValue(5);
      expect((await repository.listHoldings())[0].security.price).toBe(100);
      await user.clear(screen.getByLabelText('Dividend growth rate (%)'));
      await user.type(screen.getByLabelText('Dividend growth rate (%)'), '7');
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
      await screen.findByText('VTI dividend settings were saved.');
      await user.click(screen.getByRole('button', { name: 'Close security details' }));
      expect(screen.getByLabelText('VTI price')).toHaveValue('$222.00');
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
      const persisted = (await repository.listHoldings())[0];
      expect(persisted.manageDividends).toBe(false);
      expect(persisted.security.payoutDetails).toEqual([]);
      expect(persisted.security.price).toBe(100);
      expect(persisted.security.dividendGrowthRate).toBe(0.07);
    } finally { confirm.mockRestore(); }
  });

  it('saves Manage Dividends in security details and skips research until re-enabled', async () => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    const holding = await repository.createHolding({
      security: {
        symbol: 'VTI', name: 'VTI Fund', exchange: 'NYSE', assetType: 'ETF', currency: 'USD',
        payoutDetails: [{ exDividendDate: '2026-01-01', amount: 1, mode: 'manual' }],
      },
      accountPositions: [{ accountId: account.id, quantity: 10 }],
    });
    const refresh = vi.spyOn(repository, 'refreshHoldingDividends');
    const accountRepository = createMockAccountRepository({ initialAccounts: [account] });
    const view = render(<HoldingsPage accountRepository={accountRepository} holdingRepository={repository} />);
    await screen.findByRole('button', { name: 'View VTI security details' });
    expect(screen.queryByRole('columnheader', { name: 'Manage Dividends' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View VTI security details' }));
    const checkbox = screen.getByRole('checkbox', { name: 'Manage Dividends' });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await screen.findByText('VTI dividend settings were saved.');
    expect((await repository.listHoldings())[0]).toMatchObject({
      manageDividends: false,
      security: { payoutDetails: holding.security.payoutDetails },
    });
    await user.click(screen.getByRole('button', { name: 'Close security details' }));
    expect(screen.getByRole('button', { name: 'Update VTI dividends' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    view.unmount();
    render(<HoldingsPage accountRepository={accountRepository} holdingRepository={repository} />);
    await user.click(await screen.findByRole('button', { name: 'View VTI security details' }));
    expect(screen.getByRole('checkbox', { name: 'Manage Dividends' })).not.toBeChecked();
    expect(refresh).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox', { name: 'Manage Dividends' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await screen.findByText('VTI dividend settings were saved.');
    await user.click(screen.getByRole('button', { name: 'Close security details' }));
    expect(screen.getByRole('button', { name: 'Update VTI dividends' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Update VTI dividends' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledWith(holding.id));
  });

  it('defaults legacy holdings to enabled and retains the modal draft after save failure', async () => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    const legacy: Holding = {
      id: 'legacy', security: { symbol: 'VTI', name: 'VTI Fund', exchange: 'NYSE', assetType: 'ETF', currency: 'USD' },
      accountPositions: [{ accountId: account.id, quantity: 10 }], createdAt: '', updatedAt: '',
    };
    vi.spyOn(repository, 'listHoldings').mockResolvedValue([legacy]);
    const save = vi.spyOn(repository, 'updateHolding').mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce({ ...legacy, manageDividends: false });
    render(<HoldingsPage accountRepository={createMockAccountRepository({ initialAccounts: [account] })} holdingRepository={repository} />);
    await user.click(await screen.findByRole('button', { name: 'View VTI security details' }));
    const checkbox = screen.getByRole('checkbox', { name: 'Manage Dividends' });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to save dividend settings.');
    expect(checkbox).not.toBeChecked();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await screen.findByText('VTI dividend settings were saved.');
    expect(save).toHaveBeenLastCalledWith('legacy', expect.objectContaining({ manageDividends: false }));
  });
});

describe('HoldingsPage distribution inspection', () => {
  it('has no payment editor in the table and keeps saved payments visible in security details', async () => {
    const user = userEvent.setup();
    const repository = createMockHoldingRepository();
    const manual: SecurityPayoutDetails = { exDividendDate: '2026-01-01', amount: 1, mode: 'manual', status: 'completed' };
    await repository.createHolding({
      security: {
        symbol: 'VTI', name: 'VTI Fund', exchange: 'NYSE', assetType: 'ETF', currency: 'USD',
        manualPayoutDetails: [manual], payoutDetails: [manual],
      },
      accountPositions: [{ accountId: account.id, quantity: 10 }],
    });
    const savePayments = vi.spyOn(repository, 'updateManualPayoutDetails');
    render(<HoldingsPage accountRepository={createMockAccountRepository({ initialAccounts: [account] })} holdingRepository={repository} />);
    await screen.findByRole('button', { name: 'View VTI security details' });
    expect(screen.queryByRole('button', { name: 'Edit VTI payments' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add payment' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View VTI security details' }));
    expect(screen.getByText('2026-01-01 · Actual · $1.00 USD per share')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove payments' })).toBeEnabled();
    expect(savePayments).not.toHaveBeenCalled();
    expect((await repository.listHoldings())[0].security.manualPayoutDetails).toEqual([manual]);
  });
});
