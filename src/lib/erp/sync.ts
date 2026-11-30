import type { HmfCache, HmfContact, HmfOrder, HmfSeller, OutboxOp } from './types';
import { EMPTY_HMF } from './types';

export type PushResult = { ok: true; duplicate: boolean } | { ok: false; error: string };

export type HmfPull =
  | { ok: true; contacts: HmfContact[]; sellers: HmfSeller[]; orders: HmfOrder[] }
  | { ok: false; error: string };

/** Transport remplaçable. L’app réelle parle à Supabase ; les tests passent une mémoire. */
export type SyncRemote = {
  push(op: OutboxOp): Promise<PushResult>;
  pullHmf(): Promise<HmfPull>;
};

export type SyncOptions = { online: boolean; configured: boolean };

/**
 * Applique la file dans l’ordre. Hors ligne ou sans Supabase : la file ne change pas
 * et aucune lecture HMF n’est tentée. Une clé déjà acceptée avec le même hash est un succès.
 */
export async function syncOutbox(ops: OutboxOp[], remote: SyncRemote, options: SyncOptions): Promise<{ ops: OutboxOp[]; hmf: HmfCache | null }> {
  if (!options.configured || !options.online) return { ops, hmf: null };
  const next: OutboxOp[] = [];
  for (const op of ops) {
    if (op.status === 'synced') {
      next.push(op);
      continue;
    }
    try {
      const result = await remote.push(op);
      if (result.ok) next.push({ ...op, status: 'synced', attempts: op.attempts + 1, lastError: undefined });
      else next.push({ ...op, status: 'error', attempts: op.attempts + 1, lastError: result.error });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Synchronisation impossible';
      next.push({ ...op, status: 'error', attempts: op.attempts + 1, lastError: message });
    }
  }
  let hmf: HmfCache | null = null;
  try {
    const pulled = await remote.pullHmf();
    if (pulled.ok) {
      hmf = { contacts: pulled.contacts, sellers: pulled.sellers, orders: pulled.orders, pulledAt: new Date().toISOString(), lastError: null };
    } else {
      hmf = { ...EMPTY_HMF, lastError: pulled.error };
    }
  } catch (error) {
    hmf = { ...EMPTY_HMF, lastError: error instanceof Error ? error.message : 'Lecture HMF impossible' };
  }
  return { ops: next, hmf };
}

type MemoryState = {
  receipts: Map<string, string>;
  partners: Map<string, Record<string, unknown>>;
  proposals: Record<string, unknown>[];
  pushes: number;
  pulls: number;
};

/** Double d’accept_sync : même clé + même hash = duplicate, hash différent = conflit, aucune fusion automatique. */
export function createMemoryRemote(): SyncRemote & MemoryState {
  const api: SyncRemote & MemoryState = {
    receipts: new Map(),
    partners: new Map(),
    proposals: [],
    pushes: 0,
    pulls: 0,
    async push(op) {
      api.pushes += 1;
      const prev = api.receipts.get(op.idempotencyKey);
      if (prev != null && prev === op.hash) return { ok: true, duplicate: true };
      if (prev != null && prev !== op.hash) return { ok: false, error: 'idempotency conflict' };
      if (op.kind === 'upsert_partner') {
        const key = `${String(op.payload.source_channel ?? 'crm_pro')}:${String(op.payload.local_id ?? '')}`;
        api.partners.set(key, { ...op.payload });
      } else if (op.kind === 'merge_proposal') {
        api.proposals.push({ ...op.payload });
      } else if (op.kind !== 'activity') {
        return { ok: false, error: 'unknown sync kind' };
      }
      api.receipts.set(op.idempotencyKey, op.hash);
      return { ok: true, duplicate: false };
    },
    async pullHmf() {
      api.pulls += 1;
      return { ok: true, contacts: [], sellers: [], orders: [] };
    },
  };
  return api;
}
