import { appendAudit } from '../audit';
import { clone, type Store } from '../migrate';
import type { Account, Expense } from '../model';
import { uid } from '../uid';
import type { LocalActivity, MergeProposal, MergeSnapshot } from './types';

export type MergeFail = { ok: false; error: string };
export type MergeApplied = { ok: true; store: Store; proposal: MergeProposal; activity: LocalActivity };

function expenseLinked(expense: Pick<Expense, 'supplier' | 'accountId'>, account: Account): boolean {
  if (expense.accountId && expense.accountId === account.id) return true;
  const supplier = expense.supplier.trim().toLowerCase();
  const name = account.nom.trim().toLowerCase();
  return supplier.length > 0 && name.length > 0 && supplier === name;
}

function dedupe<T extends { id: string }>(rows: T[]): T[] {
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

function snapshotFor(store: Store, left: Account, right: Account): MergeSnapshot {
  const linkedExpense = (account: Account) => store.expenses.filter((expense) => expenseLinked(expense, account));
  return {
    accounts: clone([left, right]),
    invoices: clone(dedupe(store.invoices.filter((row) => row.accountId === left.id || row.accountId === right.id))),
    offers: clone(dedupe(store.offers.filter((row) => row.accountId === left.id || row.accountId === right.id))),
    creditNotes: clone(dedupe(store.creditNotes.filter((row) => row.accountId === left.id || row.accountId === right.id))),
    expenses: clone(dedupe([...linkedExpense(left), ...linkedExpense(right)])),
  };
}

function joinNotes(winner: string, loser: string): string {
  const right = loser.trim();
  if (!right) return winner;
  if (!winner.trim()) return loser;
  if (winner.includes(right)) return winner;
  return `${winner.replace(/\s+$/, '')}\n\n${loser.replace(/^\s+/, '')}`;
}

/** Champs seulement présents (ou vides) chez le survivant : on les prend chez l’autre. L’id ne bouge pas. */
function absorbBlanks(winner: Account, loser: Account): Account {
  const next = { ...winner } as Account & Record<string, unknown>;
  const from = loser as Account & Record<string, unknown>;
  for (const key of Object.keys(from)) {
    if (key === 'id' || key === 'archivedAt' || key === 'mergedInto') continue;
    const current = next[key];
    const incoming = from[key];
    if ((current === '' || current == null) && incoming != null && incoming !== '') next[key] = incoming;
    if (!(key in winner) && incoming != null) next[key] = incoming;
  }
  next.notes = joinNotes(winner.notes ?? '', loser.notes ?? '');
  return next;
}

function retarget<T extends { accountId: string }>(rows: T[], from: string, to: string): T[] {
  return rows.map((row) => (row.accountId === from ? { ...row, accountId: to } : row));
}

function activity(now: string, action: string, proposalId: string, summary: string): LocalActivity {
  return { id: uid('act_'), at: now, actor: 'owner', action, entityRef: `merge:${proposalId}`, summary };
}

function pairError(store: Store, winnerId: string, loserId: string): { winner: Account; loser: Account } | MergeFail {
  if (winnerId === loserId) return { ok: false, error: 'Une fiche ne peut pas être fusionnée avec elle-même.' };
  const winner = store.accounts.find((account) => account.id === winnerId);
  const loser = store.accounts.find((account) => account.id === loserId);
  if (!winner || !loser) return { ok: false, error: 'Les deux fiches doivent encore être dans les comptes.' };
  if (winner.archivedAt) return { ok: false, error: 'La fiche conservée est archivée.' };
  if (loser.archivedAt) return { ok: false, error: 'Cette fiche est déjà archivée.' };
  return { winner, loser };
}

/**
 * Fusion manuelle. La fiche perdante reste dans la liste, avec `archivedAt`.
 * Factures, offres, avoirs et dépenses liées changent de compte. Numéros et montants non.
 */
export function approveMerge(store: Store, input: { winnerId: string; loserId: string; now: string; id?: string; matchOn?: 'email' | 'phone'; matchValue?: string }): MergeApplied | MergeFail {
  const pair = pairError(store, input.winnerId, input.loserId);
  if ('ok' in pair) return pair;
  const { winner, loser } = pair;
  const id = input.id ?? uid('mrg_');
  const snapshotBefore = snapshotFor(store, winner, loser);
  const expenseIds = new Set(snapshotBefore.expenses.filter((expense) => expense.accountId === loser.id || expense.supplier.trim().toLowerCase() === loser.nom.trim().toLowerCase()).map((expense) => expense.id));
  const next: Store = {
    ...store,
    accounts: store.accounts.map((account) => {
      if (account.id === winner.id) return absorbBlanks(winner, loser);
      if (account.id === loser.id) return { ...loser, archivedAt: input.now, mergedInto: winner.id };
      return account;
    }),
    invoices: retarget(store.invoices, loser.id, winner.id),
    offers: retarget(store.offers, loser.id, winner.id),
    creditNotes: retarget(store.creditNotes, loser.id, winner.id),
    expenses: store.expenses.map((expense) => (expenseIds.has(expense.id) ? { ...expense, accountId: winner.id } : expense)),
    audit: appendAudit(store.audit, {
      action: 'merge',
      entity: 'account',
      entityId: winner.id,
      detail: `Fusion manuelle : ${loser.nom} → ${winner.nom}. Pièces conservées. Snapshot ${id}.`,
    }),
  };
  const proposal: MergeProposal = {
    id,
    at: input.now,
    status: 'approved',
    matchOn: input.matchOn ?? 'email',
    matchValue: input.matchValue ?? '',
    winnerId: winner.id,
    loserId: loser.id,
    snapshotBefore,
    approvedAt: input.now,
  };
  return {
    ok: true,
    store: next,
    proposal,
    activity: activity(input.now, 'merge_approved', id, `Fusion approuvée : ${loser.nom} conservée dans ${winner.nom}.`),
  };
}

/** Rejet : aucune fiche, aucune pièce. La proposition sert seulement à ne pas redemander. */
export function rejectMerge(store: Store, input: { winnerId: string; loserId: string; now: string; id?: string; matchOn?: 'email' | 'phone'; matchValue?: string }): { ok: true; proposal: MergeProposal; activity: LocalActivity } | MergeFail {
  const pair = pairError(store, input.winnerId, input.loserId);
  if ('ok' in pair) return pair;
  const id = input.id ?? uid('mrg_');
  const proposal: MergeProposal = {
    id,
    at: input.now,
    status: 'rejected',
    matchOn: input.matchOn ?? 'email',
    matchValue: input.matchValue ?? '',
    winnerId: input.winnerId,
    loserId: input.loserId,
    snapshotBefore: snapshotFor(store, pair.winner, pair.loser),
    rejectedAt: input.now,
  };
  return {
    ok: true,
    proposal,
    activity: activity(input.now, 'merge_rejected', id, `Fusion refusée entre ${pair.winner.nom} et ${pair.loser.nom}.`),
  };
}

function restoreRows<T extends { id: string }>(current: T[], snap: T[]): T[] {
  const previous = new Map(snap.map((row) => [row.id, row]));
  return current.map((row) => previous.get(row.id) ?? row);
}

/**
 * Retour au snapshot d’avant fusion. Les pièces créées après restent.
 * Le journal d’audit n’est pas effacé : une ligne de retour est ajoutée.
 */
export function rollbackMerge(store: Store, proposal: MergeProposal, now: string): MergeApplied | MergeFail {
  if (proposal.status === 'reverted') return { ok: false, error: 'Cette fusion est déjà annulée.' };
  if (proposal.status !== 'approved') return { ok: false, error: 'Seule une fusion approuvée peut être annulée.' };
  const snap = proposal.snapshotBefore;
  if (!snap?.accounts?.length) return { ok: false, error: 'Snapshot absent. Annulation refusée.' };
  const next: Store = {
    ...store,
    accounts: restoreRows(store.accounts, snap.accounts),
    invoices: restoreRows(store.invoices, snap.invoices),
    offers: restoreRows(store.offers, snap.offers),
    creditNotes: restoreRows(store.creditNotes, snap.creditNotes),
    expenses: restoreRows(store.expenses, snap.expenses),
    audit: appendAudit(store.audit, {
      action: 'rollback',
      entity: 'account',
      entityId: proposal.winnerId,
      detail: `Annulation de la fusion ${proposal.id}. Snapshot restauré.`,
    }),
  };
  const reverted: MergeProposal = { ...proposal, status: 'reverted', revertedAt: now };
  return {
    ok: true,
    store: next,
    proposal: reverted,
    activity: activity(now, 'merge_reverted', proposal.id, `Fusion ${proposal.id} annulée.`),
  };
}

export function linkedCounts(store: { invoices: { accountId: string }[]; offers: { accountId: string }[]; creditNotes: { accountId: string }[]; expenses: Pick<Expense, 'supplier' | 'accountId'>[] }, account: Account) {
  return {
    invoices: store.invoices.filter((row) => row.accountId === account.id).length,
    offers: store.offers.filter((row) => row.accountId === account.id).length,
    creditNotes: store.creditNotes.filter((row) => row.accountId === account.id).length,
    expenses: store.expenses.filter((row) => expenseLinked(row, account)).length,
  };
}
