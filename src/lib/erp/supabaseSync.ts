import { getSupabase } from '../telephonie/supabase';
import type { HmfContact, HmfOrder, HmfSeller } from './types';
import type { SyncRemote } from './sync';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length ? value : null;
}

function cents(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function mapContact(row: Record<string, unknown>): HmfContact {
  const roles = Array.isArray(row.roles) ? row.roles.filter((item): item is string => typeof item === 'string') : [];
  return {
    external_id: text(row.external_id) ?? '',
    kind: text(row.kind) ?? '',
    display_name: text(row.display_name),
    email: text(row.email),
    roles,
    updated_at: text(row.updated_at),
  };
}

function mapSeller(row: Record<string, unknown>): HmfSeller {
  return {
    external_id: text(row.external_id) ?? '',
    kind: text(row.kind) ?? '',
    display_name: text(row.display_name),
    updated_at: text(row.updated_at),
  };
}

function mapOrder(row: Record<string, unknown>): HmfOrder {
  return {
    external_id: text(row.external_id) ?? '',
    status: text(row.status) ?? '',
    currency: text(row.currency) ?? 'CHF',
    buyer_external_id: text(row.buyer_external_id),
    seller_external_id: text(row.seller_external_id),
    subtotal_cents: cents(row.subtotal_cents),
    commission_cents: cents(row.commission_cents),
    total_cents: cents(row.total_cents),
    updated_at: text(row.updated_at),
  };
}

/**
 * Client Supabase du schéma `bissabi_erp`. Absent si l’URL ou la clé anon n’est pas posée.
 * Jamais de clé service_role. Une erreur réseau ou un schéma non exposé laisse la file locale.
 */
export function createSupabaseRemote(): SyncRemote | null {
  const supabase = getSupabase();
  if (!supabase) return null;
  const erp = supabase.schema('bissabi_erp');
  return {
    async push(op) {
      try {
        const { data, error } = await erp.rpc('accept_sync', {
          p_key: op.idempotencyKey,
          p_kind: op.kind,
          p_hash: op.hash,
          p_payload: op.payload,
        });
        if (error) return { ok: false, error: error.message };
        if (data === 'duplicate') return { ok: true, duplicate: true };
        if (data === 'applied') return { ok: true, duplicate: false };
        return { ok: false, error: 'Réponse de synchro inattendue.' };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Synchronisation impossible.' };
      }
    },
    async pullHmf() {
      try {
        const [contacts, sellers, orders] = await Promise.all([
          erp.from('v_hmf_contacts').select('external_id,kind,display_name,email,roles,updated_at'),
          erp.from('v_hmf_sellers').select('external_id,kind,display_name,updated_at'),
          erp.from('v_hmf_orders').select('external_id,status,currency,buyer_external_id,seller_external_id,subtotal_cents,commission_cents,total_cents,updated_at'),
        ]);
        const error = contacts.error ?? sellers.error ?? orders.error;
        if (error) return { ok: false, error: error.message };
        return {
          ok: true,
          contacts: ((contacts.data ?? []) as Record<string, unknown>[]).map(mapContact).filter((row) => row.external_id),
          sellers: ((sellers.data ?? []) as Record<string, unknown>[]).map(mapSeller).filter((row) => row.external_id),
          orders: ((orders.data ?? []) as Record<string, unknown>[]).map(mapOrder).filter((row) => row.external_id),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Lecture Home Made Food impossible.' };
      }
    },
  };
}
