import type { Store } from '../migrate';
import { activityOp, crudOps, proposalOp } from './outbox';
import { syncOutbox, type SyncOptions, type SyncRemote } from './sync';
import type { HmfCache, LocalActivity, MergeProposal, OutboxOp } from './types';
import { EMPTY_HMF } from './types';

export type JournalState = {
  outbox: OutboxOp[];
  proposals: MergeProposal[];
  activity: LocalActivity[];
  hmf: HmfCache;
};

const EMPTY: JournalState = { outbox: [], proposals: [], activity: [], hmf: { ...EMPTY_HMF } };

let state: JournalState = { ...EMPTY, hmf: { ...EMPTY_HMF, contacts: [], sellers: [], orders: [] } };
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function getJournal(): JournalState {
  return state;
}

export function subscribeJournal(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetJournalForTests() {
  state = { outbox: [], proposals: [], activity: [], hmf: { ...EMPTY_HMF } };
}

function mergeOps(disk: OutboxOp[], memory: OutboxOp[]): OutboxOp[] {
  const map = new Map<string, OutboxOp>();
  for (const op of disk) map.set(op.id, op);
  for (const op of memory) {
    const prev = map.get(op.id);
    if (!prev || prev.status !== 'synced') map.set(op.id, op);
  }
  return [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Relit le disque sans écraser une file déjà en mémoire (édition avant la fin du chargement). */
export function hydrateJournal(disk: Partial<JournalState>) {
  state = {
    outbox: mergeOps(Array.isArray(disk.outbox) ? disk.outbox : [], state.outbox),
    proposals: mergeById(Array.isArray(disk.proposals) ? disk.proposals : [], state.proposals),
    activity: mergeById(Array.isArray(disk.activity) ? disk.activity : [], state.activity),
    hmf: disk.hmf && Array.isArray(disk.hmf.contacts) ? disk.hmf : state.hmf,
  };
  emit();
}

function mergeById<T extends { id: string }>(disk: T[], memory: T[]): T[] {
  const map = new Map<string, T>();
  for (const row of disk) map.set(row.id, row);
  for (const row of memory) map.set(row.id, row);
  return [...map.values()];
}

/** N’envoie jamais d’exception vers l’enregistrement métier. */
export function noteLocalChange(before: Store, after: Store, now = new Date().toISOString()) {
  try {
    const ops = crudOps(before, after, now);
    if (!ops.length) return;
    state = { ...state, outbox: [...state.outbox, ...ops] };
    emit();
  } catch {
    // La file ne doit pas empêcher l’écriture locale.
  }
}

export function recordProposal(proposal: MergeProposal, now = proposal.at) {
  const op = proposalOp(proposal, now);
  state = {
    ...state,
    proposals: [proposal, ...state.proposals.filter((row) => row.id !== proposal.id)],
    outbox: state.outbox.some((row) => row.id === op.id) ? state.outbox.map((row) => (row.id === op.id ? op : row)) : [...state.outbox, op],
  };
  emit();
}

export function recordActivity(entry: LocalActivity) {
  const op = activityOp(entry);
  state = {
    ...state,
    activity: [entry, ...state.activity.filter((row) => row.id !== entry.id)].slice(0, 200),
    outbox: state.outbox.some((row) => row.id === op.id) ? state.outbox : [...state.outbox, op],
  };
  emit();
}

export function replaceOutbox(ops: OutboxOp[]) {
  state = { ...state, outbox: ops };
  emit();
}

export function setHmfCache(hmf: HmfCache) {
  state = { ...state, hmf };
  emit();
}

/** Hors ligne : la file reste. Une lecture HMF ratée ne vide pas le cache déjà là. */
export async function flushJournal(remote: SyncRemote, options: SyncOptions) {
  const current = getJournal();
  const result = await syncOutbox(current.outbox, remote, options);
  replaceOutbox(result.ops);
  if (result.hmf && !result.hmf.lastError) setHmfCache(result.hmf);
  else if (result.hmf?.lastError) setHmfCache({ ...getJournal().hmf, lastError: result.hmf.lastError, pulledAt: getJournal().hmf.pulledAt });
  return result;
}

export const ERP_STORAGE_KEYS = {
  outbox: 'erpOutbox',
  proposals: 'erpMergeProposals',
  activity: 'erpActivity',
  hmf: 'erpHmfCache',
} as const;
