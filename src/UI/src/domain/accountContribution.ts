import type { Account, AccountDraft } from './account';

const maxAnnualContribution = 999_999_999.99;

export function parseAnnualContributionAmount(value: string): number | undefined {
  const text = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) return undefined;
  const amount = Number(text.replace(/,/g, ''));
  return amount <= maxAnnualContribution ? amount : undefined;
}

export function getAnnualEmployeeContribution(
  account: Pick<Account, 'yearlyContribution' | 'yearlyContributionChanges'>,
  year: number,
): number {
  let amount = account.yearlyContribution ?? 0;
  let latestYear = 0;
  for (const [key, contribution] of Object.entries(account.yearlyContributionChanges ?? {})) {
    const effectiveYear = Number(key);
    if (effectiveYear <= year && effectiveYear > latestYear) {
      latestYear = effectiveYear;
      amount = contribution;
    }
  }
  return amount;
}

export const supportsAnnualContributionChanges = (account: Pick<AccountDraft, 'type' | 'investmentAccountType'>): boolean =>
  account.type === 'Investment' && (account.investmentAccountType === 'HSA' || account.investmentAccountType === '401k');

export function validateAnnualContributionChanges(
  draft: Pick<AccountDraft, 'type' | 'investmentAccountType' | 'yearlyContributionChanges'>,
): Record<string, number> | undefined {
  const changes = draft.yearlyContributionChanges;
  if (changes === undefined) return undefined;

  const entries = Object.entries(changes);
  if (entries.length && !supportsAnnualContributionChanges(draft)) {
    throw new Error('Contribution changes are available for HSA and 401(k) accounts.');
  }

  for (const [year, amount] of entries) {
    if (!/^[1-9]\d{3}$/.test(year) || !Number.isFinite(amount) || amount < 0 ||
        amount > maxAnnualContribution || Math.round(amount * 100) / 100 !== amount) {
      throw new Error('Use a four-digit year and a nonnegative contribution amount with up to two decimal places.');
    }
  }
  return { ...changes };
}
