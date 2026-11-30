-- =============================================================================
-- Bissabi ERP · Phase 1 · Partenaires unifiés (patron Odoo res.partner)
-- Cible : projet hub « bissabi-crm » (ref ppeovmfuhtidavdnrwxu, eu-central-2)
-- Schéma NEUF : bissabi_erp. Aucune écriture sur public.* ni bissabi_food.*.
-- Version de dépôt : NON appliquée au projet live. Ne pas lancer ce fichier
-- depuis l’app, le CI, ou un agent. Mohamed l’applique quand il le décide.
--
-- Décisions du 2026-11-30 :
--   * partenaires multi-rôles, jamais fusionnés automatiquement ;
--   * entity_code défaut bissabi_drinks_ba (Zikru, Bouclove, Lumawuf, Klaroviq
--     sont des fiches d’entité, pas encore des journaux) ;
--   * source_channel crm_pro | hmf | wix_bissabi | shopify_* ;
--   * archived_at : pas de DELETE sur un partenaire ;
--   * fusion manuelle, snapshot_before, statuts pending|approved|rejected|reverted.
-- Les vues pont sont security_invoker : elles n’ouvrent aucun droit nouveau
-- sur bissabi_food (aujourd’hui lisible seulement par postgres / service_role).
-- =============================================================================

create schema if not exists bissabi_erp;

revoke all on schema bissabi_erp from public;
grant usage on schema bissabi_erp to authenticated;
grant usage on schema bissabi_erp to service_role;

-- Les tables pont doivent déjà exister. On ne les crée pas, on ne les altère pas.
do $$ begin
  if to_regclass('public.clients') is null
     or to_regclass('bissabi_food.contacts') is null
     or to_regclass('bissabi_food.sellers') is null
     or to_regclass('bissabi_food.orders') is null then
    raise exception 'Phase 1 bissabi_erp : public.clients ou bissabi_food.contacts/sellers/orders absents. Migration annulée, rien n’est créé.';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Entités (journaux séparés : phases suivantes). Seed additif.
-- -----------------------------------------------------------------------------
create table if not exists bissabi_erp.entities (
  code text primary key,
  display_name text not null,
  created_at timestamptz not null default now()
);

insert into bissabi_erp.entities (code, display_name) values
  ('bissabi_drinks_ba', 'Bissabi Drinks - BA'),
  ('zikru', 'Zikru'),
  ('bouclove', 'Bouclove'),
  ('lumawuf', 'Lumawuf'),
  ('klaroviq', 'Klaroviq')
on conflict (code) do nothing;

-- -----------------------------------------------------------------------------
-- Normalisation e-mail / téléphone (même règles que src/lib/erp/normalize.ts)
-- -----------------------------------------------------------------------------
create or replace function bissabi_erp.normalize_email(raw text)
returns text
language sql
immutable
set search_path = bissabi_erp, public
as $$
  select nullif(lower(btrim(raw)), '');
$$;

create or replace function bissabi_erp.normalize_phone(raw text)
returns text
language plpgsql
immutable
set search_path = bissabi_erp, public
as $$
declare
  n text;
begin
  if raw is null then return null; end if;
  n := regexp_replace(raw, '[^0-9+]', '', 'g');
  if n is null or n = '' then return null; end if;
  if left(n, 2) = '00' then
    n := '+' || substr(n, 3);
  elsif left(n, 1) = '0' then
    n := '+41' || substr(n, 2);
  elsif left(n, 1) <> '+' then
    n := '+' || n;
  end if;
  if n !~ '^\+[1-9][0-9]{6,14}$' then return null; end if;
  return n;
end;
$$;

