import type {
  Holding,
  HoldingDraft,
  SecurityDetailsRefreshResult,
  SecurityMetadata,
} from '../domain/holding';
import type { HoldingRepository } from '../domain/holdingRepository';
import { HttpClient } from './httpClient';

export const createHoldingApiRepository = (client: HttpClient): HoldingRepository => ({
  searchSecurities: (query) =>
    client.get<SecurityMetadata[]>(`/securities/search?q=${encodeURIComponent(query)}`),
  listHoldings: () => client.get<Holding[]>('/holdings'),
  createHolding: (draft: HoldingDraft) => client.post<Holding>('/holdings', draft),
  updateHolding: (id: string, draft: HoldingDraft) =>
    client.put<Holding>(`/holdings/${id}`, draft),
  updateHoldingsBatch: (changes) => client.put<Holding[]>('/holdings/batch', {
    holdings: changes.map(({ id, draft }) => ({ id, ...draft })),
  }),
  importHoldingDetails: (request) => client.put<Holding[]>('/holdings/import', request),
  purgePaymentData: () => client.delete<Holding[]>('/holdings/payouts'),
  removeHoldingPayments: (id) => client.delete<Holding>(`/holdings/${id}/payouts`),
  deleteHolding: (id: string) => client.delete(`/holdings/${id}`),
  refreshHoldingSecurityDetails: (id: string) =>
    client.post<Holding>(`/holdings/${id}/security-details/refresh`),
  refreshHoldingDividends: (id: string) =>
    client.post<Holding>(`/holdings/${id}/dividends/refresh`),
  refreshHeldSecurityDetails: () =>
    client.post<SecurityDetailsRefreshResult>('/holdings/security-details/refresh'),
  updateManualPayoutDetails: (id, payouts) =>
    client.put<Holding>(`/holdings/${id}/manual-payouts`, { manualPayoutDetails: payouts }),
});

