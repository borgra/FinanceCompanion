import type { Account, AccountDraft } from '../domain/account';
import type { AccountRepository } from '../domain/accountRepository';
import { validateAnnualContributionChanges } from '../domain/accountContribution';
import { parseMinimumAmount } from '../domain/accountMinimum';
import { HttpClient } from './httpClient';

const draftToPayload = (draft: AccountDraft) => ({
  name: draft.name.trim(),
  type: draft.type,
  startingBalance: Number(draft.startingBalance) || 0,
  ...(draft.minimumAmount !== undefined ? { minimumAmount: parseMinimumAmount(draft.minimumAmount) } : {}),
  startDate: draft.startDate,
  yieldRate: Number(draft.yieldRate) || 0,
  assignedIncomeSourceIds: draft.assignedIncomeSourceIds,
  savingsAccountId: draft.savingsAccountId ? draft.savingsAccountId : null,
  investmentAccountType:
    draft.type === 'Investment' ? draft.investmentAccountType : null,
  investmentBrokerage:
    draft.type === 'Investment' && draft.investmentAccountType !== 'Pension'
      ? draft.investmentBrokerage
      : null,
  manageHoldings:
    draft.type === 'Investment' && draft.investmentAccountType !== 'Pension'
      ? draft.manageHoldings
      : false,
  yearlyContribution:
    draft.type === 'Investment' ? Number(draft.yearlyContribution) || 0 : null,
  ...(draft.yearlyContributionChanges !== undefined
    ? { yearlyContributionChanges: validateAnnualContributionChanges(draft) }
    : {}),
  employerIncomeSourceId:
    draft.type === 'Investment' && draft.employerIncomeSourceId
      ? draft.employerIncomeSourceId
      : null,
  employerMatchRatePercent:
    draft.type === 'Investment' ? Number(draft.employerMatchRatePercent) || 0 : null,
  employerMatchCapPercent:
    draft.type === 'Investment' ? Number(draft.employerMatchCapPercent) || 0 : null,
  employerMatchStartDate:
    draft.type === 'Investment' && draft.employerMatchStartDate
      ? draft.employerMatchStartDate
      : null,
  employerMatchAmount:
    draft.type === 'Investment' ? Number(draft.employerMatchAmount) || 0 : null,
  employerMatchPercent:
    draft.type === 'Investment' ? Number(draft.employerMatchPercent) || 0 : null,
  employerName:
    draft.type === 'Investment' && draft.investmentAccountType === 'Pension'
      ? (draft.employerName || '').trim()
      : null,
  columns: draft.columns,
  monthlyRecords: draft.monthlyRecords,
});

export const createAccountApiRepository = (client: HttpClient): AccountRepository => ({
  listAccounts: () => client.get<Account[]>('/accounts'),
  createAccount: (draft) => client.post<Account>('/accounts', draftToPayload(draft)),
  updateAccount: (id, draft) => client.put<Account>(`/accounts/${id}`, draftToPayload(draft)),
  updateAccountsBatch: (changes) => client.put<Account[]>('/accounts/batch', {
    accounts: changes.map(({ id, draft }) => ({ id, ...draftToPayload(draft) })),
  }),  deleteAccount: (id) => client.delete(`/accounts/${id}`),
});