-- -----------------------------------------------------------------------------
-- Partenaires. DELETE interdit (trigger). L’archive passe par archived_at.
-- -----------------------------------------------------------------------------
create table if not exists bissabi_erp.partners (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete restrict,
  entity_code text not null default 'bissabi_drinks_ba' references bissabi_erp.entities (code),
  roles text[] not null,
  source_channel text not null,
  display_name text not null,
  email text,
  phone text,
  email_normalized text,
  phone_normalized text,
  external_refs jsonb not null default '{}'::jsonb,
  local_id text,
  local_account jsonb not null default '{}'::jsonb,
  notes text,
  archived_at timestamptz,
  merged_into uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint partners_roles_chk check (
    cardinality(roles) >= 1
    and roles <@ array['client_b2b', 'client_hmf', 'cook', 'caterer', 'courier', 'supplier']::text[]
  ),
  constraint partners_channel_chk check (
    source_channel in ('crm_pro', 'hmf', 'wix_bissabi')
    or source_channel like 'shopify\_%' escape '\'
  ),
  constraint partners_name_chk check (char_length(btrim(display_name)) > 0),
  constraint partners_not_self_merge check (merged_into is null or merged_into <> id)
);

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'partners_merged_into_fkey' and connamespace = 'bissabi_erp'::regnamespace
  ) then
    alter table bissabi_erp.partners
      add constraint partners_merged_into_fkey
      foreign key (merged_into) references bissabi_erp.partners (id) on delete restrict;
  end if;
end $$;

create unique index if not exists partners_local_uidx
  on bissabi_erp.partners (owner_id, source_channel, local_id)
  where local_id is not null;

create index if not exists partners_owner_idx on bissabi_erp.partners (owner_id);
create index if not exists partners_email_idx
  on bissabi_erp.partners (owner_id, email_normalized)
  where archived_at is null and email_normalized is not null;
create index if not exists partners_phone_idx
  on bissabi_erp.partners (owner_id, phone_normalized)
  where archived_at is null and phone_normalized is not null;

create or replace function bissabi_erp.touch_partner()
returns trigger
language plpgsql
set search_path = bissabi_erp, public
as $$
begin
  new.email_normalized := bissabi_erp.normalize_email(new.email);
  new.phone_normalized := bissabi_erp.normalize_phone(new.phone);
  if tg_op = 'UPDATE' then
    if new.owner_id is distinct from old.owner_id then
      raise exception 'owner_id is immutable' using errcode = '42501';
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_partners_touch on bissabi_erp.partners;
create trigger trg_partners_touch
  before insert or update on bissabi_erp.partners
  for each row execute function bissabi_erp.touch_partner();

create or replace function bissabi_erp.reject_partner_delete()
returns trigger
language plpgsql
set search_path = bissabi_erp, public
as $$
begin
  raise exception 'bissabi_erp.partners are archived, never hard-deleted' using errcode = '42501';
end;
$$;

drop trigger if exists trg_partners_no_delete on bissabi_erp.partners;
create trigger trg_partners_no_delete
  before delete on bissabi_erp.partners
  for each row execute function bissabi_erp.reject_partner_delete();

-- -----------------------------------------------------------------------------
-- Liens de pièces. La fusion change partner_id. Elle n’efface pas la pièce.
-- -----------------------------------------------------------------------------
create table if not exists bissabi_erp.partner_document_links (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete restrict,
  partner_id uuid not null references bissabi_erp.partners (id) on delete restrict,
  doc_kind text not null,
  doc_id text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint partner_links_kind_chk check (doc_kind in ('invoice', 'offer', 'credit_note', 'expense', 'order', 'note')),
  unique (owner_id, doc_kind, doc_id)
);

create index if not exists partner_links_owner_idx on bissabi_erp.partner_document_links (owner_id, partner_id);

create or replace function bissabi_erp.reject_link_delete()
returns trigger
language plpgsql
set search_path = bissabi_erp, public
as $$
begin
  raise exception 'partner documents are never hard-deleted' using errcode = '42501';
end;
$$;

drop trigger if exists trg_links_no_delete on bissabi_erp.partner_document_links;
create trigger trg_links_no_delete
  before delete on bissabi_erp.partner_document_links
  for each row execute function bissabi_erp.reject_link_delete();

