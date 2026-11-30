import type { Account, CreditNote, Expense, Invoice, Offer } from '../model';

/** Rôles d’un partenaire. Plusieurs rôles possibles, comme res.partner. */
export const PARTNER_ROLES = ['client_b2b', 'client_hmf', 'cook', 'caterer', 'courier', 'supplier'] as const;
export type PartnerRole = (typeof PARTNER_ROLES)[number];

/** Canal d’origine. `shopify_*` reste ouvert pour les boutiques suivantes. */
export const SOURCE_CHANNELS = ['crm_pro', 'hmf', 'wix_bissabi'] as const;
export type SourceChannel = (typeof SOURCE_CHANNELS)[number] | `shopify_${string}`;

export const DEFAULT_ENTITY = 'bissabi_drinks_ba';

export const MERGE_STATUSES = ['pending', 'approved', 'rejected', 'reverted'] as const;
export type MergeStatus = (typeof MERGE_STATUSES)[number];

export type Actor = 'owner' | 'assistant';

/** Fiche unifiée. `localAccount` est la fiche CRM complète, champs inconnus compris. */
export type PartnerView = {
  id: string;
  entityCode: string;
  roles: PartnerRole[];
  sourceChannel: string;
  displayName: string;
  email: string;
  phone: string;
  emailNormalized: string | null;
  phoneNormalized: string | null;
  externalRefs: Record<string, string>;
  archivedAt: string | null;
  localAccount: Account;
};

export type HmfContact = {
  external_id: string;
  kind: string;
  display_name: string | null;
  email: string | null;
  roles: string[];
  updated_at: string | null;
};

export type HmfSeller = {
  external_id: string;
  kind: string;
  display_name: string | null;
  updated_at: string | null;
};

export type HmfOrder = {
  external_id: string;
  status: string;
  currency: string;
  buyer_external_id: string | null;
  seller_external_id: string | null;
  subtotal_cents: number;
  commission_cents: number;
  total_cents: number;
  updated_at: string | null;
};

export type HmfCache = {
  contacts: HmfContact[];
  sellers: HmfSeller[];
  orders: HmfOrder[];
  pulledAt: string | null;
  lastError: string | null;
};

export const EMPTY_HMF: HmfCache = { contacts: [], sellers: [], orders: [], pulledAt: null, lastError: null };

export type MergeSnapshot = {
  accounts: Account[];
  invoices: Invoice[];
  offers: Offer[];
  creditNotes: CreditNote[];
  expenses: Expense[];
};

export type MergeProposal = {
  id: string;
  at: string;
  status: MergeStatus;
  matchOn: 'email' | 'phone';
  matchValue: string;
  winnerId: string;
  loserId: string;
  snapshotBefore: MergeSnapshot;
  approvedAt?: string;
  rejectedAt?: string;
  revertedAt?: string;
};

export type LocalActivity = {
  id: string;
  at: string;
  actor: Actor;
  action: string;
  entityRef: string;
  summary: string;
};

export type OutboxKind = 'upsert_partner' | 'activity' | 'merge_proposal';

export type OutboxOp = {
  id: string;
  idempotencyKey: string;
  kind: OutboxKind;
  hash: string;
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  status: 'pending' | 'synced' | 'error';
  lastError?: string;
};
