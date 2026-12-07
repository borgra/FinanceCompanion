import { describe, expect, it, vi } from 'vitest';
import type { IncomeSource } from '../domain/incomeSource';
import type { Holding } from '../domain/holding';
import type { Workspace } from '../domain/workspace';
import type { HttpClient } from './httpClient';
import { createWorkspaceSession } from './workspaceSession';

const source: IncomeSource = {
  id: 'income-1',
  name: 'Salary',
  type: 'Salary',
  cadence: 'Bi-weekly',
  periods: [],
  status: 'Active',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const workspace = (): Workspace => ({
  schemaVersion: 1,
  incomeSources: [source],
  budgetCategories: [],
  accounts: [],
  holdings: [],
  netWorth: null,
  retirementPlan: null,
});

describe('workspace session', () => {
  it('imports for one account and reconciles updated and newly created holdings in the workspace', async () => {
    const existing: Holding = {
      id: 'existing',
      security: { symbol: 'VTI', name: 'VTI', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', price: 100 },
      accountPositions: [{ accountId: 'account', quantity: 1 }], createdAt: '', updatedAt: '',
    };
    const updated = { ...existing, accountPositions: [{ accountId: 'account', quantity: 8 }] };
    const added = { ...updated, id: 'new', security: { ...existing.security, symbol: 'NEW', name: 'New fund' } };
    const request = {
      accountId: 'account', accountName: 'Brokerage', rows: [
        { symbol: 'VTI', name: 'VTI', price: 100, quantity: 8 },
        { symbol: 'NEW', name: 'New fund', price: 100, quantity: 8 },
      ],
    };
    const client = { put: vi.fn().mockResolvedValue([updated, added]) } as unknown as HttpClient;
    const { holdingRepository } = createWorkspaceSession({ ...workspace(), holdings: [existing] }, client);

    expect(await holdingRepository.importHoldingDetails!(request)).toEqual([updated, added]);
    expect(client.put).toHaveBeenCalledExactlyOnceWith('/holdings/import', request);
    expect(await holdingRepository.listHoldings()).toEqual([updated, added]);
  });

  it('reconciles payment removal for one holding without changing siblings', async () => {
    const first: Holding = {
      id: 'first', manageDividends: false,
      security: { symbol: 'VTI', name: 'VTI', exchange: 'NYSE', assetType: 'ETF', currency: 'USD', payoutDetails: [{ exDividendDate: '2026-01-01', amount: 1 }] },
      accountPositions: [{ accountId: 'account', quantity: 10 }], createdAt: '', updatedAt: '',
    };
    const sibling = { ...first, id: 'sibling' };
    const cleared = { ...first, security: { ...first.security, payoutDetails: [], sourcePayoutDetails: [], manualPayoutDetails: [] } };
    const client = { delete: vi.fn().mockResolvedValue(cleared) } as unknown as HttpClient;
    const { holdingRepository } = createWorkspaceSession({ ...workspace(), holdings: [first, sibling] }, client);
    await holdingRepository.removeHoldingPayments!(first.id);
    expect(client.delete).toHaveBeenCalledExactlyOnceWith('/holdings/first/payouts');
    expect(await holdingRepository.listHoldings()).toEqual([cleared, sibling]);
  });

  it('reloads all holding research after a security-wide mutation without copying manual overrides', async () => {
    const first: Holding = {
      id: 'first', security: { symbol: 'TEST', name: 'Test', exchange: 'NYSE', assetType: 'Equity', currency: 'USD', manualPayoutDetails: [{ exDividendDate: '2026-01-01', amount: 1, mode: 'manual' }] },
      accountPositions: [{ accountId: 'account', quantity: 10 }], createdAt: '', updatedAt: '',
    };
    const second: Holding = { ...first, id: 'second', security: { ...first.security, manualPayoutDetails: [{ exDividendDate: '2026-01-01', amount: 2, mode: 'manual' }] } };
    const refreshed = [first, second].map((holding) => ({ ...holding, security: { ...holding.security, dividendResearchStatus: 'fresh' as const } }));
    const client = { get: vi.fn().mockResolvedValue(refreshed), post: vi.fn().mockResolvedValue(refreshed[0]) } as unknown as HttpClient;
    const repositories = createWorkspaceSession({ ...workspace(), holdings: [first, second] }, client);
    await repositories.holdingRepository.refreshHoldingDividends(first.id);
    await repositories.holdingRepository.reloadHoldings!();
    const holdings = await repositories.holdingRepository.listHoldings();
    expect(client.get).toHaveBeenCalledWith('/holdings');
    expect(holdings.map((holding) => holding.security.dividendResearchStatus)).toEqual(['fresh', 'fresh']);
    expect(holdings.map((holding) => holding.security.manualPayoutDetails?.[0].amount)).toEqual([1, 2]);
  });

  it('serves reads from memory and reconciles successful writes', async () => {
    const saved = { ...source, id: 'income-2', name: 'Consulting' };
    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValue(saved),
    } as unknown as HttpClient;
    const repositories = createWorkspaceSession(workspace(), client);

    const initial = await repositories.incomeSourceRepository.listIncomeSources();
    initial[0].name = 'locally mutated';
    await repositories.incomeSourceRepository.createIncomeSource({
      name: 'Consulting',
      periods: [],
      status: 'Active',
    });
    const current = await repositories.incomeSourceRepository.listIncomeSources();

    expect(client.get).not.toHaveBeenCalled();
    expect(client.post).toHaveBeenCalledOnce();
    expect(current.map((item) => item.name)).toEqual(['Salary', 'Consulting']);
  });

  it('does not change session data when a delegated write fails', async () => {
    const client = {
      post: vi.fn().mockRejectedValue(new Error('save failed')),
    } as unknown as HttpClient;
    const repositories = createWorkspaceSession(workspace(), client);

    await expect(repositories.incomeSourceRepository.createIncomeSource({
      name: 'Consulting',
      periods: [],
      status: 'Active',
    })).rejects.toThrow('save failed');

    expect(await repositories.incomeSourceRepository.listIncomeSources()).toEqual([source]);
  });
});