-- -----------------------------------------------------------------------------
-- Propositions de fusion. Aucun trigger ne les approuve.
-- -----------------------------------------------------------------------------
create table if not exists bissabi_erp.partner_merge_proposals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete restrict,
  local_id text,
  entity_code text not null default 'bissabi_drinks_ba' references bissabi_erp.entities (code),
  winner_id uuid not null references bissabi_erp.partners (id) on delete restrict,
  loser_id uuid not null references bissabi_erp.partners (id) on delete restrict,
  match_on text not null,
  match_value text not null,
  status text not null default 'pending',
  snapshot_before jsonb not null default '{}'::jsonb,
  approved_by uuid references auth.users (id),
  approved_at timestamptz,
  rejected_at timestamptz,
  reverted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint merge_match_chk check (match_on in ('email', 'phone')),
  constraint merge_status_chk check (status in ('pending', 'approved', 'rejected', 'reverted')),
  constraint merge_distinct_chk check (winner_id <> loser_id)
);

create unique index if not exists merge_local_uidx
  on bissabi_erp.partner_merge_proposals (owner_id, local_id)
  where local_id is not null;

create index if not exists merge_owner_status_idx
  on bissabi_erp.partner_merge_proposals (owner_id, status);

create or replace function bissabi_erp.reject_merge_delete()
returns trigger
language plpgsql
set search_path = bissabi_erp, public
as $$
begin
  raise exception 'merge proposals are kept for rollback' using errcode = '42501';
end;
$$;

drop trigger if exists trg_merge_no_delete on bissabi_erp.partner_merge_proposals;
create trigger trg_merge_no_delete
  before delete on bissabi_erp.partner_merge_proposals
  for each row execute function bissabi_erp.reject_merge_delete();

create or replace function bissabi_erp.touch_merge()
returns trigger
language plpgsql
set search_path = bissabi_erp, public
as $$
begin
  if tg_op = 'UPDATE' then
    if new.owner_id is distinct from old.owner_id then
      raise exception 'owner_id is immutable' using errcode = '42501';
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_merge_touch on bissabi_erp.partner_merge_proposals;
create trigger trg_merge_touch
  before update on bissabi_erp.partner_merge_proposals
  for each row execute function bissabi_erp.touch_merge();

-- -----------------------------------------------------------------------------
-- Journal (Chatter). Append-only : qui (owner | assistant), quoi, quand.
-- -----------------------------------------------------------------------------
create table if not exists bissabi_erp.activity_log (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete restrict,
  actor text not null,
  action text not null,
  entity_ref text not null,
  summary text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint activity_actor_chk check (actor in ('owner', 'assistant'))
);

create index if not exists activity_owner_created_idx
  on bissabi_erp.activity_log (owner_id, created_at desc);

create or replace function bissabi_erp.reject_activity_change()
returns trigger
language plpgsql
set search_path = bissabi_erp, public
as $$
begin
  raise exception 'activity_log is append-only' using errcode = '42501';
end;
$$;

drop trigger if exists trg_activity_no_update on bissabi_erp.activity_log;
create trigger trg_activity_no_update
  before update or delete on bissabi_erp.activity_log
  for each row execute function bissabi_erp.reject_activity_change();

-- -----------------------------------------------------------------------------
-- Reçus de synchro. Même clé + même hash = no-op. Hash différent = conflit.
-- -----------------------------------------------------------------------------
create table if not exists bissabi_erp.sync_receipts (
  owner_id uuid not null references auth.users (id) on delete restrict,
  idempotency_key text not null,
  kind text not null,
  payload_hash text not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, idempotency_key)
);

create index if not exists sync_receipts_owner_idx on bissabi_erp.sync_receipts (owner_id, created_at desc);

create or replace function bissabi_erp.reject_receipt_change()
returns trigger
language plpgsql
set search_path = bissabi_erp, public
as $$
begin
  raise exception 'sync receipts are immutable' using errcode = '42501';
end;
$$;

drop trigger if exists trg_receipts_no_change on bissabi_erp.sync_receipts;
create trigger trg_receipts_no_change
  before update or delete on bissabi_erp.sync_receipts
  for each row execute function bissabi_erp.reject_receipt_change();

