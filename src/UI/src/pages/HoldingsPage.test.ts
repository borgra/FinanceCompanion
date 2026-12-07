import { describe, expect, it } from 'vitest';
import type { Account } from '../domain/account';
import { createMockHoldingRepository } from '../domain/holdingRepository';
import { createHoldingImportTemplate, parseHoldingImport } from '../domain/holdingCsv';
import { isHoldingsEligibleAccount } from './HoldingsPage';
import { normalizePayoutAmount } from './PassiveIncomePage';

const investmentAccounts: Account[] = [
  {
    id: 'acc-etrade', name: 'Etrade', type: 'Investment', startingBalance: 0,
    startDate: '2026-01-01', yieldRate: 0, assignedIncomeSourceIds: [],
    investmentAccountType: 'Taxable', manageHoldings: true, yearlyContribution: 0,
    columns: [], monthlyRecords: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'acc-401k', name: 'Audrey 401k', type: 'Investment', startingBalance: 0,
    startDate: '2026-01-01', yieldRate: 0, assignedIncomeSourceIds: [],
    investmentAccountType: '401k', manageHoldings: true, yearlyContribution: 0,
    columns: [], monthlyRecords: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

const pensionAccount: Account = { ...investmentAccounts[0], id: 'acc-pension', name: 'City Pension', investmentAccountType: 'Pension', manageHoldings: true };

const holdings = [
  {
    id: 'holding-msft',
    security: {
      symbol: 'MSFT', name: 'Microsoft Corporation', price: 510.25, dividendGrowthRate: 0.0479,
      exchange: 'NASDAQ', assetType: 'Stock', currency: 'USD',
    },
    accountPositions: [
      { accountId: 'acc-etrade', quantity: 50, costBasis: null },
      { accountId: 'acc-401k', quantity: 75, costBasis: null },
    ],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'holding-vti',
    security: {
      symbol: 'VTI', name: 'Vanguard Total Market', price: 325.25,
      exchange: 'NYSE Arca', assetType: 'ETF', currency: 'USD',
    },
    accountPositions: [{ accountId: 'acc-401k', quantity: 2.5, costBasis: null }],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

describe('securities CSV', () => {
  const header = 'Account Name,Ticker,Name,Price,Quantity';

  it('exports only securities held in the selected account', () => {
    const csv = createHoldingImportTemplate(investmentAccounts[0], holdings);
    expect(csv).toBe(`${header}\r\nEtrade,MSFT,Microsoft Corporation,510.25,50\r\n`);
    expect(parseHoldingImport(csv, investmentAccounts[0])).toEqual([
      { symbol: 'MSFT', name: 'Microsoft Corporation', price: 510.25, quantity: 50 },
    ]);
  });

  it('creates a header-only template when the selected account has no positions', () => {
    expect(createHoldingImportTemplate(investmentAccounts[0], [holdings[1]])).toBe(`${header}\r\n`);
  });

  it('round-trips commas, quotes, line breaks, and an unknown price', () => {
    const account = { ...investmentAccounts[0], name: 'Brokerage, "joint"' };
    const holding = { ...holdings[0], security: { ...holdings[0].security, name: 'A "quoted",\nfund', price: undefined } };
    const csv = createHoldingImportTemplate(account, [holding]);
    expect(csv).toContain('"Brokerage, ""joint""",MSFT,"A ""quoted"",\nfund",,50');
    expect(parseHoldingImport(`\uFEFF${csv}`, account)).toEqual([
      { symbol: 'MSFT', name: holding.security.name, price: null, quantity: 50 },
    ]);
  });

  it('normalizes ticker case and accepts a zero quantity', () => {
    expect(parseHoldingImport(`${header}\nEtrade,msft,Microsoft,510.25,0`, investmentAccounts[0])).toEqual([
      { symbol: 'MSFT', name: 'Microsoft', price: 510.25, quantity: 0 },
    ]);
  });

  it.each([
    [`${header}\nAudrey 401k,VTI,Vanguard,325.25,43`, 'selected account name'],
    [`${header},Dividend Growth Rate (%)\nEtrade,VTI,Vanguard,325.25,43,1`, 'CSV columns'],
    [`${header}\nEtrade,VTI,Vanguard,325.25,-1`, 'invalid quantity'],
    [`${header}\nEtrade,VTI,Vanguard,325.25,`, 'invalid quantity'],
    [`${header}\nEtrade,VTI,Vanguard,0,43`, 'invalid price'],
    [`${header}\nEtrade,VTI,Vanguard,325.25,43\nEtrade,vti,Vanguard,325.25,4`, 'appears more than once'],
    [`${header}\nEtrade,VTI,"Unclosed,325.25,43`, 'invalid quoting'],
    [header, '1 to 500 data rows'],
  ])('rejects malformed or mismatched input with %s', (csv, error) => {
    expect(() => parseHoldingImport(csv, investmentAccounts[0])).toThrow(error);
  });
});

describe('holdings account eligibility', () => {
  it('excludes pensions even when legacy data says holdings are manageable', () => {
    expect(isHoldingsEligibleAccount(pensionAccount)).toBe(false);
  });
});

describe('corporate action normalization', () => {
  it('normalizes a payout before a forward split to the current share basis', () => {
    expect(normalizePayoutAmount(
      { exDividendDate: '2024-02-15', amount: 0.80 },
      [{ id: 'split-msft', effectiveDate: '2024-06-15', type: 'stock_split', oldShares: 1, newShares: 4 }],
    )).toBe(0.2);
  });

  it('normalizes a payout before a reverse split and excludes same-day actions', () => {
    const action = { id: 'reverse-abc', effectiveDate: '2024-09-30', type: 'reverse_stock_split' as const, oldShares: 10, newShares: 1 };
    expect(normalizePayoutAmount({ exDividendDate: '2024-02-15', amount: 0.80 }, [action])).toBe(8);
    expect(normalizePayoutAmount({ exDividendDate: '2024-09-30', amount: 0.80 }, [action])).toBe(0.80);
  });

});

describe('holding security refresh', () => {
  it('preserves manually owned dividend data for individual and bulk refreshes', async () => {
    const repository = createMockHoldingRepository();
    const payout = { exDividendDate: '2026-07-01', paymentDate: '2026-07-05', amount: 0.31, source: 'user', mode: 'manual' as const };
    const sourcePayout = { exDividendDate: '2025-07-01', paymentDate: '2025-07-05', amount: 0.21, source: 'saved-source', mode: 'source' as const };
    const security = {
      symbol: 'VTI', name: 'Saved VTI', exchange: 'NYSE Arca', assetType: 'ETF', currency: 'USD', price: 300,
      dividendPreviousYear: 1.1, dividendCurrentYear: 1.2, dividendGrowthRate: 0.09,
      estimatedFuturePayout: 1.3, dividendStatus: 'manual', payoutDetails: [payout],
      sourcePayoutDetails: [sourcePayout], manualPayoutDetails: [payout], detailsUpdatedAt: '2026-01-01T00:00:00Z',
    };
    const created = await repository.createHolding({ security, accountPositions: [] });

    const refreshed = await repository.refreshHoldingSecurityDetails(created.id);

    expect(refreshed.security.price).toBe(315);
    expect(refreshed.security).toMatchObject({
      dividendPreviousYear: 1.1,
      dividendCurrentYear: 1.2,
      dividendGrowthRate: 0.09,
      estimatedFuturePayout: 1.3,
      dividendStatus: 'manual',
      payoutDetails: [payout],
      sourcePayoutDetails: [sourcePayout],
      manualPayoutDetails: [payout],
    });

    const bulkSecurity = { ...security, symbol: 'SCHD', name: 'Saved SCHD', price: 28 };
    const bulkHolding = await repository.createHolding({ security: bulkSecurity, accountPositions: [] });
    const bulkResult = await repository.refreshHeldSecurityDetails();
    const bulkRefreshed = bulkResult.holdings.find((holding) => holding.id === bulkHolding.id);

    expect(bulkRefreshed?.security.price).toBe(29);
    expect(bulkRefreshed?.security).toMatchObject({
      dividendPreviousYear: 1.1,
      dividendCurrentYear: 1.2,
      dividendGrowthRate: 0.09,
      estimatedFuturePayout: 1.3,
      dividendStatus: 'manual',
      payoutDetails: [payout],
      sourcePayoutDetails: [sourcePayout],
      manualPayoutDetails: [payout],
    });
  });
});
