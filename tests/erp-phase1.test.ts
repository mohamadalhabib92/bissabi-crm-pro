import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { historicMoneyUntouched } from '../src/lib/preserve';
import { DEFAULT_COMPANY, totals, type Account, type Expense, type Invoice, type Offer, type CreditNote } from '../src/lib/model';
import { loadAndMigrate, rollbackMigration, SCHEMA_VERSION, type Kv, type Store } from '../src/lib/migrate';
import { findDuplicatePairs, openDuplicatePairs } from '../src/lib/erp/duplicates';
import { resetJournalForTests, noteLocalChange, getJournal, hydrateJournal } from '../src/lib/erp/journal';
import { approveMerge, rejectMerge, rollbackMerge } from '../src/lib/erp/merge';
import { normalizeEmail, normalizePhone } from '../src/lib/erp/normalize';
import { crudOps } from '../src/lib/erp/outbox';
import { accountToPartner } from '../src/lib/erp/partner';
import { createMemoryRemote, syncOutbox } from '../src/lib/erp/sync';

const root = join(import.meta.dirname, '..');

function memoryKv(initial: Record<string, string> = {}): Kv & { data: Record<string, string>; sets: string[] } {
  const data = { ...initial };
  const sets: string[] = [];
  return {
    data,
    sets,
    async get(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    async set(key, value) {
      sets.push(key);
      data[key] = value;
    },
  };
}

function account(partial: Partial<Account> & Pick<Account, 'id' | 'nom'>): Account {
  return {
    type: 'HORECA',
    etape: 'client_actif',
    canton: 'VD',
    ville: 'Prilly',
    livraison_ok: true,
    mode_logistique: 'Livraison Bissabi',
    contact_nom: '',
    contact_role: '',
    contact_email: '',
    contact_tel: '',
    prochaine_action: '',
    prochaine_action_date: '',
    notes: '',
    source: 'crm',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

function invoice(partial: Partial<Invoice> & Pick<Invoice, 'id' | 'accountId' | 'number'>): Invoice {
  return {
    date: '2026-02-02',
    dueDate: '2026-03-04',
    lines: [{ id: 'l1', description: 'Bissabi Gold 75cl', qty: 2, unitPrice: 10.1 }],
    vat: { apply: true, rate: 8.1 },
    status: 'issued',
    notes: 'pièce historique',
    ...partial,
  };
}

function offer(partial: Partial<Offer> & Pick<Offer, 'id' | 'accountId' | 'number'>): Offer {
  return {
    date: '2026-02-01',
    validUntil: '2026-03-01',
    lines: [{ id: 'ol', description: 'Essai', qty: 1, unitPrice: 12 }],
    vat: { apply: false, rate: 0 },
    status: 'sent',
    notes: 'offre',
    ...partial,
  };
}

function credit(partial: Partial<CreditNote> & Pick<CreditNote, 'id' | 'accountId' | 'invoiceId'>): CreditNote {
  return {
    number: 'AV-2026-0001',
    invoiceNumber: 'FA-2026-3',
    date: '2026-02-10',
    lines: [{ id: 'cl', description: 'Avoir', qty: 1, unitPrice: 10.1 }],
    vat: { apply: true, rate: 8.1 },
    notes: 'avoir',
    createdAt: '2026-02-10T00:00:00.000Z',
    ...partial,
  };
}

function expense(partial: Partial<Expense> & Pick<Expense, 'id' | 'supplier'>): Expense {
  return {
    date: '2026-02-03',
    category: 'Transport & livraison',
    description: 'course',
    amountTTC: 18.5,
    vatAmount: 1.39,
    ...partial,
  };
}

function emptyStore(over: Partial<Store> = {}): Store {
  return {
    accounts: [],
    offers: [],
    invoices: [],
    expenses: [],
    company: { ...DEFAULT_COMPANY },
    products: [],
    counters: { 'FA-2026': 4 },
    creditNotes: [],
    audit: [],
    backups: [],
    schemaVersion: SCHEMA_VERSION,
    ...over,
  };
}

test('schéma v2 : lecture sans réécriture, snapshot d’avant migration, retour arrière', async () => {
  assert.equal(SCHEMA_VERSION, 2);
  const accounts = JSON.stringify([{ id: 'a1', nom: 'Café du Lac', noteInterne: 'à garder', contact_email: 'a@bissabi.ch' }]);
  const invoices = JSON.stringify([{ id: 'fa-3', number: 'FA-2026-3', accountId: 'a1', lines: [{ id: 'l', qty: 1, unitPrice: 10.1 }], vat: { apply: false, rate: 0 }, status: 'issued', date: '2026-01-01', dueDate: '2026-02-01', notes: 'largeur 3' }]);
  const kv = memoryKv({
    accounts,
    invoices,
    offers: '[]',
    expenses: '[]',
    products: '[]',
    counters: '{}',
    company: JSON.stringify({ ...DEFAULT_COMPANY, vatNumber: 'CHE-332.255.936' }),
    schemaVersion: '2',
  });
  const res = await loadAndMigrate(kv, '2026-11-30T00:00:00.000Z');
  assert.ok(!('error' in res));
  if ('error' in res) return;
  assert.equal(res.preserveOnly, false);
  assert.equal(res.store.schemaVersion, 2);
  assert.equal(kv.data.accounts, accounts);
  assert.equal(kv.data.invoices, invoices);
  assert.deepEqual(kv.sets, []);
  assert.equal((res.store.accounts[0] as { noteInterne?: string }).noteInterne, 'à garder');

  const legacy = memoryKv({
    accounts,
    invoices,
    offers: '[]',
    expenses: '[]',
    products: '[]',
    counters: '{}',
    company: JSON.stringify({ ...DEFAULT_COMPANY, vatNumber: '' }),
  });
  const migrated = await loadAndMigrate(legacy, '2026-11-30T00:00:00.000Z');
  assert.ok(!('error' in migrated));
  if ('error' in migrated) return;
  assert.equal(legacy.data.invoices, invoices);
  assert.equal(legacy.data.accounts, accounts);
  assert.ok(legacy.sets.includes('schemaVersion'));
  assert.ok(legacy.sets.includes('backups'));
  const backup = migrated.store.backups.find((row) => row.reason === 'pre-migration');
  assert.ok(backup);
  const rolled = rollbackMigration(migrated.store, '2026-11-30T01:00:00.000Z');
  assert.equal(rolled.ok, true);
  if (!rolled.ok) return;
  assert.equal(rolled.store.invoices[0].number, 'FA-2026-3');
  assert.equal((rolled.store.accounts[0] as { noteInterne?: string }).noteInterne, 'à garder');
  assert.equal(rolled.store.schemaVersion, 2);
  assert.ok(rolled.store.backups.some((row) => row.reason === 'pre-rollback'));
});

test('partenaire : tous les champs du compte, y compris inconnus, restent dans la projection', () => {
  const row = account({ id: 'a1', nom: 'Hôtel du Léman', contact_email: ' Ada@Bissabi.CH ', contact_tel: '079 123 45 67' });
  (row as Account & { noteInterne?: string }).noteInterne = 'cave';
  const view = accountToPartner(row);
  assert.equal(view.entityCode, 'bissabi_drinks_ba');
  assert.equal(view.sourceChannel, 'crm_pro');
  assert.deepEqual(view.roles, ['client_b2b']);
  assert.equal(view.emailNormalized, 'ada@bissabi.ch');
  assert.equal(view.phoneNormalized, '+41791234567');
  assert.equal(view.localAccount, row);
  assert.equal((view.localAccount as { noteInterne?: string }).noteInterne, 'cave');
  assert.equal(normalizeEmail('  '), null);
  assert.equal(normalizePhone('00 41 79 123 45 67'), '+41791234567');
  assert.equal(normalizePhone('12'), null);
});

test('doublons : e-mail ou téléphone, jamais de fusion implicite, rejet puis silence', () => {
  const left = account({ id: 'a', nom: 'Café A', contact_email: 'same@bissabi.ch', contact_tel: '0791112233' });
  const right = account({ id: 'b', nom: 'Café B', contact_email: 'SAME@bissabi.ch', contact_tel: '+41 79 111 22 33' });
  const other = account({ id: 'c', nom: 'Épicerie', contact_email: '', contact_tel: '' });
  const pairs = findDuplicatePairs([left, right, other]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].matchOn, 'email');
  assert.equal(pairs[0].alsoPhone, true);
  const store = emptyStore({ accounts: [left, right, other] });
  const rejected = rejectMerge(store, { winnerId: 'a', loserId: 'b', now: '2026-11-30T00:00:00.000Z', matchOn: 'email', matchValue: pairs[0].matchValue });
  assert.equal(rejected.ok, true);
  if (!rejected.ok) return;
  assert.equal(JSON.stringify(store.accounts), JSON.stringify(emptyStore({ accounts: [left, right, other] }).accounts));
  assert.deepEqual(openDuplicatePairs(store.accounts, [rejected.proposal]), []);
  assert.equal(findDuplicatePairs([left, { ...right, archivedAt: '2026-11-30T00:00:00.000Z' }]).length, 0);
});

test('fusion manuelle : pièces, notes et champs inconnus conservés, puis retour au snapshot', () => {
  const winner = account({ id: 'w', nom: 'Café Gardé', contact_email: 'same@bissabi.ch', notes: 'note gagnante', contact_tel: '' });
  const loser = account({ id: 'l', nom: 'Café Doublon', contact_email: 'same@bissabi.ch', notes: 'note perdante', contact_nom: 'Ada' });
  (loser as Account & { noteInterne?: string }).noteInterne = 'à garder';
  const inv = invoice({ id: 'fa-3', accountId: 'l', number: 'FA-2026-3' });
  const otherInv = invoice({ id: 'fa-4', accountId: 'w', number: 'FA-2026-0004', lines: [{ id: 'l2', description: 'Autre', qty: 1, unitPrice: 5 }] });
  const off = offer({ id: 'of-1', accountId: 'l', number: 'OF-2026-0002' });
  const cred = credit({ id: 'av-1', accountId: 'l', invoiceId: 'fa-3' });
  const exp = expense({ id: 'ex-1', supplier: 'Café Doublon', attachment: { name: 'recu.pdf', uri: 'data:application/pdf;base64,YQ==', persisted: true } });
  (exp as Expense & { blobInconnu?: string }).blobInconnu = 'ne-pas-jeter';
  const before = emptyStore({
    accounts: [winner, loser],
    invoices: [inv, otherInv],
    offers: [off],
    creditNotes: [cred],
    expenses: [exp],
  });
  const moneyBefore = before.invoices.map((row) => ({ id: row.id, lines: row.lines }));
  const approved = approveMerge(before, { winnerId: 'w', loserId: 'l', now: '2026-11-30T12:00:00.000Z', id: 'mrg_test', matchOn: 'email', matchValue: 'same@bissabi.ch' });
  assert.equal(approved.ok, true);
  if (!approved.ok) return;
  assert.equal(approved.store.accounts.length, 2);
  const kept = approved.store.accounts.find((row) => row.id === 'w');
  const archived = approved.store.accounts.find((row) => row.id === 'l');
  assert.ok(kept && archived);
  assert.equal(archived?.archivedAt, '2026-11-30T12:00:00.000Z');
  assert.equal(archived?.mergedInto, 'w');
  assert.equal((archived as { noteInterne?: string }).noteInterne, 'à garder');
  assert.match(kept?.notes ?? '', /note gagnante/);
  assert.match(kept?.notes ?? '', /note perdante/);
  assert.equal(kept?.contact_nom, 'Ada');
  assert.equal((kept as { noteInterne?: string }).noteInterne, 'à garder');
  const moved = approved.store.invoices.find((row) => row.id === 'fa-3');
  assert.equal(moved?.accountId, 'w');
  assert.equal(moved?.number, 'FA-2026-3');
  assert.equal(moved?.lines[0].unitPrice, 10.1);
  assert.equal(approved.store.invoices.find((row) => row.id === 'fa-4')?.number, 'FA-2026-0004');
  assert.equal(approved.store.offers[0].accountId, 'w');
  assert.equal(approved.store.offers[0].number, 'OF-2026-0002');
  assert.equal(approved.store.creditNotes[0].accountId, 'w');
  assert.equal(approved.store.creditNotes[0].number, 'AV-2026-0001');
  assert.equal(approved.store.expenses[0].accountId, 'w');
  assert.equal(approved.store.expenses[0].supplier, 'Café Doublon');
  assert.equal(approved.store.expenses[0].amountTTC, 18.5);
  assert.equal((approved.store.expenses[0] as { blobInconnu?: string }).blobInconnu, 'ne-pas-jeter');
  assert.equal(historicMoneyUntouched(moneyBefore, approved.store.invoices.map((row) => ({ id: row.id, lines: row.lines }))), true);
  assert.equal(totals(moved!.lines, moved!.vat).ht, totals(inv.lines, inv.vat).ht);
  assert.equal(approved.store.counters['FA-2026'], 4);
  assert.equal(approved.store.schemaVersion, 2);
  assert.equal(approved.proposal.snapshotBefore.invoices[0].number, 'FA-2026-3');
  assert.equal(approved.proposal.status, 'approved');

  const undone = rollbackMerge(approved.store, approved.proposal, '2026-11-30T13:00:00.000Z');
  assert.equal(undone.ok, true);
  if (!undone.ok) return;
  const backInv = undone.store.invoices.find((row) => row.id === 'fa-3');
  assert.equal(backInv?.accountId, 'l');
  assert.equal(backInv?.number, 'FA-2026-3');
  assert.equal(backInv?.lines[0].unitPrice, 10.1);
  assert.equal(undone.store.offers[0].accountId, 'l');
  assert.equal(undone.store.creditNotes[0].accountId, 'l');
  assert.equal(undone.store.expenses[0].accountId, undefined);
  assert.equal(undone.store.expenses[0].amountTTC, 18.5);
  const restoredLoser = undone.store.accounts.find((row) => row.id === 'l');
  assert.equal(restoredLoser?.archivedAt, undefined);
  assert.equal(restoredLoser?.notes, 'note perdante');
  assert.equal(undone.store.accounts.find((row) => row.id === 'w')?.notes, 'note gagnante');
  assert.equal(undone.proposal.status, 'reverted');
  assert.ok(undone.store.audit.some((event) => event.action === 'merge'));
  assert.ok(undone.store.audit.some((event) => event.action === 'rollback'));
  const again = rollbackMerge(undone.store, undone.proposal, '2026-11-30T14:00:00.000Z');
  assert.equal(again.ok, false);
});

test('hors ligne : CRUD local + file d’attente, pas d’envoi, pas de suppression distante', async () => {
  resetJournalForTests();
  const created = account({ id: 'a1', nom: 'Nouveau café', contact_email: 'nouveau@bissabi.ch' });
  const before = emptyStore();
  const after = emptyStore({ accounts: [created] });
  const ops = crudOps(before, after, '2026-11-30T00:00:00.000Z');
  assert.equal(ops.length, 1);
  assert.equal(ops[0].kind, 'upsert_partner');
  assert.equal(ops[0].status, 'pending');
  assert.equal((ops[0].payload.local_account as Account).nom, 'Nouveau café');
  const remote = createMemoryRemote();
  const offline = await syncOutbox(ops, remote, { online: false, configured: true });
  assert.equal(offline.ops[0].status, 'pending');
  assert.equal(offline.ops[0].attempts, 0);
  assert.equal(remote.pushes, 0);
  assert.equal(remote.pulls, 0);
  assert.equal(after.accounts[0].nom, 'Nouveau café');
  const unconfigured = await syncOutbox(ops, remote, { online: true, configured: false });
  assert.equal(unconfigured.ops[0].status, 'pending');
  assert.equal(remote.pushes, 0);

  const removed = emptyStore();
  const tombstone = crudOps(after, removed, '2026-11-30T01:00:00.000Z');
  assert.equal(tombstone[0].kind, 'upsert_partner');
  assert.equal(typeof tombstone[0].payload.archived_at, 'string');
  assert.notEqual(tombstone[0].kind, 'delete_partner');

  noteLocalChange(before, after, '2026-11-30T02:00:00.000Z');
  assert.equal(getJournal().outbox.length, 1);
  hydrateJournal({ outbox: [], proposals: [], activity: [], hmf: getJournal().hmf });
  assert.equal(getJournal().outbox.length, 1);
  resetJournalForTests();
});

test('synchro idempotente : même clé deux fois, conflit si le hash change, fusion non exécutée par la proposition', async () => {
  const remote = createMemoryRemote();
  const row = account({ id: 'a1', nom: 'Café Sync', contact_email: 'sync@bissabi.ch' });
  const ops = crudOps(emptyStore(), emptyStore({ accounts: [row] }), '2026-11-30T00:00:00.000Z');
  const first = await syncOutbox(ops, remote, { online: true, configured: true });
  assert.equal(first.ops[0].status, 'synced');
  assert.equal(remote.partners.size, 1);
  assert.equal(remote.pulls, 1);
  const replay = await syncOutbox([{ ...ops[0], status: 'pending' }], remote, { online: true, configured: true });
  assert.equal(replay.ops[0].status, 'synced');
  assert.equal(remote.partners.size, 1);
  assert.equal(remote.pushes, 2);
  const conflict = await syncOutbox([{ ...ops[0], status: 'pending', hash: 'autre' }], remote, { online: true, configured: true });
  assert.equal(conflict.ops[0].status, 'error');
  assert.match(conflict.ops[0].lastError ?? '', /conflict/);
  assert.equal((remote.partners.get('crm_pro:a1')?.display_name as string), 'Café Sync');

  const proposal = crudOps(emptyStore(), emptyStore(), '2026-11-30T00:00:00.000Z');
  assert.equal(proposal.length, 0);
  const mergeOp = {
    ...ops[0],
    id: 'mrg-sync-1',
    idempotencyKey: 'mrg-sync-1',
    kind: 'merge_proposal' as const,
    hash: 'hash-merge',
    payload: { local_id: 'mrg-1', winner_local_id: 'a1', loser_local_id: 'a2', status: 'approved', match_on: 'email', match_value: 'sync@bissabi.ch' },
  };
  const recorded = await syncOutbox([mergeOp], remote, { online: true, configured: true });
  assert.equal(recorded.ops[0].status, 'synced');
  assert.equal(remote.proposals.length, 1);
  assert.equal(remote.proposals[0].status, 'approved');
  assert.equal(remote.partners.get('crm_pro:a1')?.archived_at ?? null, null);
});

test('la migration SQL n’altère ni public ni bissabi_food', () => {
  const sql = readFileSync(join(root, 'supabase/migrations/20261130121500_bissabi_erp_phase1.sql'), 'utf8');
  assert.match(sql, /create schema if not exists bissabi_erp/);
  assert.match(sql, /never hard-deleted/);
  assert.match(sql, /find_duplicate_partners/);
  assert.match(sql, /approve_partner_merge/);
  assert.match(sql, /security_invoker = true/);
  assert.doesNotMatch(sql, /alter\s+table\s+public\./i);
  assert.doesNotMatch(sql, /alter\s+table\s+bissabi_food\./i);
  assert.doesNotMatch(sql, /drop\s+table/i);
  assert.doesNotMatch(sql, /drop\s+schema/i);
  assert.doesNotMatch(sql, /delete\s+from\s+public/i);
  assert.doesNotMatch(sql, /delete\s+from\s+bissabi_food/i);
  assert.doesNotMatch(sql, /truncate/i);
  assert.match(sql, /NON appliquée au projet live/);
});
