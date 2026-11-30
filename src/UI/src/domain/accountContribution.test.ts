import { describe, expect, it, vi } from 'vitest';
import { createAccountApiRepository } from '../api/accountApiRepository';
import { HttpClient } from '../api/httpClient';
import { emptyAccountDraft, type AccountDraft } from './account';
import { getAnnualEmployeeContribution, parseAnnualContributionAmount, validateAnnualContributionChanges } from './accountContribution';
import { createMockAccountRepository } from './accountRepository';

const hsaDraft = (): AccountDraft => ({
  ...emptyAccountDraft(),
  type: 'Investment',
  investmentAccountType: 'HSA',
  name: 'HSA',
  yearlyContribution: '4400',
  yearlyContributionChanges: { 2027: 9000, 2029: 0 },
});

describe('effective-year contributions', () => {
  it('keeps the default before the first change and carries each dated amount forward, including zero', () => {
    const account = { yearlyContribution: 4400, yearlyContributionChanges: { 2029: 0, 2027: 9000 } };
    expect([2026, 2027, 2028, 2029, 2030].map((year) => getAnnualEmployeeContribution(account, year)))
      .toEqual([4400, 9000, 9000, 0, 0]);
    expect(getAnnualEmployeeContribution({ yearlyContribution: 4400 }, 2027)).toBe(4400);
  });

  it('accepts dollar amounts with cents and rejects invalid years or amounts', () => {
    expect(parseAnnualContributionAmount('9,000.25')).toBe(9000.25);
    expect(parseAnnualContributionAmount('0')).toBe(0);
    expect(parseAnnualContributionAmount('9000.001')).toBeUndefined();
    expect(parseAnnualContributionAmount('9,00')).toBeUndefined();
    expect(() => validateAnnualContributionChanges({ ...hsaDraft(), yearlyContributionChanges: { '27': 9000 } })).toThrow();
    expect(() => validateAnnualContributionChanges({ ...hsaDraft(), yearlyContributionChanges: { 2027: 9000.001 } })).toThrow();
    expect(() => validateAnnualContributionChanges({ ...hsaDraft(), investmentAccountType: 'IRA' })).toThrow();
  });

  it('preserves omitted changes in both mock update paths, but allows clearing and changing account type', async () => {
    const repository = createMockAccountRepository({ initialAccounts: [] });
    const draft = hsaDraft();
    const created = await repository.createAccount(draft);
    expect(created.yearlyContributionChanges).toEqual({ 2027: 9000, 2029: 0 });
    delete draft.yearlyContributionChanges;

    const renamed = await repository.updateAccount(created.id, { ...draft, name: 'My HSA' });
    expect(renamed.yearlyContributionChanges).toEqual({ 2027: 9000, 2029: 0 });
    const [batchUpdated] = await repository.updateAccountsBatch([{ id: created.id, draft }]);
    expect(batchUpdated.yearlyContributionChanges).toEqual({ 2027: 9000, 2029: 0 });

    const cleared = await repository.updateAccount(created.id, { ...draft, yearlyContributionChanges: {} });
    expect(cleared.yearlyContributionChanges).toEqual({});
    await repository.updateAccount(created.id, hsaDraft());
    const converted = await repository.updateAccount(created.id, { ...draft, investmentAccountType: 'IRA' });
    expect(converted.yearlyContributionChanges).toEqual({});
  });

  it('sends changes on create and batch updates, and preserves the difference between omission and clearing', async () => {
    const client = new HttpClient();
    const post = vi.spyOn(client, 'post').mockResolvedValue({});
    const put = vi.spyOn(client, 'put').mockResolvedValue({});
    const repository = createAccountApiRepository(client);
    const draft = hsaDraft();

    await repository.createAccount(draft);
    expect(post).toHaveBeenLastCalledWith('/accounts', expect.objectContaining({ yearlyContributionChanges: { 2027: 9000, 2029: 0 } }));
    await repository.updateAccountsBatch([{ id: 'hsa', draft }]);
    expect(put).toHaveBeenLastCalledWith('/accounts/batch', { accounts: [expect.objectContaining({ id: 'hsa', yearlyContributionChanges: { 2027: 9000, 2029: 0 } })] });

    delete draft.yearlyContributionChanges;
    await repository.updateAccount('hsa', draft);
    expect(put.mock.lastCall?.[1]).not.toHaveProperty('yearlyContributionChanges');
    await repository.updateAccount('hsa', { ...draft, yearlyContributionChanges: {} });
    expect(put).toHaveBeenLastCalledWith('/accounts/hsa', expect.objectContaining({ yearlyContributionChanges: {} }));
  });
});
