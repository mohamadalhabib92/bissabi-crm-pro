import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const sqlPath = join(dirname(fileURLToPath(import.meta.url)), '../supabase/migrations/20261130121500_bissabi_erp_phase1.sql');
const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

async function database(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key);
    create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create schema if not exists bissabi_food;
    create table bissabi_food.contacts (
      external_id text primary key,
      kind text not null,
      display_name text,
      email text,
      updated_at timestamptz not null default now(),
      roles text[] not null default '{}',
      constraint contacts_kind_chk check (kind = any (array['buyer','seller']))
    );
    create table bissabi_food.sellers (
      external_id text primary key,
      kind text not null default 'home',
      display_name text,
      updated_at timestamptz not null default now()
    );
    create table bissabi_food.orders (
      external_id text primary key,
      status text not null,
      currency text not null default 'CHF',
      buyer_external_id text,
      seller_external_id text,
      subtotal_cents integer not null default 0,
      commission_cents integer not null default 0,
      total_cents integer not null default 0,
      updated_at timestamptz not null default now(),
      constraint orders_status_chk check (status = any (array['paid','refunded']))
    );
    create table public.clients (
      id text primary key,
      owner_id uuid not null,
      name text not null,
      type text,
      stage text,
      contact_name text,
      email text,
      phone text,
      address text,
      postal_code text,
      city text,
      canton text,
      country text,
      notes text,
      source text,
      external_id text
    );
    insert into auth.users (id) values ('${OWNER}'), ('${OTHER}');
    insert into public.clients (id, owner_id, name, email, city, canton) values ('c1', '${OWNER}', 'Café du Lac', 'lac@bissabi.ch', 'Prilly', 'VD');
    insert into bissabi_food.contacts (external_id, kind, display_name, email, roles) values ('hmf-1', 'buyer', 'Awa', 'awa@example.ch', array['cook']);
    insert into bissabi_food.orders (external_id, status, total_cents, buyer_external_id) values ('ord-1', 'paid', 3600, 'hmf-1');
  `);
  const before = await db.query(`
    select table_schema, table_name, column_name, data_type
      from information_schema.columns
     where table_schema in ('public', 'bissabi_food')
       and table_name in ('clients', 'contacts', 'sellers', 'orders')
     order by 1, 2, 3
  `);
  const sql = readFileSync(sqlPath, 'utf8');
  await db.exec(sql);
  await db.exec(sql);
  const after = await db.query(`
    select table_schema, table_name, column_name, data_type
      from information_schema.columns
     where table_schema in ('public', 'bissabi_food')
       and table_name in ('clients', 'contacts', 'sellers', 'orders')
     order by 1, 2, 3
  `);
  assert.deepEqual(after.rows, before.rows);
  await db.exec(`
    create or replace function auth.uid() returns uuid language sql stable as $$ select '${OWNER}'::uuid $$;
    grant select on public.clients to authenticated;
    alter table public.clients enable row level security;
    drop policy if exists owner_all on public.clients;
    create policy owner_all on public.clients for all to authenticated
      using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
  `);
  return db;
}

async function q(db: PGlite, sql: string, params?: unknown[]) {
  const result = await db.query(sql, params);
  return result.rows as Record<string, any>[];
}

test('bissabi_erp : pas de fusion auto, rollback, idempotence, RLS, pont HMF en lecture', async () => {
  const db = await database();
  assert.equal((await q(db, `select has_table_privilege('authenticated', 'bissabi_food.contacts', 'select') as ok`))[0].ok, false);
  assert.equal((await q(db, `select has_table_privilege('authenticated', 'bissabi_erp.partners', 'delete') as ok`))[0].ok, false);
  assert.equal((await q(db, `select bissabi_erp.normalize_email(' Ada@Bissabi.CH ') as v`))[0].v, 'ada@bissabi.ch');
  assert.equal((await q(db, `select bissabi_erp.normalize_phone('079 123 45 67') as v`))[0].v, '+41791234567');

  const payload = (localId: string, name: string, mail: string) => JSON.stringify({
    local_id: localId,
    source_channel: 'crm_pro',
    entity_code: 'bissabi_drinks_ba',
    roles: ['client_b2b'],
    display_name: name,
    email: mail,
    phone: '079 123 45 67',
    local_account: { id: localId, nom: name, noteInterne: 'cave' },
    notes: 'note',
  });
  assert.equal((await q(db, `select bissabi_erp.accept_sync('k1', 'upsert_partner', 'h1', $1::jsonb) as r`, [payload('a', 'Café A', 'same@bissabi.ch')]))[0].r, 'applied');
  assert.equal((await q(db, `select bissabi_erp.accept_sync('k1', 'upsert_partner', 'h1', $1::jsonb) as r`, [payload('a', 'Café A', 'same@bissabi.ch')]))[0].r, 'duplicate');
  assert.equal((await q(db, `select count(*)::int as n from bissabi_erp.partners`))[0].n, 1);
  await assert.rejects(
    db.query(`select bissabi_erp.accept_sync('k1', 'upsert_partner', 'h2', $1::jsonb)`, [payload('a', 'Café A modifié', 'same@bissabi.ch')]),
    /idempotency conflict/,
  );
  const unchanged = (await q(db, `select display_name, local_account->>'noteInterne' as note from bissabi_erp.partners`))[0];
  assert.equal(unchanged.display_name, 'Café A');
  assert.equal(unchanged.note, 'cave');

  await q(db, `select bissabi_erp.accept_sync('k2', 'upsert_partner', 'h2', $1::jsonb)`, [payload('b', 'Café B', 'same@bissabi.ch')]);
  const proposalsBefore = (await q(db, `select count(*)::int as n from bissabi_erp.partner_merge_proposals`))[0].n;
  const dupes = await q(db, `select match_on, match_value from bissabi_erp.find_duplicate_partners('${OWNER}'::uuid)`);
  assert.ok(dupes.length >= 1);
  assert.equal((await q(db, `select count(*)::int as n from bissabi_erp.partner_merge_proposals`))[0].n, proposalsBefore);

  const ids = await q(db, `select local_id, id from bissabi_erp.partners order by local_id`);
  const idA = ids.find((item) => item.local_id === 'a')?.id as string;
  const idB = ids.find((item) => item.local_id === 'b')?.id as string;
  assert.ok(idA && idB);
  await db.query(
    `insert into bissabi_erp.partner_document_links (owner_id, partner_id, doc_kind, doc_id, payload)
     values ('${OWNER}', '${idB}', 'invoice', 'FA-2026-3', '{"number":"FA-2026-3","unitPrice":10.1}'::jsonb)`,
  );
  assert.equal((await q(db, `select bissabi_erp.accept_sync('m1', 'merge_proposal', 'hm', $1::jsonb) as r`, [JSON.stringify({ local_id: 'mrg-1', winner_local_id: 'a', loser_local_id: 'b', match_on: 'email', match_value: 'same@bissabi.ch', status: 'approved', snapshot_before: {} })]))[0].r, 'applied');
  assert.equal((await q(db, `select archived_at from bissabi_erp.partners where local_id = 'b'`))[0].archived_at, null);
  assert.equal((await q(db, `select partner_id from bissabi_erp.partner_document_links where doc_id = 'FA-2026-3'`))[0].partner_id, idB);

  const proposalId = (await q(db, `select id from bissabi_erp.partner_merge_proposals where local_id = 'mrg-1'`))[0].id;
  await db.exec(`update bissabi_erp.partner_merge_proposals set status = 'pending', approved_at = null, snapshot_before = '{}'::jsonb where local_id = 'mrg-1'`);
  assert.equal((await q(db, `select status from bissabi_erp.approve_partner_merge('${proposalId}'::uuid)`))[0].status, 'approved');
  assert.equal((await q(db, `select partner_id from bissabi_erp.partner_document_links where doc_id = 'FA-2026-3'`))[0].partner_id, idA);
  const archived = (await q(db, `select archived_at is not null as gone, merged_into from bissabi_erp.partners where id = '${idB}'`))[0];
  assert.equal(archived.gone, true);
  assert.equal(archived.merged_into, idA);
  assert.equal((await q(db, `select count(*)::int as n from bissabi_erp.partners`))[0].n, 2);
  assert.equal((await q(db, `select status from bissabi_erp.approve_partner_merge('${proposalId}'::uuid)`))[0].status, 'approved');
  assert.equal((await q(db, `select count(*)::int as n from bissabi_erp.partner_document_links`))[0].n, 1);

  await assert.rejects(db.exec(`delete from bissabi_erp.partners where id = '${idB}'`), /never hard-deleted/);
  await assert.rejects(db.exec(`delete from bissabi_erp.partner_document_links where doc_id = 'FA-2026-3'`), /never hard-deleted/);

  assert.equal((await q(db, `select status from bissabi_erp.revert_partner_merge('${proposalId}'::uuid)`))[0].status, 'reverted');
  assert.equal((await q(db, `select partner_id from bissabi_erp.partner_document_links where doc_id = 'FA-2026-3'`))[0].partner_id, idB);
  const loserBack = (await q(db, `select archived_at, merged_into from bissabi_erp.partners where id = '${idB}'`))[0];
  assert.equal(loserBack.archived_at, null);
  assert.equal(loserBack.merged_into, null);
  assert.equal((await q(db, `select status from bissabi_erp.revert_partner_merge('${proposalId}'::uuid)`))[0].status, 'reverted');

  assert.equal((await q(db, `select external_id, display_name from bissabi_erp.v_hmf_contacts`))[0].external_id, 'hmf-1');
  assert.equal((await q(db, `select total_cents from bissabi_erp.v_hmf_orders`))[0].total_cents, 3600);
  const crm = (await q(db, `select display_name, entity_code, source_channel from bissabi_erp.v_crm_clients`))[0];
  assert.equal(crm.display_name, 'Café du Lac');
  assert.equal(crm.entity_code, 'bissabi_drinks_ba');

  await db.exec('set role authenticated');
  assert.equal((await q(db, `select count(*)::int as n from bissabi_erp.partners`))[0].n, 2);
  await assert.rejects(
    db.exec(`insert into bissabi_erp.partners (owner_id, display_name, roles, source_channel, local_id) values ('${OTHER}', 'Intrus', array['client_b2b'], 'crm_pro', 'x')`),
    /row-level security|new row violates/,
  );
  await assert.rejects(db.exec(`delete from bissabi_erp.partners`), /permission denied|never hard-deleted/);
  await db.exec('reset role');
});
