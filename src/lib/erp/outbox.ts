import type { Store } from '../migrate';
import { uid } from '../uid';
import { payloadHash } from './normalize';
import { isArchivedAccount, partnerPayload } from './partner';
import type { LocalActivity, MergeProposal, OutboxOp } from './types';

function op(kind: OutboxOp['kind'], payload: Record<string, unknown>, now: string, id?: string): OutboxOp {
  const key = id ?? uid('out_');
  return {
    id: key,
    idempotencyKey: key,
    kind,
    hash: payloadHash(kind, payload),
    payload,
    createdAt: now,
    attempts: 0,
    status: 'pending',
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Diff local → file d’attente.
 * Un compte retiré de la liste devient une archive distante, jamais un DELETE.
 * Les pièces (facture, offre, avoir, dépense) restent sur l’appareil : seule une ligne de journal part.
 */
export function crudOps(before: Store, after: Store, now: string): OutboxOp[] {
  const ops: OutboxOp[] = [];
  const beforeAccounts = new Map(before.accounts.map((account) => [account.id, account]));
  const afterAccounts = new Map(after.accounts.map((account) => [account.id, account]));
  for (const account of after.accounts) {
    const prev = beforeAccounts.get(account.id);
    if (prev && sameJson(prev, account)) continue;
    ops.push(op('upsert_partner', partnerPayload(account), now));
  }
  for (const account of before.accounts) {
    if (afterAccounts.has(account.id) || isArchivedAccount(account)) continue;
    ops.push(op('upsert_partner', partnerPayload(account, now), now));
  }
  const note = (entity: string, id: string, summary: string, prev: unknown, next: unknown) => {
    if (sameJson(prev, next)) return;
    ops.push(op('activity', { actor: 'owner', action: 'local_change', entity_ref: `${entity}:${id}`, summary }, now));
  };
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
  const invoices = byId(before.invoices);
  for (const row of after.invoices) note('invoice', row.id, `Facture ${row.number || row.id} à jour sur l’appareil`, invoices.get(row.id), row);
  const offers = byId(before.offers);
  for (const row of after.offers) note('offer', row.id, `Offre ${row.number || row.id} à jour sur l’appareil`, offers.get(row.id), row);
  const credits = byId(before.creditNotes);
  for (const row of after.creditNotes) note('credit_note', row.id, `Avoir ${row.number || row.id} à jour sur l’appareil`, credits.get(row.id), row);
  const expenses = byId(before.expenses);
  for (const row of after.expenses) note('expense', row.id, `Dépense ${row.id} à jour sur l’appareil`, expenses.get(row.id), row);
  return ops;
}

export function proposalOp(proposal: MergeProposal, now: string): OutboxOp {
  return op('merge_proposal', {
    local_id: proposal.id,
    winner_local_id: proposal.winnerId,
    loser_local_id: proposal.loserId,
    match_on: proposal.matchOn,
    match_value: proposal.matchValue,
    status: proposal.status,
    entity_code: 'bissabi_drinks_ba',
    snapshot_before: proposal.snapshotBefore,
  }, now, `mrg-sync-${proposal.id}`);
}

export function activityOp(entry: LocalActivity): OutboxOp {
  return op('activity', {
    actor: entry.actor,
    action: entry.action,
    entity_ref: entry.entityRef,
    summary: entry.summary,
  }, entry.at, `act-sync-${entry.id}`);
}