-- -----------------------------------------------------------------------------
-- Détection : lecture seule. N’insère aucune proposition.
-- -----------------------------------------------------------------------------
create or replace function bissabi_erp.find_duplicate_partners(p_owner uuid)
returns table (match_on text, match_value text, left_id uuid, right_id uuid)
language sql
stable
security invoker
set search_path = bissabi_erp, public
as $$
  select 'email'::text, a.email_normalized, a.id, b.id
    from bissabi_erp.partners a
    join bissabi_erp.partners b
      on a.owner_id = b.owner_id
     and a.id < b.id
     and a.email_normalized = b.email_normalized
   where a.owner_id = p_owner
     and a.archived_at is null
     and b.archived_at is null
     and a.email_normalized is not null
  union all
  select 'phone'::text, a.phone_normalized, a.id, b.id
    from bissabi_erp.partners a
    join bissabi_erp.partners b
      on a.owner_id = b.owner_id
     and a.id < b.id
     and a.phone_normalized = b.phone_normalized
   where a.owner_id = p_owner
     and a.archived_at is null
     and b.archived_at is null
     and a.phone_normalized is not null;
$$;

-- -----------------------------------------------------------------------------
-- Upsert partenaire. Non accordé à authenticated : seul accept_sync l’appelle.
-- -----------------------------------------------------------------------------
create or replace function bissabi_erp.upsert_partner_payload(p_owner uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = bissabi_erp, public
as $$
declare
  lid text := nullif(p->>'local_id', '');
  channel text := coalesce(nullif(p->>'source_channel', ''), 'crm_pro');
  existing uuid;
  next_roles text[];
begin
  if (select auth.uid()) is distinct from p_owner then
    raise exception 'owner mismatch' using errcode = '42501';
  end if;
  if lid is null then
    raise exception 'local_id required';
  end if;
  select coalesce(array_agg(value), array['client_b2b']::text[])
    into next_roles
    from jsonb_array_elements_text(coalesce(p->'roles', '["client_b2b"]'::jsonb));
  select id into existing
    from bissabi_erp.partners
   where owner_id = p_owner and source_channel = channel and local_id = lid;
  if existing is null then
    insert into bissabi_erp.partners (
      owner_id, entity_code, roles, source_channel, display_name, email, phone,
      external_refs, local_id, local_account, notes, archived_at
    ) values (
      p_owner,
      coalesce(nullif(p->>'entity_code', ''), 'bissabi_drinks_ba'),
      next_roles,
      channel,
      coalesce(nullif(p->>'display_name', ''), 'Sans nom'),
      nullif(p->>'email', ''),
      nullif(p->>'phone', ''),
      coalesce(p->'external_refs', '{}'::jsonb),
      lid,
      coalesce(p->'local_account', '{}'::jsonb),
      p->>'notes',
      nullif(p->>'archived_at', '')::timestamptz
    ) returning id into existing;
    return existing;
  end if;
  update bissabi_erp.partners set
    entity_code = coalesce(nullif(p->>'entity_code', ''), entity_code),
    roles = next_roles,
    display_name = coalesce(nullif(p->>'display_name', ''), display_name),
    email = case when p ? 'email' then nullif(p->>'email', '') else email end,
    phone = case when p ? 'phone' then nullif(p->>'phone', '') else phone end,
    external_refs = coalesce(p->'external_refs', external_refs),
    local_account = coalesce(p->'local_account', local_account),
    notes = case when p ? 'notes' then p->>'notes' else notes end,
    archived_at = case when p ? 'archived_at' then nullif(p->>'archived_at', '')::timestamptz else archived_at end
  where id = existing and owner_id = p_owner;
  return existing;
end;
$$;

-- Enregistre une décision déjà prise sur l’appareil. Ne déplace aucun lien,
-- n’archive aucun partenaire. L’approbation explicite est approve_partner_merge.
create or replace function bissabi_erp.record_merge_proposal(p_owner uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = bissabi_erp, public
as $$
declare
  winner uuid;
  loser uuid;
  existing uuid;
  lid text := nullif(p->>'local_id', '');
  st text := coalesce(nullif(p->>'status', ''), 'pending');
begin
  if (select auth.uid()) is distinct from p_owner then
    raise exception 'owner mismatch' using errcode = '42501';
  end if;
  if st not in ('pending', 'approved', 'rejected', 'reverted') then
    raise exception 'invalid merge status';
  end if;
  select id into winner from bissabi_erp.partners
   where owner_id = p_owner and source_channel = 'crm_pro' and local_id = p->>'winner_local_id';
  select id into loser from bissabi_erp.partners
   where owner_id = p_owner and source_channel = 'crm_pro' and local_id = p->>'loser_local_id';
  if winner is null or loser is null then
    raise exception 'partner not on server yet';
  end if;
  if lid is not null then
    select id into existing from bissabi_erp.partner_merge_proposals
     where owner_id = p_owner and local_id = lid;
  end if;
  if existing is null then
    insert into bissabi_erp.partner_merge_proposals (
      owner_id, local_id, entity_code, winner_id, loser_id, match_on, match_value, status, snapshot_before,
      approved_at, rejected_at, reverted_at
    ) values (
      p_owner,
      lid,
      coalesce(nullif(p->>'entity_code', ''), 'bissabi_drinks_ba'),
      winner,
      loser,
      p->>'match_on',
      coalesce(p->>'match_value', ''),
      st,
      coalesce(p->'snapshot_before', '{}'::jsonb),
      case when st = 'approved' then now() else null end,
      case when st = 'rejected' then now() else null end,
      case when st = 'reverted' then now() else null end
    ) returning id into existing;
  else
    update bissabi_erp.partner_merge_proposals set
      status = st,
      snapshot_before = coalesce(p->'snapshot_before', snapshot_before),
      approved_at = case when st = 'approved' then coalesce(approved_at, now()) else approved_at end,
      rejected_at = case when st = 'rejected' then coalesce(rejected_at, now()) else rejected_at end,
      reverted_at = case when st = 'reverted' then coalesce(reverted_at, now()) else reverted_at end
    where id = existing and owner_id = p_owner;
  end if;
  return existing;
end;
$$;

create or replace function bissabi_erp.accept_sync(p_key text, p_kind text, p_hash text, p_payload jsonb)
returns text
language plpgsql
security definer
set search_path = bissabi_erp, public
as $$
declare
  uid uuid := (select auth.uid());
  existing text;
begin
  if uid is null then
    raise exception 'auth required' using errcode = '42501';
  end if;
  if p_key is null or btrim(p_key) = '' or p_hash is null or btrim(p_hash) = '' then
    raise exception 'idempotency key and hash required';
  end if;
  select payload_hash into existing
    from bissabi_erp.sync_receipts
   where owner_id = uid and idempotency_key = p_key;
  if existing is not null then
    if existing = p_hash then
      return 'duplicate';
    end if;
    raise exception 'idempotency conflict' using errcode = '23505';
  end if;
  if p_kind = 'upsert_partner' then
    perform bissabi_erp.upsert_partner_payload(uid, coalesce(p_payload, '{}'::jsonb));
  elsif p_kind = 'activity' then
    insert into bissabi_erp.activity_log (owner_id, actor, action, entity_ref, summary, payload)
    values (
      uid,
      coalesce(nullif(p_payload->>'actor', ''), 'owner'),
      coalesce(nullif(p_payload->>'action', ''), 'local_change'),
      coalesce(nullif(p_payload->>'entity_ref', ''), 'unknown'),
      coalesce(nullif(p_payload->>'summary', ''), 'Changement local'),
      coalesce(p_payload, '{}'::jsonb)
    );
  elsif p_kind = 'merge_proposal' then
    -- Trace de la décision. Ne déplace pas les pièces et n’archive pas.
    perform bissabi_erp.record_merge_proposal(uid, coalesce(p_payload, '{}'::jsonb));
  else
    raise exception 'unknown sync kind';
  end if;
  insert into bissabi_erp.sync_receipts (owner_id, idempotency_key, kind, payload_hash)
  values (uid, p_key, p_kind, p_hash);
  return 'applied';
end;
$$;

-- -----------------------------------------------------------------------------
-- Approbation explicite. Deuxième appel : no-op (déjà approved).
-- -----------------------------------------------------------------------------
create or replace function bissabi_erp.capture_merge_snapshot(p_proposal uuid)
returns jsonb
language sql
stable
security invoker
set search_path = bissabi_erp, public
as $$
  select jsonb_build_object(
    'winner', to_jsonb(w),
    'loser', to_jsonb(l),
    'links', coalesce((
      select jsonb_agg(to_jsonb(link))
        from bissabi_erp.partner_document_links link
       where link.owner_id = pr.owner_id
         and link.partner_id in (pr.winner_id, pr.loser_id)
    ), '[]'::jsonb)
  )
  from bissabi_erp.partner_merge_proposals pr
  join bissabi_erp.partners w on w.id = pr.winner_id
  join bissabi_erp.partners l on l.id = pr.loser_id
  where pr.id = p_proposal;
$$;

create or replace function bissabi_erp.approve_partner_merge(p_proposal uuid)
returns bissabi_erp.partner_merge_proposals
language plpgsql
security invoker
set search_path = bissabi_erp, public
as $$
declare
  rec bissabi_erp.partner_merge_proposals;
  snap jsonb;
begin
  select * into rec from bissabi_erp.partner_merge_proposals where id = p_proposal for update;
  if rec.id is null then
    raise exception 'merge proposal not found';
  end if;
  if (select auth.uid()) is distinct from rec.owner_id then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if rec.status = 'approved' then
    return rec;
  end if;
  if rec.status <> 'pending' then
    raise exception 'only a pending proposal can be approved';
  end if;
  if rec.snapshot_before is null or rec.snapshot_before = '{}'::jsonb then
    snap := bissabi_erp.capture_merge_snapshot(rec.id);
  else
    snap := rec.snapshot_before;
  end if;
  update bissabi_erp.partner_document_links
     set partner_id = rec.winner_id
   where owner_id = rec.owner_id and partner_id = rec.loser_id;
  update bissabi_erp.partners
     set archived_at = coalesce(archived_at, now()),
         merged_into = rec.winner_id
   where id = rec.loser_id and owner_id = rec.owner_id;
  update bissabi_erp.partner_merge_proposals
     set status = 'approved',
         snapshot_before = snap,
         approved_by = (select auth.uid()),
         approved_at = now()
   where id = rec.id
   returning * into rec;
  insert into bissabi_erp.activity_log (owner_id, actor, action, entity_ref, summary, payload)
  values (
    rec.owner_id, 'owner', 'merge_approved', 'merge:' || rec.id::text,
    'Fusion approuvée manuellement', jsonb_build_object('proposal_id', rec.id)
  );
  return rec;
end;
$$;

create or replace function bissabi_erp.restore_partner_from_snapshot(p_owner uuid, snap jsonb)
returns void
language plpgsql
security invoker
set search_path = bissabi_erp, public
as $$
declare
  next_roles text[];
begin
  if snap is null or snap = 'null'::jsonb then
    return;
  end if;
  select coalesce(array_agg(value), array['client_b2b']::text[])
    into next_roles
    from jsonb_array_elements_text(coalesce(snap->'roles', '["client_b2b"]'::jsonb));
  update bissabi_erp.partners set
    display_name = coalesce(nullif(snap->>'display_name', ''), display_name),
    email = nullif(snap->>'email', ''),
    phone = nullif(snap->>'phone', ''),
    roles = next_roles,
    notes = snap->>'notes',
    external_refs = coalesce(snap->'external_refs', '{}'::jsonb),
    local_account = coalesce(snap->'local_account', '{}'::jsonb),
    archived_at = nullif(snap->>'archived_at', '')::timestamptz,
    merged_into = nullif(snap->>'merged_into', '')::uuid
  where id = (snap->>'id')::uuid and owner_id = p_owner;
end;
$$;

create or replace function bissabi_erp.revert_partner_merge(p_proposal uuid)
returns bissabi_erp.partner_merge_proposals
language plpgsql
security invoker
set search_path = bissabi_erp, public
as $$
declare
  rec bissabi_erp.partner_merge_proposals;
begin
  select * into rec from bissabi_erp.partner_merge_proposals where id = p_proposal for update;
  if rec.id is null then
    raise exception 'merge proposal not found';
  end if;
  if (select auth.uid()) is distinct from rec.owner_id then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if rec.status = 'reverted' then
    return rec;
  end if;
  if rec.status <> 'approved' then
    raise exception 'only an approved merge can be reverted';
  end if;
  if rec.snapshot_before is null or rec.snapshot_before = '{}'::jsonb then
    raise exception 'snapshot_before missing; revert refused';
  end if;
  perform bissabi_erp.restore_partner_from_snapshot(rec.owner_id, rec.snapshot_before->'winner');
  perform bissabi_erp.restore_partner_from_snapshot(rec.owner_id, rec.snapshot_before->'loser');
  update bissabi_erp.partner_document_links as link_row
     set partner_id = (elem->>'partner_id')::uuid
    from jsonb_array_elements(coalesce(rec.snapshot_before->'links', '[]'::jsonb)) as elem
   where link_row.id = (elem->>'id')::uuid
     and link_row.owner_id = rec.owner_id;
  update bissabi_erp.partner_merge_proposals
     set status = 'reverted', reverted_at = now()
   where id = rec.id
   returning * into rec;
  insert into bissabi_erp.activity_log (owner_id, actor, action, entity_ref, summary, payload)
  values (
    rec.owner_id, 'owner', 'merge_reverted', 'merge:' || rec.id::text,
    'Fusion annulée, snapshot restauré', jsonb_build_object('proposal_id', rec.id)
  );
  return rec;
end;
$$;

-- -----------------------------------------------------------------------------
-- Vues pont. security_invoker : aucun contournement de RLS, aucun GRANT
-- sur public ni bissabi_food.
-- -----------------------------------------------------------------------------
create or replace view bissabi_erp.v_crm_clients
with (security_invoker = true) as
select
  c.id,
  c.owner_id,
  'bissabi_drinks_ba'::text as entity_code,
  'crm_pro'::text as source_channel,
  c.name as display_name,
  c.email,
  c.phone,
  c.type,
  c.stage,
  c.contact_name,
  c.address,
  c.postal_code,
  c.city,
  c.canton,
  c.country,
  c.notes,
  c.source,
  c.external_id
from public.clients c;

create or replace view bissabi_erp.v_hmf_contacts
with (security_invoker = true) as
select external_id, kind, display_name, email, roles, updated_at
from bissabi_food.contacts;

create or replace view bissabi_erp.v_hmf_sellers
with (security_invoker = true) as
select external_id, kind, display_name, updated_at
from bissabi_food.sellers;

create or replace view bissabi_erp.v_hmf_orders
with (security_invoker = true) as
select
  external_id, status, currency, buyer_external_id, seller_external_id,
  subtotal_cents, commission_cents, total_cents, updated_at
from bissabi_food.orders;

comment on view bissabi_erp.v_hmf_contacts is
  'Lecture seule du pont HMF. security_invoker : authenticated n’a pas de GRANT sur bissabi_food.';
comment on view bissabi_erp.v_hmf_orders is
  'Commandes HMF en lecture seule. Ne pas écrire dans bissabi_food depuis CRM Pro.';

-- -----------------------------------------------------------------------------
-- RLS stricte. Pas de policy DELETE. auth.uid() évalué une fois.
-- -----------------------------------------------------------------------------
alter table bissabi_erp.entities enable row level security;
alter table bissabi_erp.partners enable row level security;
alter table bissabi_erp.partner_document_links enable row level security;
alter table bissabi_erp.partner_merge_proposals enable row level security;
alter table bissabi_erp.activity_log enable row level security;
alter table bissabi_erp.sync_receipts enable row level security;

alter table bissabi_erp.entities force row level security;
alter table bissabi_erp.partners force row level security;
alter table bissabi_erp.partner_document_links force row level security;
alter table bissabi_erp.partner_merge_proposals force row level security;
alter table bissabi_erp.activity_log force row level security;
alter table bissabi_erp.sync_receipts force row level security;

drop policy if exists entities_read on bissabi_erp.entities;
create policy entities_read on bissabi_erp.entities
  for select to authenticated
  using (true);

drop policy if exists partners_select on bissabi_erp.partners;
create policy partners_select on bissabi_erp.partners
  for select to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists partners_insert on bissabi_erp.partners;
create policy partners_insert on bissabi_erp.partners
  for insert to authenticated
  with check ((select auth.uid()) = owner_id);

drop policy if exists partners_update on bissabi_erp.partners;
create policy partners_update on bissabi_erp.partners
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

drop policy if exists links_select on bissabi_erp.partner_document_links;
create policy links_select on bissabi_erp.partner_document_links
  for select to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists links_insert on bissabi_erp.partner_document_links;
create policy links_insert on bissabi_erp.partner_document_links
  for insert to authenticated
  with check ((select auth.uid()) = owner_id);

drop policy if exists links_update on bissabi_erp.partner_document_links;
create policy links_update on bissabi_erp.partner_document_links
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

drop policy if exists merge_select on bissabi_erp.partner_merge_proposals;
create policy merge_select on bissabi_erp.partner_merge_proposals
  for select to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists merge_insert on bissabi_erp.partner_merge_proposals;
create policy merge_insert on bissabi_erp.partner_merge_proposals
  for insert to authenticated
  with check ((select auth.uid()) = owner_id);

drop policy if exists merge_update on bissabi_erp.partner_merge_proposals;
create policy merge_update on bissabi_erp.partner_merge_proposals
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

drop policy if exists activity_select on bissabi_erp.activity_log;
create policy activity_select on bissabi_erp.activity_log
  for select to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists activity_insert on bissabi_erp.activity_log;
create policy activity_insert on bissabi_erp.activity_log
  for insert to authenticated
  with check ((select auth.uid()) = owner_id);

drop policy if exists receipts_select on bissabi_erp.sync_receipts;
create policy receipts_select on bissabi_erp.sync_receipts
  for select to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists receipts_insert on bissabi_erp.sync_receipts;
create policy receipts_insert on bissabi_erp.sync_receipts
  for insert to authenticated
  with check ((select auth.uid()) = owner_id);

-- -----------------------------------------------------------------------------
-- Droits minimaux. Le droit DELETE n’est pas accordé.
-- -----------------------------------------------------------------------------
revoke all on all tables in schema bissabi_erp from public, anon;
grant select on bissabi_erp.entities to authenticated;
grant select, insert, update on
  bissabi_erp.partners,
  bissabi_erp.partner_document_links,
  bissabi_erp.partner_merge_proposals
  to authenticated;
grant select, insert on bissabi_erp.activity_log, bissabi_erp.sync_receipts to authenticated;
grant select on
  bissabi_erp.v_crm_clients,
  bissabi_erp.v_hmf_contacts,
  bissabi_erp.v_hmf_sellers,
  bissabi_erp.v_hmf_orders
  to authenticated;

grant select, insert, update on all tables in schema bissabi_erp to service_role;
grant select on
  bissabi_erp.v_crm_clients,
  bissabi_erp.v_hmf_contacts,
  bissabi_erp.v_hmf_sellers,
  bissabi_erp.v_hmf_orders
  to service_role;

revoke all on function bissabi_erp.upsert_partner_payload(uuid, jsonb) from public, anon, authenticated;
revoke all on function bissabi_erp.record_merge_proposal(uuid, jsonb) from public, anon, authenticated;
revoke all on function bissabi_erp.restore_partner_from_snapshot(uuid, jsonb) from public, anon;
revoke all on function bissabi_erp.accept_sync(text, text, text, jsonb) from public, anon;
revoke all on function bissabi_erp.approve_partner_merge(uuid) from public, anon;
revoke all on function bissabi_erp.revert_partner_merge(uuid) from public, anon;
revoke all on function bissabi_erp.find_duplicate_partners(uuid) from public, anon;
revoke all on function bissabi_erp.capture_merge_snapshot(uuid) from public, anon;

grant execute on function bissabi_erp.accept_sync(text, text, text, jsonb) to authenticated, service_role;
grant execute on function bissabi_erp.approve_partner_merge(uuid) to authenticated, service_role;
grant execute on function bissabi_erp.revert_partner_merge(uuid) to authenticated, service_role;
grant execute on function bissabi_erp.find_duplicate_partners(uuid) to authenticated, service_role;
grant execute on function bissabi_erp.capture_merge_snapshot(uuid) to authenticated, service_role;
grant execute on function bissabi_erp.restore_partner_from_snapshot(uuid, jsonb) to authenticated, service_role;
grant execute on function bissabi_erp.upsert_partner_payload(uuid, jsonb) to service_role;
grant execute on function bissabi_erp.record_merge_proposal(uuid, jsonb) to service_role;
grant execute on function bissabi_erp.normalize_email(text) to authenticated, service_role;
grant execute on function bissabi_erp.normalize_phone(text) to authenticated, service_role;
