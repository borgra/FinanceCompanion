import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SecurityDetailsDialog } from '../components/SecurityDetailsDialog';
import { ApiError } from '../api/httpClient';
import {
  FinanceMoneyCellInput,
  FinanceMoneyCellValue,
  FinanceTable,
  FinanceTableHeaderCell,
  useFinanceTableRowRetention,
} from '../components/FinanceTable';
import type { Account } from '../domain/account';
import type { AccountRepository } from '../domain/accountRepository';
import type { CorporateAction, Holding, SecurityMetadata } from '../domain/holding';
import { createHoldingImportTemplate, parseHoldingImport } from '../domain/holdingCsv';
import type { HoldingRepository } from '../domain/holdingRepository';
import type { ProjectionPeriod } from '../domain/projectionPeriod';

type HoldingsPageProps = {
  accountRepository: AccountRepository;
  holdingRepository: HoldingRepository;
  period?: ProjectionPeriod;
};

const SECURITY_SEARCH_DELAY_MS = 2000;

const numberFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 4,
});

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const formatQuantity = (value: number) => (value === 0 ? '' : numberFormatter.format(value));

const formatMoney = (value: number) => (value === 0 ? '$   -   ' : currencyFormatter.format(value));
const formatPortfolioMoney = (value: number) => currencyFormatter.format(value);

const parseQuantity = (value: string) => Number(value.replace(/[,\s]/g, '')) || 0;
const parsePrice = (value: string) => Number(value.replace(/[$,\s]/g, ''));

const securitySymbolFromInput = (value: string) => value.trim().toUpperCase();
const isValidSecuritySymbol = (value: string) => /^[A-Z0-9.-]+$/.test(value);
const isCashSecurity = (security: SecurityMetadata) => security.assetType === 'Cash';

const refreshThrottleMs = 3000;
const refreshAllMaximumAgeMs = 48 * 60 * 60 * 1000;
const HOLDINGS_IMPORT_MAX_BYTES = 1024 * 1024;

const wait = (milliseconds: number) =>
  new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });

const formatLastUpdated = (value?: string | null) => {
  if (!value) {
    return 'Not updated';
  }

  const updatedAt = new Date(value);
  if (Number.isNaN(updatedAt.getTime())) {
    return 'Last updated date unavailable';
  }

  return `Last updated ${updatedAt.toLocaleDateString()}`;
};

const hasFreshPrice = (price?: number | null) =>
  typeof price === 'number' && Number.isFinite(price) && price > 0;

const needsRefresh = (detailsUpdatedAt?: string | null, now = Date.now()) => {
  if (!detailsUpdatedAt) return true;
  const updatedAt = Date.parse(detailsUpdatedAt);
  return !Number.isFinite(updatedAt) || now - updatedAt > refreshAllMaximumAgeMs;
};

export const isHoldingsEligibleAccount = (account: Account) =>
  account.type === 'Investment' &&
  account.manageHoldings === true &&
  account.investmentAccountType !== 'Pension';

const mergeRefreshedSecurityDetails = (
  current: Holding[],
  refreshed: Holding[],
) => {
  const refreshedById = new Map(refreshed.map((holding) => [holding.id, holding]));

  return current.map((holding) => {
    const next = refreshedById.get(holding.id);
    if (!next) {
      return holding;
    }

    if (!hasFreshPrice(next.security.price)) {
      return holding;
    }

    return {
      ...holding,
      security: next.security,
      updatedAt: next.updatedAt,
    };
  });
};

export function HoldingsPage({ accountRepository, holdingRepository, period }: HoldingsPageProps) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [dirtyHoldingIds, setDirtyHoldingIds] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [selectedAccountFilterId, setSelectedAccountFilterId] = useState('');
  const [sort, setSort] = useState<{ key: 'name' | 'symbol'; direction: 'asc' | 'desc' } | null>(null);
  const [results, setResults] = useState<SecurityMetadata[]>([]);
  const [selectedSecurity, setSelectedSecurity] = useState<SecurityMetadata | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSearching, setIsSearching] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const pendingHoldingSaveRef = useRef(false);
  const [isImporting, setIsImporting] = useState(false);
  const [selectedHoldingId, setSelectedHoldingId] = useState<string | null>(null);
  const {
    activeRowKey: editingHoldingId,
    clearRetention: clearEditingHolding,
    tableProps: rowRetentionTableProps,
  } = useFinanceTableRowRetention();
  const importInputRef = useRef<HTMLInputElement>(null);
  const [refreshingHoldingIds, setRefreshingHoldingIds] = useState<Set<string>>(() => new Set());
  const [refreshingDividendHoldingIds, setRefreshingDividendHoldingIds] = useState<Set<string>>(() => new Set());
  const [isRefreshingAll, setIsRefreshingAll] = useState(false);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [securityDetailsHolding, setSecurityDetailsHolding] = useState<Holding | null>(null);
  const closeSecurityDetails = useCallback(() => setSecurityDetailsHolding(null), []);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const isChangingHoldings = isSaving || isImporting;
  const isImportBlocked = isChangingHoldings || isRefreshingAll ||
    refreshingHoldingIds.size > 0 || refreshingDividendHoldingIds.size > 0;

  useEffect(() => {
    void (async () => {
      try {
        setError(null);
        const [nextAccounts, nextHoldings] = await Promise.all([
          accountRepository.listAccounts(),
          holdingRepository.listHoldings(),
        ]);
        setAccounts(nextAccounts.filter((account) => account.type === 'Investment'));
        setHoldings(nextHoldings);
      } catch {
        setError('Unable to load holdings.');
      } finally {
        setIsLoading(false);
      }
    })();
  }, [accountRepository, holdingRepository]);

  useEffect(() => {
    if (!isAddDialogOpen || selectedSecurity) {
      setIsSearching(false);
      return;
    }

    if (query.trim().length < 1) {
      setResults([]);
      setSearchError(null);
      setIsSearching(false);
      return;
    }

    let isCurrent = true;
    setIsSearching(true);
    const searchTimer = window.setTimeout(() => {
      void (async () => {
        try {
          const nextResults = await holdingRepository.searchSecurities(query);
          if (isCurrent) {
            setResults(nextResults);
            setSearchError(null);
          }
        } catch {
          if (isCurrent) {
            setResults([]);
            setSearchError('Search is unavailable. You can add a ticker manually.');
          }
        } finally {
          if (isCurrent) setIsSearching(false);
        }
      })();
    }, SECURITY_SEARCH_DELAY_MS);

    return () => {
      isCurrent = false;
      window.clearTimeout(searchTimer);
    };
  }, [holdingRepository, isAddDialogOpen, query, selectedSecurity]);

  const managedAccounts = useMemo(
    () => accounts.filter(isHoldingsEligibleAccount),
    [accounts],
  );

  const selectedAccount = useMemo(
    () => managedAccounts.find((account) => account.id === selectedAccountFilterId) ?? null,
    [managedAccounts, selectedAccountFilterId],
  );

  const visibleAccounts = selectedAccount ? [selectedAccount] : managedAccounts;

  const accountNameById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.name])),
    [accounts],
  );

  const orderedHoldings = useMemo(
    () => [...holdings]
      .filter((holding) => !selectedAccountFilterId || holding.id === editingHoldingId || holding.accountPositions.some((position) => position.accountId === selectedAccountFilterId && position.quantity > 0))
      .sort((a, b) => {
        const comparison = sort
          ? a.security[sort.key].localeCompare(b.security[sort.key])
          : a.security.assetType.localeCompare(b.security.assetType) || a.security.name.localeCompare(b.security.name);
        return sort?.direction === 'desc' ? -comparison : comparison;
      }),
    [editingHoldingId, holdings, selectedAccountFilterId, sort],
  );

  const investmentValues = useMemo(() => {
    const values = { total: 0, taxable: 0, retirement: 0, hsa: 0 };
    const accountsById = new Map(accounts.map((account) => [account.id, account]));

    for (const holding of holdings) {
      const price = holding.security.price ?? 0;
      for (const position of holding.accountPositions) {
        const value = position.quantity * price;
        const accountType = accountsById.get(position.accountId)?.investmentAccountType;
        values.total += value;
        if (accountType === 'Taxable') values.taxable += value;
        else if (accountType === 'HSA') values.hsa += value;
        else if (accountType === '401k' || accountType === 'IRA') values.retirement += value;
      }
    }
    return values;
  }, [accounts, holdings]);

  const selectedAccountValue = useMemo(
    () => selectedAccount
      ? holdings.reduce((total, holding) => {
        const price = isCashSecurity(holding.security) ? 1 : holding.security.price ?? 0;
        const quantity = holding.accountPositions.find((position) => position.accountId === selectedAccount.id)?.quantity ?? 0;
        return total + quantity * price;
      }, 0)
      : 0,
    [holdings, selectedAccount],
  );

  const toggleSort = (key: 'name' | 'symbol') => {
    setSort((current) => current?.key === key
      ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
      : { key, direction: 'asc' });
  };

  const closeAddDialog = () => {
    setIsAddDialogOpen(false);
    setQuery('');
    setResults([]);
    setSelectedSecurity(null);
    setSearchError(null);
    setIsSearching(false);
  };

  const getQuantity = (holding: Holding, accountId: string) =>
    holding.accountPositions.find((position) => position.accountId === accountId)?.quantity ?? 0;

  const updateQuantity = (holdingId: string, accountId: string, rawValue: string) => {
    const quantity = Math.max(0, parseQuantity(rawValue));
    setHoldings((current) =>
      current.map((holding) => {
        if (holding.id !== holdingId) {
          return holding;
        }

        const existingPositions = new Map(
          holding.accountPositions.map((position) => [position.accountId, position]),
        );
        const accountPositions = managedAccounts.map((account) => ({
          accountId: account.id,
          quantity:
            account.id === accountId
              ? quantity
              : existingPositions.get(account.id)?.quantity ?? 0,
          costBasis: existingPositions.get(account.id)?.costBasis ?? null,
        }));

        return { ...holding, accountPositions };
      }),
    );
    setDirtyHoldingIds((current) => new Set(current).add(holdingId));
    setSuccessMessage(null);
  };

  const updatePrice = (holdingId: string, rawValue: string) => {
    if (rawValue.trim() === '') {
      setError(null);
      return;
    }
    const price = parsePrice(rawValue);
    if (!Number.isFinite(price) || price <= 0) {
      setError('Price must be greater than $0.00.');
      return;
    }

    setHoldings((current) =>
      current.map((holding) =>
        holding.id === holdingId
          ? { ...holding, security: { ...holding.security, price, priceAsOf: null, priceSourceUrl: null, priceBasis: null, detailsStatus: 'manual' } }
          : holding,
      ),
    );
    setDirtyHoldingIds((current) => new Set(current).add(holdingId));
    setError(null);
    setSuccessMessage(null);
  };

  const downloadImportTemplate = () => {
    if (!selectedAccount) return;
    const template = createHoldingImportTemplate(selectedAccount, holdings);
    const url = URL.createObjectURL(new Blob([template], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'holdings.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const openImportPicker = () => {
    if (dirtyHoldingIds.size) {
      setSuccessMessage(null);
      setError('Save your holdings changes before importing a CSV.');
      return;
    }
    importInputRef.current?.click();
  };

  const importHoldingDetails = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !selectedAccount || isImportBlocked || pendingHoldingSaveRef.current) return;
    setSuccessMessage(null);
    if (dirtyHoldingIds.size) {
      setError('Save your holdings changes before importing a CSV.');
      return;
    }
    if (!file.name.toLowerCase().endsWith('.csv')) {
      setError('Upload a CSV file created from the holdings template.');
      return;
    }
    if (file.size === 0 || file.size > HOLDINGS_IMPORT_MAX_BYTES) {
      setError('The import file must be between 1 byte and 1 MB.');
      return;
    }
    if (!holdingRepository.importHoldingDetails) {
      setError('Holdings import is unavailable.');
      return;
    }

    pendingHoldingSaveRef.current = true;
    setIsImporting(true);
    setError(null);
    let requestStarted = false;
    try {
      const rows = parseHoldingImport(await file.text(), selectedAccount);
      requestStarted = true;
      const imported = await holdingRepository.importHoldingDetails({
        accountId: selectedAccount.id,
        accountName: selectedAccount.name,
        rows,
      });
      setHoldings((current) => {
        const byId = new Map(current.map((holding) => [holding.id, holding]));
        for (const holding of imported) byId.set(holding.id, holding);
        return [...byId.values()];
      });
      clearEditingHolding();
      setSuccessMessage(`Imported ${imported.length} ${imported.length === 1 ? 'holding' : 'holdings'} for ${selectedAccount.name}.`);
    } catch (importError) {
      const mayHaveSaved = requestStarted && (!(importError instanceof ApiError) || importError.status >= 500 || importError.status === 409);
      if (mayHaveSaved) {
        setError('Could not confirm the full import. You can retry the same CSV.');
        try {
          const saved = await (holdingRepository.reloadHoldings?.() ?? holdingRepository.listHoldings());
          setHoldings(saved);
        } catch {
          // Keep the import error visible when the holdings reload also fails.
        }
      } else {
        setError(importError instanceof Error ? importError.message : 'Unable to import holdings.');
      }
    } finally {
      pendingHoldingSaveRef.current = false;
      setIsImporting(false);
    }
  };

  const removeSecurityPayments = async () => {
    if (!securityDetailsHolding || !holdingRepository.removeHoldingPayments) return;
    if (refreshingHoldingIds.has(securityDetailsHolding.id) || refreshingDividendHoldingIds.has(securityDetailsHolding.id)) {
      throw new Error('Wait for this holding to finish refreshing before removing payments.');
    }
    setError(null);
    setSuccessMessage(null);
    const updated = await holdingRepository.removeHoldingPayments(securityDetailsHolding.id);
    const mergeClearedPayments = (holding: Holding): Holding => ({
      ...holding,
      security: {
        ...updated.security,
        price: holding.security.price,
        corporateActions: holding.security.corporateActions,
        dividendGrowthRate: holding.security.dividendGrowthRate,
      },
      updatedAt: updated.updatedAt,
    });
    setHoldings((current) => current.map((holding) => holding.id === updated.id ? mergeClearedPayments(holding) : holding));
    setSecurityDetailsHolding((current) => current?.id === updated.id ? mergeClearedPayments(current) : current);
    setSuccessMessage(`${updated.security.symbol} payments were removed.`);
  };
  const saveCorporateActions = async (actions: CorporateAction[]) => {
    if (!securityDetailsHolding) return;
    const updated = await holdingRepository.updateHolding(securityDetailsHolding.id, {
      security: { ...securityDetailsHolding.security, corporateActions: actions },
      accountPositions: securityDetailsHolding.accountPositions,
    });
    setHoldings((current) => mergeRefreshedSecurityDetails(current, [updated]));
    setSecurityDetailsHolding(updated);
    setSuccessMessage(`${updated.security.symbol} corporate actions were saved.`);
  };
  const saveDividendSettings = async (dividendGrowthRate: number | null, manageDividends: boolean) => {
    if (!securityDetailsHolding) return;
    if (pendingHoldingSaveRef.current) throw new Error('A holding save is already in progress.');
    pendingHoldingSaveRef.current = true;
    setIsSaving(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const savedHolding = (await holdingRepository.listHoldings()).find((holding) => holding.id === securityDetailsHolding.id);
      if (!savedHolding) throw new Error('Holding not found.');
      const updated = await holdingRepository.updateHolding(securityDetailsHolding.id, {
        security: { ...savedHolding.security, dividendGrowthRate },
        accountPositions: savedHolding.accountPositions,
        manageDividends,
      });
      setHoldings((current) => current.map((holding) => holding.id === updated.id ? {
        ...holding,
        manageDividends: updated.manageDividends ?? manageDividends,
        security: { ...holding.security, dividendGrowthRate: updated.security.dividendGrowthRate },
        updatedAt: updated.updatedAt,
      } : holding));
      setSecurityDetailsHolding((current) => current?.id === updated.id ? {
        ...current,
        manageDividends: updated.manageDividends ?? manageDividends,
        security: { ...current.security, dividendGrowthRate: updated.security.dividendGrowthRate },
        updatedAt: updated.updatedAt,
      } : current);
      setSuccessMessage(`${updated.security.symbol} dividend settings were saved.`);
    } finally {
      pendingHoldingSaveRef.current = false;
      setIsSaving(false);
    }
  };

  const refreshHoldingDetails = async (holdingId: string) => {
    setRefreshingHoldingIds((current) => new Set(current).add(holdingId));
    setError(null);
    setSuccessMessage(null);
    try {
      const refreshed = await holdingRepository.refreshHoldingSecurityDetails(holdingId);
      setHoldings((current) => mergeRefreshedSecurityDetails(current, [refreshed]));
      setSuccessMessage(`${refreshed.security.symbol} was updated.`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        setError(error.message);
        return;
      }
      setHoldings((current) =>
        current.map((holding) =>
          holding.id === holdingId
            ? {
                ...holding,
                security: {
                  ...holding.security,
                  detailsStatus: 'unavailable',
                },
              }
            : holding,
        ),
      );
      setError('Unable to update holding details.');
    } finally {
      setRefreshingHoldingIds((current) => {
        const next = new Set(current);
        next.delete(holdingId);
        return next;
      });
    }
  };

  const refreshHoldingDividends = async (holding: Holding) => {
    if (holding.manageDividends === false || dirtyHoldingIds.has(holding.id)) return;
    setRefreshingDividendHoldingIds((current) => new Set(current).add(holding.id));
    setError(null);
    setSuccessMessage(null);
    try {
      const refreshed = await holdingRepository.refreshHoldingDividends(holding.id);
      setHoldings((current) => current.map((item) => item.id === refreshed.id ? refreshed : item));
      setSuccessMessage(`${refreshed.security.symbol} dividends were updated${refreshed.security.dividendResearchProvider === 'stub' ? ' with stub data' : ''}.`);
    } catch {
      setError(`Unable to update ${holding.security.symbol} dividends. Saved dividend data was kept; try again.`);
    } finally {
      setRefreshingDividendHoldingIds((current) => {
        const next = new Set(current);
        next.delete(holding.id);
        return next;
      });
    }
  };

  const refreshAllHoldingDetails = async () => {
    const holdingsToRefresh = holdings.filter((holding) =>
      !isCashSecurity(holding.security) && needsRefresh(holding.security.detailsUpdatedAt),
    );
    if (holdingsToRefresh.length === 0) {
      return;
    }

    setIsRefreshingAll(true);
    setError(null);
    setSuccessMessage(null);
    const failedSymbols: string[] = [];
    let rateLimitMessage: string | null = null;

    try {
      for (const [index, holding] of holdingsToRefresh.entries()) {
        setRefreshingHoldingIds((current) => new Set(current).add(holding.id));
        try {
          const refreshed = await holdingRepository.refreshHoldingSecurityDetails(holding.id);
          setHoldings((current) => mergeRefreshedSecurityDetails(current, [refreshed]));
        } catch (error) {
          if (error instanceof ApiError && error.status === 429) {
            rateLimitMessage = error.message;
            failedSymbols.push(...holdingsToRefresh.slice(index).map((item) => item.security.symbol));
            break;
          }
          failedSymbols.push(holding.security.symbol);
          setHoldings((current) =>
            current.map((item) =>
              item.id === holding.id
                ? {
                    ...item,
                    security: {
                      ...item.security,
                      detailsStatus: 'unavailable',
                    },
                  }
                : item,
            ),
          );
        } finally {
          setRefreshingHoldingIds((current) => {
            const next = new Set(current);
            next.delete(holding.id);
            return next;
          });
        }

        if (index < holdingsToRefresh.length - 1) {
          await wait(refreshThrottleMs);
        }
      }

      if (failedSymbols.length > 0) {
        setError(rateLimitMessage ? `${rateLimitMessage} Pending: ${failedSymbols.join(', ')}.` : `Unable to update ${failedSymbols.join(', ')}.`);
      } else {
        setSuccessMessage('Holdings were updated.');
      }
    } finally {
      setIsRefreshingAll(false);
    }
  };

  const addHoldingRow = async (event: FormEvent) => {
    event.preventDefault();
    const symbol = securitySymbolFromInput(query);
    if ((!selectedSecurity && !isValidSecuritySymbol(symbol)) || managedAccounts.length === 0) {
      return;
    }

    setIsSaving(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const created = await holdingRepository.createHolding({
        security: selectedSecurity ?? {
          symbol,
          name: symbol,
          exchange: 'Unknown',
          assetType: 'Unknown',
          currency: 'USD',
          price: null,
        },
        accountPositions: managedAccounts.map((account) => ({
          accountId: account.id,
          quantity: 0,
          costBasis: null,
        })),
      });
      setHoldings((current) => {
        const existingIndex = current.findIndex((holding) => holding.id === created.id);
        if (existingIndex === -1) {
          return [...current, created];
        }

        return current.map((holding) =>
          holding.id === created.id ? created : holding,
        );
      });
      setSuccessMessage(`${created.security.symbol} was added.`);
      closeAddDialog();
    } catch {
      setError('Unable to add holding.');
    } finally {
      setIsSaving(false);
    }
  };

  const saveQuantityChanges = async () => {
    if (pendingHoldingSaveRef.current) return;
    const dirtyHoldings = holdings.filter((holding) => dirtyHoldingIds.has(holding.id));
    if (dirtyHoldings.length === 0) {
      return;
    }

    pendingHoldingSaveRef.current = true;
    setIsSaving(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const updatedHoldings = await holdingRepository.updateHoldingsBatch(
        dirtyHoldings.map((holding) => ({
          id: holding.id,
          draft: {
            security: holding.security,
            manageDividends: holding.manageDividends ?? true,
            accountPositions: managedAccounts.map((account) => ({
              accountId: account.id,
              quantity: getQuantity(holding, account.id),
              costBasis: holding.accountPositions.find((position) => position.accountId === account.id)?.costBasis ?? null,
            })),
          },
        })),
      );
      const updatedById = new Map(updatedHoldings.map((holding) => [holding.id, holding]));
      setHoldings((current) =>
        current.map((holding) => updatedById.get(holding.id) ?? holding),
      );
      setDirtyHoldingIds(new Set());
      setSuccessMessage('Holdings saved.');
    } catch {
      setError('Unable to save holdings.');
    } finally {
      pendingHoldingSaveRef.current = false;
      setIsSaving(false);
    }
  };

  const removeHolding = async (holding: Holding) => {
    const confirmed = window.confirm(`Remove ${holding.security.symbol} from holdings?`);
    if (!confirmed) {
      return;
    }

    setIsSaving(true);
    setError(null);
    setSuccessMessage(null);
    try {
      await holdingRepository.deleteHolding(holding.id);
      setHoldings((current) => current.filter((item) => item.id !== holding.id));
      setDirtyHoldingIds((current) => {
        const next = new Set(current);
        next.delete(holding.id);
        return next;
      });
      setSuccessMessage(`${holding.security.symbol} was removed.`);
    } catch {
      setError('Unable to remove holding.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <p className="status-copy">Loading holdings...</p>;
  }

  return (
    <section className="holdings-workspace" aria-labelledby="holdings-heading">
      <div className="holdings-table-header">
        <div>
          <div className="holdings-heading-row">
            <h2 id="holdings-heading">Holdings</h2>
            <button
              className="link-button holdings-refresh-action"
              type="button"
              onClick={() => void refreshAllHoldingDetails()}
              disabled={holdings.length === 0 || isRefreshingAll || isChangingHoldings}
              aria-label="Update all holdings"
              title="Update all holdings"
            >
              <span
                className={`material-symbols-outlined ${isRefreshingAll ? 'holdings-spin' : ''}`}
                aria-hidden="true"
              >
                sync
              </span>
            </button>
          </div>
          <p>{selectedAccount ? `Viewing holdings in ${selectedAccount.name}.` : 'Manage share quantities by investment account.'}</p>
          <p id="holdings-snapshot-description">
            Current holdings snapshot.
            {period ? ' The Investing timeframe applies to distributions in security details.' : null}
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
            <label htmlFor="holdings-account-filter">Account</label>
            <select id="holdings-account-filter" aria-label="Filter holdings by account" value={selectedAccountFilterId} disabled={isImporting} onChange={(event) => { setSelectedAccountFilterId(event.target.value); clearEditingHolding(); }}>
              <option value="">All accounts</option>
              {managedAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select>
            {selectedAccountFilterId ? <button className="link-button" type="button" disabled={isImporting} onClick={() => { setSelectedAccountFilterId(''); clearEditingHolding(); }}>Show all accounts</button> : null}
          </div>
        </div>
        <div className="funding-section-actions">
          {selectedAccount ? (
            <>
              <input ref={importInputRef} type="file" accept=".csv,text/csv" hidden onChange={(event) => void importHoldingDetails(event)} />
              <button className="secondary-action compact-add-action" type="button" onClick={downloadImportTemplate} disabled={isChangingHoldings}>
                Download CSV
              </button>
              <button className="secondary-action compact-add-action" type="button" onClick={openImportPicker} disabled={isImportBlocked}>
                {isImporting ? 'Importing CSV…' : 'Import CSV'}
              </button>
            </>
          ) : null}
          <button
            className="secondary-action compact-add-action"
            type="button"
            onClick={() => setIsAddDialogOpen(true)}
            disabled={managedAccounts.length === 0 || isImporting}
          >
            Add Security
          </button>
          <button
            className="primary-action compact-add-action"
            type="button"
            onClick={() => void saveQuantityChanges()}
            disabled={dirtyHoldingIds.size === 0 || isChangingHoldings}
          >
            {isSaving ? 'Saving...' : 'Save changes'}
          </button>
        </div>
      </div>

      {selectedAccount ? (
        <section className="holdings-value-summary" aria-label={`${selectedAccount.name} account value summary`} aria-describedby="holdings-snapshot-description">
          <div><span>{selectedAccount.name} total</span><strong>{formatPortfolioMoney(selectedAccountValue)}</strong></div>
        </section>
      ) : (
        <section className="holdings-value-summary" aria-label="Investment value summary" aria-describedby="holdings-snapshot-description">
          <div><span>Total investments</span><strong>{formatPortfolioMoney(investmentValues.total)}</strong></div>
          <div><span>Taxable</span><strong>{formatPortfolioMoney(investmentValues.taxable)}</strong></div>
          <div><span>Retirement</span><strong>{formatPortfolioMoney(investmentValues.retirement)}</strong></div>
          <div><span>HSA</span><strong>{formatPortfolioMoney(investmentValues.hsa)}</strong></div>
        </section>
      )}

      {managedAccounts.length === 0 ? (
        <div className="investment-account-empty">
          <p>Turn on Manage Holdings for at least one investment account.</p>
        </div>
      ) : (
        <FinanceTable wrapperClassName="holdings-finance-table" wrapperStyle={{ marginTop: 0 }} {...rowRetentionTableProps}>
          <thead>
            <tr>
              <FinanceTableHeaderCell icon="show_chart" aria-sort={sort?.key === 'name' ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}><button className="link-button" type="button" onClick={() => toggleSort('name')} aria-label="Sort by Security Name">Security {sort?.key === 'name' ? (sort.direction === 'asc' ? '↑' : '↓') : ''}</button></FinanceTableHeaderCell>
              <FinanceTableHeaderCell aria-sort={sort?.key === 'symbol' ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}><button className="link-button" type="button" onClick={() => toggleSort('symbol')} aria-label="Sort by Ticker">Ticker {sort?.key === 'symbol' ? (sort.direction === 'asc' ? '↑' : '↓') : ''}</button></FinanceTableHeaderCell>
              <FinanceTableHeaderCell>{selectedAccount ? 'Quantity' : 'Total Qty'}</FinanceTableHeaderCell>
              <FinanceTableHeaderCell isEditable>Price</FinanceTableHeaderCell>
              <FinanceTableHeaderCell>Value</FinanceTableHeaderCell>
              {visibleAccounts.map((account) => (
                <FinanceTableHeaderCell key={account.id} icon="account_balance" isEditable className={selectedAccount ? 'holdings-account-column-highlight' : undefined}>
                  {account.name.length > 18 ? `${account.name.slice(0, 15)}...` : account.name}
                </FinanceTableHeaderCell>
              ))}
              <FinanceTableHeaderCell>Actions</FinanceTableHeaderCell>
            </tr>
          </thead>
          <tbody>
            {orderedHoldings.length === 0 ? (
              <tr>
                <td colSpan={6 + visibleAccounts.length}>
                  <span className="excel-cell-val">{holdings.length === 0 ? 'No holdings have been added yet.' : 'No holdings are in the selected account.'}</span>
                </td>
              </tr>
            ) : (
              orderedHoldings.map((holding) => {
                const totalQuantity = visibleAccounts.reduce(
                  (total, account) => total + getQuantity(holding, account.id),
                  0,
                );
                const price = isCashSecurity(holding.security) ? 1 : holding.security.price ?? 0;

                return (
                  <tr key={holding.id} data-row-key={holding.id} className={selectedHoldingId === holding.id ? 'holdings-row-selected' : undefined} onClick={() => setSelectedHoldingId(holding.id)} onFocusCapture={() => setSelectedHoldingId(holding.id)}>
                    <td>
                      <div className="holdings-security-cell">
                        {isCashSecurity(holding.security) ? (
                          <span className="excel-cell-val">{holding.security.name}</span>
                        ) : (
                          <button className="link-button holdings-security-link" type="button" disabled={isChangingHoldings || refreshingHoldingIds.has(holding.id) || refreshingDividendHoldingIds.has(holding.id)} onClick={(event) => { event.stopPropagation(); setSecurityDetailsHolding(holding); }} aria-label={`View ${holding.security.symbol} security details`}>{holding.security.name}</button>
                        )}
                        <small>{formatLastUpdated(holding.security.detailsUpdatedAt)}</small>
                        {holding.security.dividendResearchRetrievedAt ? <small>{holding.security.dividendResearchProvider === 'stub' ? 'Stub data' : 'Dividend data'} · {formatLastUpdated(holding.security.dividendResearchRetrievedAt)}</small> : null}
                      </div>
                    </td>
                    <td>
                      <span className="excel-cell-val">{holding.security.symbol}</span>
                    </td>
                    <td>
                      <FinanceMoneyCellValue
                        value={totalQuantity}
                        formatValue={formatQuantity}
                      />
                    </td>
                    <td>
                      {isCashSecurity(holding.security) ? <FinanceMoneyCellValue value={1} formatValue={(value) => currencyFormatter.format(value)} /> : <FinanceMoneyCellInput
                          value={price}
                          formatValue={formatMoney}
                          readOnly={isImporting}
                          onValueChange={(value) => updatePrice(holding.id, value)}
                          focusId={`holding-${holding.id}-price`}

                          aria-label={`${holding.security.symbol} price`}
                        />}
                    </td>
                    <td>
                      <FinanceMoneyCellValue
                        value={totalQuantity * price}
                        formatValue={formatMoney}
                      />
                    </td>
                    {visibleAccounts.map((account) => (
                      <td key={account.id} title={accountNameById.get(account.id)} className={selectedAccount ? 'holdings-account-column-highlight' : undefined}>
                        <FinanceMoneyCellInput
                          value={getQuantity(holding, account.id)}
                          formatValue={formatQuantity}
                          readOnly={isImporting}
                          onValueChange={(value) => updateQuantity(holding.id, account.id, value)}
                          focusId={`holding-${holding.id}-${account.id}`}

                          aria-label={`${holding.security.symbol} quantity for ${account.name}`}
                        />
                      </td>
                    ))}
                    <td>
                      <div className="holdings-row-actions">
                        {!isCashSecurity(holding.security) ? <>
                        <button
                          className="link-button holdings-refresh-action"
                          type="button"
                          onClick={() => void refreshHoldingDividends(holding)}
                          disabled={isChangingHoldings || holding.manageDividends === false || dirtyHoldingIds.has(holding.id) || refreshingHoldingIds.has(holding.id) || refreshingDividendHoldingIds.has(holding.id)}
                          aria-label={`Update ${holding.security.symbol} dividends`}
                          aria-busy={refreshingDividendHoldingIds.has(holding.id)}
                          title={holding.manageDividends === false ? 'Manage Dividends is off' : dirtyHoldingIds.has(holding.id) ? 'Save changes before updating dividends' : `Update ${holding.security.symbol} dividends`}
                        >
                          <span className={`material-symbols-outlined ${refreshingDividendHoldingIds.has(holding.id) ? 'holdings-spin' : ''}`} aria-hidden="true">currency_exchange</span>
                        </button>
                        <button
                          className="link-button holdings-refresh-action"
                          type="button"
                          onClick={() => void refreshHoldingDetails(holding.id)}
                          disabled={isChangingHoldings || refreshingHoldingIds.has(holding.id) || refreshingDividendHoldingIds.has(holding.id)}
                          aria-label={`Update ${holding.security.symbol} holding`}
                          title={`Update ${holding.security.symbol}`}
                        >
                          <span
                            className={`material-symbols-outlined ${
                              refreshingHoldingIds.has(holding.id) ? 'holdings-spin' : ''
                            }`}
                            aria-hidden="true"
                          >
                            sync
                          </span>
                        </button>
                        </> : null}
                        <button
                          className="link-button link-button-danger holdings-remove-action"
                          type="button"
                          onClick={() => void removeHolding(holding)}
                          disabled={isChangingHoldings || refreshingHoldingIds.has(holding.id) || refreshingDividendHoldingIds.has(holding.id)}
                          aria-label={`Remove ${holding.security.symbol} holding`}
                        >
                          <span className="material-symbols-outlined" aria-hidden="true">delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </FinanceTable>
      )}

      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {successMessage ? <p className="form-success" role="status">{successMessage}</p> : null}

      {securityDetailsHolding ? (
        <SecurityDetailsDialog
          key={securityDetailsHolding.id}
          security={securityDetailsHolding.security}
          manageDividends={securityDetailsHolding.manageDividends}
          period={period}
          onClose={closeSecurityDetails}
          onSaveCorporateActions={saveCorporateActions}
          onSaveDividendSettings={saveDividendSettings}
          onRemovePayments={holdingRepository.removeHoldingPayments ? removeSecurityPayments : undefined}
        />
      ) : null}

      {isAddDialogOpen ? (
        <div className="modal-overlay" onClick={closeAddDialog}>
          <form className="modal-container" onSubmit={addHoldingRow} onClick={(event) => event.stopPropagation()}>
            <h2>Add Security</h2>
            <div className="modal-form">
              <label className="field" htmlFor="security-search">
                <span>Security</span>
                <input
                  id="security-search"
                  type="search"
                  value={query}
                  placeholder="Search by symbol or name"
                  autoFocus
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setSelectedSecurity(null);
                    setSearchError(null);
                    setSuccessMessage(null);
                  }}
                />
              </label>
              <button
                className="security-result cash-security-choice"
                type="button"
                aria-label="Cash"
                onClick={() => {
                  setSelectedSecurity({
                    symbol: 'CASH',
                    name: 'Cash',
                    exchange: 'Cash',
                    assetType: 'Cash',
                    currency: 'USD',
                    price: 1,
                  });
                  setQuery('CASH - Cash');
                  setSearchError(null);
                  setSuccessMessage(null);
                }}
              >
                <strong>Cash</strong>
                <span>Track cash at a fixed $1.00 price</span>
              </button>
              <div className="security-search-results" aria-live="polite">
                {selectedSecurity ? (
                  <div className="security-result selected-security">
                    <strong>{selectedSecurity.symbol}</strong>
                    <span>{selectedSecurity.name}</span>
                    <small>{selectedSecurity.exchange} · {selectedSecurity.assetType}</small>
                  </div>
                ) : isSearching ? (
                  <p className="status-copy">Searching...</p>
                ) : searchError ? (
                  <p className="form-error" role="alert">{searchError}</p>
                ) : results.length > 0 ? (
                  results.map((security) => (
                    <button
                      className="security-result"
                      key={security.symbol}
                      type="button"
                      onClick={() => {
                        setSelectedSecurity(security);
                        setQuery(`${security.symbol} - ${security.name}`);
                      }}
                    >
                      <strong>{security.symbol}</strong>
                      <span>{security.name}</span>
                      <small>{security.exchange} · {security.assetType}</small>
                    </button>
                  ))
                ) : query ? (
                  <p className="status-copy">No matching securities. Enter a ticker to add it manually.</p>
                ) : null}
              </div>
            </div>
            <div className="modal-actions">
              <button className="secondary-action" type="button" onClick={closeAddDialog}>
                Cancel
              </button>
              <button
                className="primary-action"
                type="submit"
                disabled={(!selectedSecurity && !isValidSecuritySymbol(securitySymbolFromInput(query))) || isSaving}
              >
                Add Row
              </button>
            </div>
          </form>
        </div>
      ) : null}

    </section>
  );
}

