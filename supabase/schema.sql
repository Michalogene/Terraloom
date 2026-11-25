-- =====================================================================================
-- TERRALOOM — schéma Supabase complet
-- À exécuter une fois dans l'éditeur SQL d'un projet Supabase (rejouable sans danger).
--
-- FICHIER GELÉ (ARCHITECTURE.md §9) : miroir exact de packages/contracts/src/tasks.ts.
--
-- Principes :
--   * Aucune clé d'IA, nulle part. Le calcul IA et Blender se fait chez les contributeurs.
--   * Les clients ne peuvent QUE lire. Toute écriture du protocole de tâches passe par
--     4 RPC `security definer` : claim_task, heartbeat_task, release_task, submit_task.
--   * Attribution sans doublon : SELECT ... FOR UPDATE SKIP LOCKED.
--   * Croissance infinie : quand la file se vide, la base crée elle-même une méta-tâche
--     dont le résultat (validé par des pairs) devient de nouvelles tâches.
--   * Filtrage automatique : porte structurelle (G0) + quorum de revues par des pairs
--     indépendants (G2/G3) + réputation.
-- =====================================================================================

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

create schema if not exists app_private;
revoke all on schema app_private from public;

-- -------------------------------------------------------------------------------------
-- 1. TYPES
-- -------------------------------------------------------------------------------------
do $$ begin create type public.task_status as enum ('queued','leased','submitted','accepted','rejected','dead');
exception when duplicate_object then null; end $$;
do $$ begin create type public.submission_status as enum ('in_review','accepted','rejected');
exception when duplicate_object then null; end $$;
do $$ begin create type public.review_verdict as enum ('accept','reject');
exception when duplicate_object then null; end $$;
do $$ begin create type public.catalog_kind as enum ('asset','material','generator','biome_rule','style_kit','lighting_preset');
exception when duplicate_object then null; end $$;
do $$ begin create type public.catalog_status as enum ('candidate','published','deprecated');
exception when duplicate_object then null; end $$;

-- -------------------------------------------------------------------------------------
-- 2. TABLES
-- -------------------------------------------------------------------------------------

-- Profil public d'un contributeur (créé automatiquement à l'inscription).
create table if not exists public.profiles (
  id             uuid primary key references auth.users (id) on delete cascade,
  handle         text not null unique check (handle ~ '^[a-z0-9][a-z0-9_-]{1,38}$'),
  avatar_url     text,
  trust_level    smallint not null default 0 check (trust_level between 0 and 3),
  reputation     integer not null default 0,
  accepted_count integer not null default 0,
  rejected_count integer not null default 0,
  review_count   integer not null default 0,
  created_at     timestamptz not null default now()
);

-- Paramètres réglables sans migration.
create table if not exists public.app_config (
  key   text primary key,
  value jsonb not null
);

-- Registre des types de micro-tâches.
create table if not exists public.task_types (
  id              text primary key,
  title           text not null,
  description     text not null default '',
  kind            text not null check (kind in ('generate','review','meta')),
  capabilities    text[] not null default '{}',
  produces_kind   public.catalog_kind,
  review_type_id  text references public.task_types (id),
  verify_type_id  text references public.task_types (id),
  review_quorum   integer not null default 0 check (review_quorum >= 0),
  min_trust_level smallint not null default 0,
  lease_seconds   integer not null default 900 check (lease_seconds > 0),
  max_attempts    integer not null default 3 check (max_attempts > 0),
  reward_points   integer not null default 0,
  enabled         boolean not null default true,
  instructions    text not null default ''
);

-- Vocabulaire extensible par la communauté (méta-tâche meta.taxonomy_expand).
create table if not exists public.taxonomy_terms (
  dimension   text not null check (dimension in ('category','biome','style','pbr_class','settlement_kind')),
  slug        text not null check (slug ~ '^[a-z0-9]+([._-][a-z0-9]+)*$'),
  title       text not null,
  description text not null default '',
  status      text not null default 'active' check (status in ('active','proposed')),
  created_at  timestamptz not null default now(),
  primary key (dimension, slug)
);

-- La file de micro-tâches.
create table if not exists public.tasks (
  id                    uuid primary key default gen_random_uuid(),
  type_id               text not null references public.task_types (id),
  status                public.task_status not null default 'queued',
  title                 text not null check (length(title) between 4 and 200),
  priority              integer not null default 100,
  payload               jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  dedupe_key            text unique,
  parent_task_id        uuid references public.tasks (id) on delete set null,
  origin                text not null default 'seed' check (origin in ('seed','meta','review','system')),
  depth                 integer not null default 0 check (depth >= 0),
  required_capabilities text[] not null default '{}',
  attempts              integer not null default 0,
  max_attempts          integer not null default 3,
  lease_owner           uuid references public.profiles (id) on delete set null,
  lease_expires_at      timestamptz,
  target_submission_id  uuid,
  created_by            uuid references public.profiles (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  completed_at          timestamptz
);

create table if not exists public.submissions (
  id             uuid primary key default gen_random_uuid(),
  task_id        uuid not null references public.tasks (id) on delete cascade,
  contributor_id uuid not null references public.profiles (id) on delete cascade,
  status         public.submission_status not null default 'in_review',
  result         jsonb not null check (jsonb_typeof(result) = 'object'),
  artifacts      jsonb not null default '[]'::jsonb check (jsonb_typeof(artifacts) = 'array'),
  client_report  jsonb,
  model_info     jsonb,
  accept_votes   integer not null default 0,
  reject_votes   integer not null default 0,
  quorum         integer not null default 0,
  created_at     timestamptz not null default now(),
  decided_at     timestamptz,
  unique (task_id, contributor_id)
);

do $$ begin
  alter table public.tasks add constraint tasks_target_submission_fk
    foreign key (target_submission_id) references public.submissions (id) on delete cascade;
exception when duplicate_object then null; end $$;

create table if not exists public.reviews (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions (id) on delete cascade,
  task_id       uuid not null references public.tasks (id) on delete cascade,
  reviewer_id   uuid not null references public.profiles (id) on delete cascade,
  verdict       public.review_verdict not null,
  scores        jsonb not null default '{}'::jsonb,
  notes         text,
  created_at    timestamptz not null default now(),
  unique (submission_id, reviewer_id)
);

-- Le catalogue : une seule table pour tous les genres d'entrées (croissance sans migration).
create table if not exists public.catalog_items (
  id                   uuid primary key default gen_random_uuid(),
  kind                 public.catalog_kind not null,
  slug                 text not null check (slug ~ '^[a-z0-9]+([._-][a-z0-9]+)*$'),
  version              integer not null default 1 check (version > 0),
  status               public.catalog_status not null default 'candidate',
  title                text not null,
  category             text,
  tags                 text[] not null default '{}',
  biomes               text[] not null default '{}',
  data                 jsonb not null check (jsonb_typeof(data) = 'object'),
  content_hash         text,
  source_submission_id uuid references public.submissions (id) on delete set null,
  author_id            uuid references public.profiles (id) on delete set null,
  quality_score        real not null default 0,
  usage_count          integer not null default 0,
  created_at           timestamptz not null default now(),
  published_at         timestamptz,
  unique (kind, slug, version)
);

-- Maps partagées. Seul le blueprint est stocké (quelques Ko) : le monde se recalcule à l'identique.
create table if not exists public.maps (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title           text not null check (length(title) between 1 and 120),
  description     text not null default '',
  blueprint       jsonb not null check (jsonb_typeof(blueprint) = 'object' and pg_column_size(blueprint) < 262144),
  seed            bigint not null default 0,
  catalog_version text not null default '',
  thumbnail_url   text,
  is_public       boolean not null default false,
  likes           integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.map_likes (
  map_id     uuid not null references public.maps (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (map_id, user_id)
);

-- Journal des contributions (classements, transparence).
create table if not exists public.contribution_events (
  id             bigint generated always as identity primary key,
  contributor_id uuid not null references public.profiles (id) on delete cascade,
  kind           text not null check (kind in ('accepted','rejected','review')),
  task_id        uuid references public.tasks (id) on delete set null,
  submission_id  uuid references public.submissions (id) on delete set null,
  points         integer not null default 0,
  created_at     timestamptz not null default now()
);

-- -------------------------------------------------------------------------------------
-- 3. INDEX
-- -------------------------------------------------------------------------------------
create index if not exists tasks_queue_idx        on public.tasks (priority desc, created_at) where status = 'queued';
create index if not exists tasks_lease_expiry_idx on public.tasks (lease_expires_at) where status = 'leased';
create index if not exists tasks_lease_owner_idx  on public.tasks (lease_owner) where status = 'leased';
create index if not exists tasks_target_idx       on public.tasks (target_submission_id) where target_submission_id is not null;
create index if not exists tasks_type_status_idx  on public.tasks (type_id, status);
create index if not exists tasks_title_trgm_idx   on public.tasks using gin (lower(title) extensions.gin_trgm_ops);
create index if not exists submissions_task_idx        on public.submissions (task_id);
create index if not exists submissions_contributor_idx on public.submissions (contributor_id, created_at desc);
create index if not exists submissions_status_idx      on public.submissions (status);
create index if not exists reviews_reviewer_idx   on public.reviews (reviewer_id);
create index if not exists catalog_kind_status_idx on public.catalog_items (kind, status);
create index if not exists catalog_tags_idx        on public.catalog_items using gin (tags);
create index if not exists catalog_biomes_idx      on public.catalog_items using gin (biomes);
create index if not exists catalog_title_trgm_idx  on public.catalog_items using gin (lower(title) extensions.gin_trgm_ops);
create index if not exists maps_owner_idx  on public.maps (owner_id);
create index if not exists maps_public_idx on public.maps (created_at desc) where is_public;
create index if not exists events_contributor_idx on public.contribution_events (contributor_id, created_at desc);

-- -------------------------------------------------------------------------------------
-- 4. FONCTIONS INTERNES (schéma app_private : inaccessibles depuis l'API)
-- -------------------------------------------------------------------------------------

create or replace function app_private.cfg_int(p_key text, p_default integer)
returns integer language sql stable set search_path = public as $$
  select coalesce((select (value #>> '{}')::integer from public.app_config where key = p_key), p_default);
$$;

create or replace function app_private.cfg_bool(p_key text, p_default boolean)
returns boolean language sql stable set search_path = public as $$
  select coalesce((select (value #>> '{}')::boolean from public.app_config where key = p_key), p_default);
$$;

create or replace function app_private.jsonb_text_array(p jsonb)
returns text[] language sql immutable as $$
  select case when jsonb_typeof(p) = 'array'
    then coalesce((select array_agg(x) from jsonb_array_elements_text(p) as x), '{}'::text[])
    else '{}'::text[] end;
$$;

create or replace function app_private.slugify(p text)
returns text language sql immutable as $$
  select trim(both '-' from regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', '-', 'g'));
$$;

create or replace function app_private.max_concurrent_leases(p_trust integer)
returns integer language sql immutable as $$
  select case p_trust when 0 then 1 when 1 then 2 when 2 then 4 else 8 end;
$$;

create or replace function app_private.max_daily_submissions(p_trust integer)
returns integer language sql immutable as $$
  select case p_trust when 0 then 20 when 1 then 80 when 2 then 300 else 2000 end;
$$;

create or replace function app_private.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Création automatique du profil à l'inscription.
create or replace function app_private.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_base text;
  v_handle text;
begin
  v_base := app_private.slugify(coalesce(
    new.raw_user_meta_data ->> 'user_name',
    new.raw_user_meta_data ->> 'preferred_username',
    split_part(coalesce(new.email, ''), '@', 1)));
  if v_base is null or length(v_base) < 2 then v_base := 'contributor'; end if;
  v_handle := left(v_base, 30);
  if exists (select 1 from public.profiles where handle = v_handle) then
    v_handle := v_handle || '-' || left(replace(new.id::text, '-', ''), 6);
  end if;
  begin
    insert into public.profiles (id, handle, avatar_url)
    values (new.id, v_handle, new.raw_user_meta_data ->> 'avatar_url')
    on conflict (id) do nothing;
  exception when others then
    insert into public.profiles (id, handle)
    values (new.id, 'contributor-' || left(replace(new.id::text, '-', ''), 10))
    on conflict (id) do nothing;
  end;
  return new;
end $$;

-- Baux expirés : la tâche retourne dans la file (ou meurt après trop d'essais).
create or replace function app_private.expire_leases()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  with expired as (
    select id from public.tasks
    where status = 'leased' and lease_expires_at < now()
    order by lease_expires_at
    limit 100
    for update skip locked
  )
  update public.tasks t
  set status = case when t.attempts >= t.max_attempts then 'dead'::public.task_status else 'queued'::public.task_status end,
      completed_at = case when t.attempts >= t.max_attempts then now() else null end,
      lease_owner = null,
      lease_expires_at = null,
      updated_at = now()
  from expired
  where t.id = expired.id;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Crée les tâches de revue d'une soumission.
create or replace function app_private.spawn_reviews(p_submission_id uuid, p_count integer)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_sub public.submissions;
  v_task public.tasks;
  v_type public.task_types;
  v_review public.task_types;
  v_review_type_id text;
  v_payload jsonb;
  v_has_verify boolean;
begin
  select * into v_sub from public.submissions where id = p_submission_id;
  select * into v_task from public.tasks where id = v_sub.task_id;
  select * into v_type from public.task_types where id = v_task.type_id;
  if v_type.review_type_id is null then return; end if;

  for i in 1..greatest(p_count, 0) loop
    select exists (
      select 1 from public.tasks
      where target_submission_id = p_submission_id and type_id = v_type.verify_type_id
    ) into v_has_verify;

    -- Le premier relecteur est toujours le rejeu déterministe quand le type en prévoit un.
    v_review_type_id := case
      when v_type.verify_type_id is not null and not v_has_verify then v_type.verify_type_id
      else v_type.review_type_id end;
    select * into v_review from public.task_types where id = v_review_type_id;

    v_payload := case v_review_type_id
      when 'asset.review.visual' then jsonb_build_object(
        'submissionId', p_submission_id,
        'brief', v_task.payload -> 'brief',
        'thumbnailPaths', coalesce((
          select jsonb_agg(a ->> 'path') from jsonb_array_elements(v_sub.artifacts) a where a ->> 'role' = 'thumbnail'), '[]'::jsonb),
        'rubric', jsonb_build_array(
          'Fidélité au brief (forme, proportions, style)',
          'Lisibilité de la silhouette à distance',
          'Propreté du maillage visible (pas de trous, pas de faces retournées)',
          'Échelle crédible par rapport à un humain de 1,8 m'))
      when 'asset.verify.replay' then jsonb_build_object(
        'submissionId', p_submission_id,
        'recipe', v_sub.result -> 'recipe',
        'expectedMetricsHash', v_sub.result #>> '{report,metricsHash}')
      else jsonb_build_object(
        'submissionId', p_submission_id,
        'kind', coalesce(v_type.produces_kind::text, v_type.id),
        'item', coalesce(v_sub.result -> 'item', v_sub.result),
        'rubric', jsonb_build_array(
          'Plausibilité (physique, écologique ou architecturale)',
          'Cohérence interne et avec la description de la tâche',
          'Références valides vers le catalogue existant',
          'Utilité réelle pour générer des maps'))
    end;

    insert into public.tasks (type_id, status, title, priority, payload, parent_task_id, origin, depth,
                              required_capabilities, max_attempts, target_submission_id)
    values (v_review_type_id, 'queued', left('Revue : ' || v_task.title, 200), 300, v_payload, v_task.id, 'review',
            v_task.depth, v_review.capabilities, v_review.max_attempts, p_submission_id);
  end loop;
end $$;

-- Une entrée validée rejoint le catalogue.
create or replace function app_private.promote_to_catalog(p_submission_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_sub public.submissions;
  v_type public.task_types;
  v_item jsonb;
  v_slug text;
  v_version integer;
  v_publish boolean := app_private.cfg_bool('auto_publish', false);
begin
  select * into v_sub from public.submissions where id = p_submission_id;
  select tt.* into v_type from public.task_types tt join public.tasks t on t.type_id = tt.id where t.id = v_sub.task_id;
  if v_type.produces_kind is null then return; end if;

  v_item := v_sub.result -> 'item';
  v_slug := v_item ->> 'id';
  select coalesce(max(version), 0) + 1 into v_version
  from public.catalog_items where kind = v_type.produces_kind and slug = v_slug;
  if v_type.produces_kind in ('asset', 'generator') then
    v_item := jsonb_set(v_item, '{version}', to_jsonb(v_version));
  end if;

  insert into public.catalog_items (kind, slug, version, status, title, category, tags, biomes, data,
                                    content_hash, source_submission_id, author_id, published_at)
  values (v_type.produces_kind, v_slug, v_version,
          case when v_publish then 'published'::public.catalog_status else 'candidate'::public.catalog_status end,
          v_item ->> 'title',
          coalesce(v_item ->> 'category', v_item ->> 'pbrClass'),
          app_private.jsonb_text_array(v_item -> 'tags'),
          app_private.jsonb_text_array(v_item -> 'biomes'),
          v_item,
          v_sub.result #>> '{report,metricsHash}',
          v_sub.id, v_sub.contributor_id,
          case when v_publish then now() else null end);
end $$;

-- Les propositions d'une méta-tâche validée deviennent de vraies tâches.
create or replace function app_private.materialize_proposals(p_submission_id uuid)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare
  v_sub public.submissions;
  v_task public.tasks;
  v_p jsonb;
  v_type public.task_types;
  v_title text;
  v_priority integer;
  v_inserted integer := 0;
  v_max integer := app_private.cfg_int('max_proposals_per_meta', 20);
  v_rows integer;
begin
  select * into v_sub from public.submissions where id = p_submission_id;
  select * into v_task from public.tasks where id = v_sub.task_id;
  if jsonb_typeof(v_sub.result -> 'proposals') is distinct from 'array' then return 0; end if;

  for v_p in select * from jsonb_array_elements(v_sub.result -> 'proposals') loop
    exit when v_inserted >= v_max;
    v_title := trim(coalesce(v_p ->> 'title', ''));
    continue when length(v_title) < 4 or length(v_title) > 140;
    continue when jsonb_typeof(v_p -> 'payload') is distinct from 'object';
    continue when pg_column_size(v_p -> 'payload') > 16384;

    -- Une méta-tâche ne peut créer QUE des tâches de production autorisées : jamais de
    -- méta-tâche ni de revue (pas d'emballement, pas d'auto-validation).
    select * into v_type from public.task_types
    where id = v_p ->> 'typeId' and kind = 'generate' and enabled;
    continue when not found;
    continue when not coalesce((v_task.payload -> 'allowedTypeIds') ? v_type.id, false);

    -- Quasi-doublons (trigrammes) : contre les tâches existantes et contre le catalogue.
    continue when exists (
      select 1 from public.tasks t
      where t.type_id = v_type.id and extensions.similarity(lower(t.title), lower(v_title)) > 0.72);
    continue when v_type.produces_kind is not null and exists (
      select 1 from public.catalog_items c
      where c.kind = v_type.produces_kind and extensions.similarity(lower(c.title), lower(v_title)) > 0.72);

    v_priority := case when (v_p ->> 'priority') ~ '^[0-9]{1,4}$'
      then least((v_p ->> 'priority')::integer, 200) else 100 end;

    insert into public.tasks (type_id, status, title, priority, payload, dedupe_key, parent_task_id, origin,
                              depth, required_capabilities, max_attempts, created_by)
    values (v_type.id, 'queued', v_title, v_priority, v_p -> 'payload',
            v_type.id || ':' || app_private.slugify(v_title), v_task.id, 'meta',
            v_task.depth + 1, v_type.capabilities, v_type.max_attempts, v_sub.contributor_id)
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    v_inserted := v_inserted + v_rows;
  end loop;
  return v_inserted;
end $$;

create or replace function app_private.materialize_terms(p_submission_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_sub public.submissions;
  v_t jsonb;
  v_inserted integer := 0;
  v_rows integer;
begin
  select * into v_sub from public.submissions where id = p_submission_id;
  if jsonb_typeof(v_sub.result -> 'terms') is distinct from 'array' then return 0; end if;
  for v_t in select * from jsonb_array_elements(v_sub.result -> 'terms') loop
    exit when v_inserted >= 20;
    continue when coalesce(v_t ->> 'dimension', '') not in ('category','biome','style','pbr_class','settlement_kind');
    continue when coalesce(v_t ->> 'slug', '') !~ '^[a-z0-9]+([._-][a-z0-9]+)*$';
    continue when length(coalesce(v_t ->> 'title', '')) < 2;
    insert into public.taxonomy_terms (dimension, slug, title, description)
    values (v_t ->> 'dimension', v_t ->> 'slug', left(v_t ->> 'title', 120), left(coalesce(v_t ->> 'description', ''), 2000))
    on conflict do nothing;
    get diagnostics v_rows = row_count;
    v_inserted := v_inserted + v_rows;
  end loop;
  return v_inserted;
end $$;

-- Décision finale sur une soumission.
create or replace function app_private.decide_submission(p_submission_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_sub public.submissions;
  v_task public.tasks;
  v_type public.task_types;
begin
  select * into v_sub from public.submissions where id = p_submission_id for update;
  if not found or v_sub.status <> 'in_review' then return; end if;
  select * into v_task from public.tasks where id = v_sub.task_id for update;
  select * into v_type from public.task_types where id = v_task.type_id;

  update public.submissions
  set status = case when p_accept then 'accepted'::public.submission_status else 'rejected'::public.submission_status end,
      decided_at = now()
  where id = p_submission_id;

  -- Revues devenues inutiles.
  update public.tasks set status = 'dead', completed_at = now(), updated_at = now()
  where target_submission_id = p_submission_id and status = 'queued';

  -- Les relecteurs alignés sur la décision finale gagnent en réputation, les autres en perdent.
  update public.profiles p
  set reputation = p.reputation + case when (r.verdict = 'accept') = p_accept then 1 else -2 end
  from public.reviews r
  where r.submission_id = p_submission_id and r.reviewer_id = p.id;

  if p_accept then
    update public.tasks set status = 'accepted', completed_at = now(), updated_at = now() where id = v_task.id;
    update public.profiles
    set accepted_count = accepted_count + 1,
        reputation = reputation + v_type.reward_points,
        -- Promotion automatique jusqu'au niveau 2 ; le niveau 3 (mainteneur) est attribué à la main.
        trust_level = greatest(trust_level, case
          when accepted_count + 1 >= 50 and rejected_count * 10 <= accepted_count + 1 then 2
          when accepted_count + 1 >= 5 and rejected_count * 4 <= accepted_count + 1 then 1
          else 0 end)
    where id = v_sub.contributor_id;
    insert into public.contribution_events (contributor_id, kind, task_id, submission_id, points)
    values (v_sub.contributor_id, 'accepted', v_task.id, v_sub.id, v_type.reward_points);

    if v_type.produces_kind is not null then
      perform app_private.promote_to_catalog(p_submission_id);
    elsif v_type.id = 'meta.gap_analysis' then
      perform app_private.materialize_proposals(p_submission_id);
    elsif v_type.id = 'meta.taxonomy_expand' then
      perform app_private.materialize_terms(p_submission_id);
    end if;
  else
    update public.tasks
    set status = case when attempts >= max_attempts then 'dead'::public.task_status else 'queued'::public.task_status end,
        completed_at = case when attempts >= max_attempts then now() else null end,
        updated_at = now()
    where id = v_task.id;
    update public.profiles
    set rejected_count = rejected_count + 1, reputation = greatest(reputation - 2, -1000)
    where id = v_sub.contributor_id;
    insert into public.contribution_events (contributor_id, kind, task_id, submission_id, points)
    values (v_sub.contributor_id, 'rejected', v_task.id, v_sub.id, 0);
  end if;
end $$;

-- Dépouillement : quorum d'acceptations => accepté ; quorum de rejets => rejeté ;
-- égalité sans revue en attente => un relecteur de départage est ajouté.
create or replace function app_private.tally_submission(p_submission_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_sub public.submissions;
  v_accept integer;
  v_reject integer;
  v_pending integer;
begin
  select * into v_sub from public.submissions where id = p_submission_id for update;
  if not found or v_sub.status <> 'in_review' then return; end if;

  select count(*) filter (where verdict = 'accept'), count(*) filter (where verdict = 'reject')
  into v_accept, v_reject
  from public.reviews where submission_id = p_submission_id;

  update public.submissions set accept_votes = v_accept, reject_votes = v_reject where id = p_submission_id;

  if v_accept >= greatest(v_sub.quorum, 1) then
    perform app_private.decide_submission(p_submission_id, true);
  elsif v_reject >= greatest(v_sub.quorum, 1) then
    perform app_private.decide_submission(p_submission_id, false);
  else
    select count(*) into v_pending from public.tasks
    where target_submission_id = p_submission_id and status in ('queued', 'leased');
    if v_pending = 0 then
      perform app_private.spawn_reviews(p_submission_id, 1);
    end if;
  end if;
end $$;

create or replace function app_private.taxonomy_json()
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(dimension, slugs), '{}'::jsonb)
  from (select dimension, jsonb_agg(slug order by slug) as slugs
        from public.taxonomy_terms where status = 'active' group by dimension) d;
$$;

-- -------------------------------------------------------------------------------------
-- 5. VUES PUBLIQUES
-- -------------------------------------------------------------------------------------

create or replace view public.catalog_coverage with (security_invoker = true) as
select c.kind, c.category, b.biome,
       (count(*) filter (where c.status = 'published'))::integer as published,
       (count(*) filter (where c.status = 'candidate'))::integer as candidates
from public.catalog_items c
left join lateral unnest(case when cardinality(c.biomes) = 0 then array[null::text] else c.biomes end) as b (biome) on true
where c.status <> 'deprecated'
group by c.kind, c.category, b.biome;

create or replace view public.leaderboard with (security_invoker = true) as
select p.id as contributor_id, p.handle, p.avatar_url, p.trust_level::integer as trust_level, p.reputation,
       p.accepted_count, p.review_count,
       coalesce(e.points, 0)::integer as points_30d,
       (rank() over (order by p.reputation desc, p.created_at))::integer as rank
from public.profiles p
left join (
  select contributor_id, sum(points) as points
  from public.contribution_events
  where created_at > now() - interval '30 days'
  group by contributor_id
) e on e.contributor_id = p.id;

create or replace view public.queue_stats with (security_invoker = true) as
select
  (select count(*) from public.tasks where status = 'queued')::integer as queued,
  (select count(*) from public.tasks where status = 'leased')::integer as leased,
  (select count(*) from public.submissions where status = 'in_review')::integer as in_review,
  (select count(*) from public.submissions where status = 'accepted' and decided_at > now() - interval '24 hours')::integer as accepted_24h,
  (select count(distinct contributor_id) from public.contribution_events where created_at > now() - interval '24 hours')::integer as active_contributors_24h,
  (select count(*) from public.catalog_items where status = 'published')::integer as catalog_published;

-- -------------------------------------------------------------------------------------
-- 6. CROISSANCE INFINIE : la file se réalimente toute seule
-- -------------------------------------------------------------------------------------

create or replace function app_private.replenish_queue()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_queued integer;
  v_created integer := 0;
  v_rows integer;
  v_type public.task_types;
begin
  -- Un seul réapprovisionnement à la fois.
  if not pg_try_advisory_xact_lock(hashtext('terraloom.replenish_queue')) then return 0; end if;

  select count(*) into v_queued
  from public.tasks t join public.task_types tt on tt.id = t.type_id
  where t.status = 'queued' and tt.kind = 'generate';
  -- Contre-pression : tant qu'il reste du travail, on n'en invente pas.
  if v_queued >= app_private.cfg_int('queue_low_watermark', 40) then return 0; end if;

  select * into v_type from public.task_types where id = 'meta.gap_analysis' and enabled;
  if found and not exists (
    select 1 from public.tasks where type_id = 'meta.gap_analysis' and status in ('queued', 'leased', 'submitted')
  ) then
    insert into public.tasks (type_id, status, title, priority, payload, dedupe_key, origin, required_capabilities, max_attempts)
    values ('meta.gap_analysis', 'queued',
            'Analyse des manques du catalogue — ' || to_char(now(), 'YYYY-MM-DD HH24:MI'),
            500,
            jsonb_build_object(
              'coverage', (select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) from public.catalog_coverage c),
              'taxonomy', app_private.taxonomy_json(),
              'allowedTypeIds', (select coalesce(jsonb_agg(id order by id), '[]'::jsonb) from public.task_types
                                 where kind = 'generate' and enabled and min_trust_level = 0),
              'maxProposals', app_private.cfg_int('max_proposals_per_meta', 20)),
            'meta.gap_analysis:' || to_char(now(), 'YYYYMMDDHH24MI'),
            'system', v_type.capabilities, v_type.max_attempts)
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    v_created := v_created + v_rows;
  end if;

  -- Le vocabulaire lui-même s'étend, au plus une fois par semaine.
  select * into v_type from public.task_types where id = 'meta.taxonomy_expand' and enabled;
  if found and not exists (
    select 1 from public.tasks where type_id = 'meta.taxonomy_expand' and created_at > now() - interval '7 days'
  ) then
    insert into public.tasks (type_id, status, title, priority, payload, dedupe_key, origin, required_capabilities, max_attempts)
    values ('meta.taxonomy_expand', 'queued',
            'Étendre la taxonomie — semaine ' || to_char(now(), 'IYYY-IW'),
            400,
            jsonb_build_object('taxonomy', app_private.taxonomy_json(), 'maxProposals', 10),
            'meta.taxonomy_expand:' || to_char(now(), 'IYYY-IW'),
            'system', v_type.capabilities, v_type.max_attempts)
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    v_created := v_created + v_rows;
  end if;

  return v_created;
end $$;

create or replace function app_private.maintenance()
returns void language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  perform app_private.expire_leases();
  -- Soumissions bloquées sans revue en attente : on relance le dépouillement.
  for v_id in
    select s.id from public.submissions s
    where s.status = 'in_review' and s.created_at < now() - interval '10 minutes'
      and not exists (select 1 from public.tasks t where t.target_submission_id = s.id and t.status in ('queued', 'leased'))
    limit 50
  loop
    perform app_private.tally_submission(v_id);
  end loop;
  perform app_private.replenish_queue();
end $$;

-- Même ménage, appelable par le Publisher à chaque passage (utile sans l'extension pg_cron).
-- Exécutable par `service_role` seul : voir §9.
create or replace function public.run_maintenance()
returns void language sql security definer set search_path = public as $$
  select app_private.maintenance();
$$;

-- -------------------------------------------------------------------------------------
-- 7. RPC PUBLIQUES — le seul chemin d'écriture du protocole de tâches
-- -------------------------------------------------------------------------------------

-- Réclame la meilleure tâche disponible pour les capacités déclarées. Renvoie 0 ou 1 ligne.
-- `p_exclude_task_ids` écarte des tâches précises (déjà essayées dans la session, 100 au plus).
-- L'ancienne signature est retirée : deux surcharges rendraient l'appel ambigu pour PostgREST.
drop function if exists public.claim_task(text[], text[]);
create or replace function public.claim_task(
  p_capabilities text[] default '{}',
  p_type_ids text[] default null,
  p_exclude_task_ids uuid[] default null
)
returns setof public.tasks
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_task public.tasks;
  v_lease integer;
begin
  if v_uid is null then raise exception 'authentification requise' using errcode = '28000'; end if;
  select * into v_profile from public.profiles where id = v_uid;
  if not found then raise exception 'profil introuvable' using errcode = 'P0002'; end if;
  if cardinality(p_exclude_task_ids) > 100 then
    raise exception 'trop de tâches exclues (100 au plus)' using errcode = '22023';
  end if;

  perform app_private.expire_leases();

  if (select count(*) from public.tasks where status = 'leased' and lease_owner = v_uid)
       >= app_private.max_concurrent_leases(v_profile.trust_level) then
    raise exception 'trop de tâches en cours : terminez ou relâchez-en une' using errcode = 'P0001';
  end if;
  if (select count(*) from public.submissions where contributor_id = v_uid and created_at > now() - interval '24 hours')
       >= app_private.max_daily_submissions(v_profile.trust_level) then
    raise exception 'quota quotidien atteint' using errcode = 'P0001';
  end if;

  select t.* into v_task
  from public.tasks t
  join public.task_types tt on tt.id = t.type_id
  where t.status = 'queued'
    and tt.enabled
    and tt.min_trust_level <= v_profile.trust_level
    and t.required_capabilities <@ coalesce(p_capabilities, '{}')
    and (p_type_ids is null or t.type_id = any (p_type_ids))
    and (p_exclude_task_ids is null or t.id <> all (p_exclude_task_ids))
    -- jamais deux fois la même tâche
    and not exists (select 1 from public.submissions s where s.task_id = t.id and s.contributor_id = v_uid)
    -- jamais juge de son propre travail, jamais deux votes sur la même soumission
    and (t.target_submission_id is null or (
          not exists (select 1 from public.submissions s where s.id = t.target_submission_id and s.contributor_id = v_uid)
      and not exists (select 1 from public.reviews r where r.submission_id = t.target_submission_id and r.reviewer_id = v_uid)
      and not exists (select 1 from public.tasks o where o.target_submission_id = t.target_submission_id
                        and o.status = 'leased' and o.lease_owner = v_uid)))
  order by t.priority desc, t.created_at
  limit 1
  for update of t skip locked;

  if not found then
    -- File vide pour ce contributeur : on en profite pour la réalimenter.
    perform app_private.replenish_queue();
    return;
  end if;

  select lease_seconds into v_lease from public.task_types where id = v_task.type_id;
  update public.tasks
  set status = 'leased', lease_owner = v_uid, lease_expires_at = now() + make_interval(secs => v_lease),
      attempts = attempts + 1, updated_at = now()
  where id = v_task.id
  returning * into v_task;

  return next v_task;
end $$;

-- Prolonge le bail d'une tâche longue (génération Blender). Renvoie la nouvelle échéance.
create or replace function public.heartbeat_task(p_task_id uuid)
returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_expires timestamptz;
begin
  if v_uid is null then raise exception 'authentification requise' using errcode = '28000'; end if;
  update public.tasks t
  set lease_expires_at = now() + make_interval(secs => tt.lease_seconds), updated_at = now()
  from public.task_types tt
  where t.id = p_task_id and tt.id = t.type_id and t.status = 'leased' and t.lease_owner = v_uid
  returning t.lease_expires_at into v_expires;
  if v_expires is null then raise exception 'aucun bail actif sur cette tâche' using errcode = 'P0002'; end if;
  return v_expires;
end $$;

-- Abandonne proprement une tâche : elle retourne dans la file sans pénalité.
create or replace function public.release_task(p_task_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'authentification requise' using errcode = '28000'; end if;
  update public.tasks
  set status = 'queued', lease_owner = null, lease_expires_at = null,
      attempts = greatest(attempts - 1, 0), updated_at = now()
  where id = p_task_id and status = 'leased' and lease_owner = v_uid;
  if not found then raise exception 'aucun bail actif sur cette tâche' using errcode = 'P0002'; end if;
end $$;

-- Soumet le résultat d'une tâche. Renvoie l'id de la soumission (ou de la revue).
create or replace function public.submit_task(
  p_task_id uuid,
  p_result jsonb,
  p_artifacts jsonb default '[]'::jsonb,
  p_client_report jsonb default null,
  p_model_info jsonb default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_task public.tasks;
  v_type public.task_types;
  v_id uuid;
  v_quorum integer;
begin
  if v_uid is null then raise exception 'authentification requise' using errcode = '28000'; end if;
  select * into v_profile from public.profiles where id = v_uid;

  select * into v_task from public.tasks where id = p_task_id for update;
  if not found or v_task.status <> 'leased' or v_task.lease_owner is distinct from v_uid then
    raise exception 'aucun bail actif sur cette tâche' using errcode = 'P0002';
  end if;
  select * into v_type from public.task_types where id = v_task.type_id;

  -- ---------- porte G0 : structure ----------
  if p_result is null or jsonb_typeof(p_result) is distinct from 'object' then
    raise exception 'result doit être un objet JSON' using errcode = '22023';
  end if;
  if pg_column_size(p_result) > 262144 then
    raise exception 'result trop volumineux (256 Ko max)' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_artifacts, '[]'::jsonb)) is distinct from 'array' then
    raise exception 'artifacts doit être un tableau JSON' using errcode = '22023';
  end if;

  -- ---------- revues ----------
  if v_type.kind = 'review' then
    if coalesce(p_result ->> 'verdict', '') not in ('accept', 'reject') then
      raise exception 'result.verdict doit valoir "accept" ou "reject"' using errcode = '22023';
    end if;
    insert into public.reviews (submission_id, task_id, reviewer_id, verdict, scores, notes)
    values (v_task.target_submission_id, v_task.id, v_uid, (p_result ->> 'verdict')::public.review_verdict,
            case when jsonb_typeof(p_result -> 'scores') = 'object' then p_result -> 'scores' else '{}'::jsonb end,
            left(p_result ->> 'notes', 4000))
    returning id into v_id;

    update public.tasks
    set status = 'accepted', lease_owner = null, lease_expires_at = null, completed_at = now(), updated_at = now()
    where id = v_task.id;
    update public.profiles set review_count = review_count + 1 where id = v_uid;
    insert into public.contribution_events (contributor_id, kind, task_id, submission_id, points)
    values (v_uid, 'review', v_task.id, v_task.target_submission_id, v_type.reward_points);

    perform app_private.tally_submission(v_task.target_submission_id);
    return v_id;
  end if;

  -- ---------- productions et méta-tâches ----------
  if v_type.produces_kind is not null then
    if jsonb_typeof(p_result -> 'item') is distinct from 'object'
       or coalesce(p_result #>> '{item,id}', '') !~ '^[a-z0-9]+([._-][a-z0-9]+)*$'
       or length(coalesce(p_result #>> '{item,title}', '')) < 1 then
      raise exception 'result.item doit être un objet avec un id (slug) et un title' using errcode = '22023';
    end if;
  end if;
  if v_type.id = 'asset.create' then
    if jsonb_typeof(p_result -> 'recipe') is distinct from 'object'
       or coalesce(p_result #>> '{report,metricsHash}', '') !~ '^[0-9a-f]{64}$'
       or coalesce(p_result #>> '{report,passed}', '') <> 'true' then
      raise exception 'asset.create exige result.recipe et un result.report réussi avec metricsHash' using errcode = '22023';
    end if;
    if not exists (select 1 from jsonb_array_elements(p_artifacts) a where a ->> 'role' = 'thumbnail')
       or not exists (select 1 from jsonb_array_elements(p_artifacts) a where a ->> 'role' = 'glb') then
      raise exception 'asset.create exige au moins un artefact "glb" et un artefact "thumbnail"' using errcode = '22023';
    end if;
  elsif v_type.id = 'meta.gap_analysis' and jsonb_typeof(p_result -> 'proposals') is distinct from 'array' then
    raise exception 'result.proposals doit être un tableau' using errcode = '22023';
  elsif v_type.id = 'meta.taxonomy_expand' and jsonb_typeof(p_result -> 'terms') is distinct from 'array' then
    raise exception 'result.terms doit être un tableau' using errcode = '22023';
  end if;

  -- Les contributeurs de confiance n'ont besoin que d'un seul relecteur.
  v_quorum := case when v_profile.trust_level >= 2 then least(v_type.review_quorum, 1) else v_type.review_quorum end;
  if v_type.review_type_id is null then v_quorum := 0; end if;

  insert into public.submissions (task_id, contributor_id, status, result, artifacts, client_report, model_info, quorum)
  values (v_task.id, v_uid, 'in_review', p_result, coalesce(p_artifacts, '[]'::jsonb), p_client_report, p_model_info, v_quorum)
  returning id into v_id;

  update public.tasks
  set status = 'submitted', lease_owner = null, lease_expires_at = null, updated_at = now()
  where id = v_task.id;

  if v_quorum = 0 then
    perform app_private.decide_submission(v_id, true);
  else
    perform app_private.spawn_reviews(v_id, v_quorum);
  end if;
  return v_id;
end $$;

-- J'aime / je n'aime plus une map publique. Renvoie le nouveau compteur.
create or replace function public.toggle_map_like(p_map_id uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_likes integer;
begin
  if v_uid is null then raise exception 'authentification requise' using errcode = '28000'; end if;
  if not exists (select 1 from public.maps where id = p_map_id and (is_public or owner_id = v_uid)) then
    raise exception 'map introuvable' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.map_likes where map_id = p_map_id and user_id = v_uid) then
    delete from public.map_likes where map_id = p_map_id and user_id = v_uid;
  else
    insert into public.map_likes (map_id, user_id) values (p_map_id, v_uid);
  end if;
  update public.maps set likes = (select count(*) from public.map_likes where map_id = p_map_id)
  where id = p_map_id returning likes into v_likes;
  return v_likes;
end $$;

-- -------------------------------------------------------------------------------------
-- 8. DÉCLENCHEURS
-- -------------------------------------------------------------------------------------
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function app_private.handle_new_user();

drop trigger if exists maps_touch_updated_at on public.maps;
create trigger maps_touch_updated_at before update on public.maps
  for each row execute function app_private.touch_updated_at();

-- -------------------------------------------------------------------------------------
-- 9. SÉCURITÉ : RLS partout, lecture publique, écriture par RPC uniquement
-- -------------------------------------------------------------------------------------
alter table public.profiles            enable row level security;
alter table public.app_config          enable row level security;
alter table public.task_types          enable row level security;
alter table public.taxonomy_terms      enable row level security;
alter table public.tasks               enable row level security;
alter table public.submissions         enable row level security;
alter table public.reviews             enable row level security;
alter table public.catalog_items       enable row level security;
alter table public.maps                enable row level security;
alter table public.map_likes           enable row level security;
alter table public.contribution_events enable row level security;

-- On repart de privilèges minimaux, quels que soient les privilèges par défaut du projet.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema app_private from public, anon, authenticated;

grant usage on schema public to anon, authenticated;
grant select on public.profiles, public.task_types, public.taxonomy_terms, public.tasks, public.submissions,
                public.reviews, public.catalog_items, public.maps, public.map_likes, public.contribution_events,
                public.catalog_coverage, public.leaderboard, public.queue_stats
  to anon, authenticated;
-- Un contributeur ne peut modifier que son pseudo et son avatar (jamais sa réputation).
grant update (handle, avatar_url) on public.profiles to authenticated;
grant insert (title, description, blueprint, seed, catalog_version, thumbnail_url, is_public) on public.maps to authenticated;
grant update (title, description, blueprint, seed, catalog_version, thumbnail_url, is_public) on public.maps to authenticated;
grant delete on public.maps to authenticated;

grant execute on function public.claim_task(text[], text[], uuid[]) to authenticated;
grant execute on function public.heartbeat_task(uuid) to authenticated;
grant execute on function public.release_task(uuid) to authenticated;
grant execute on function public.submit_task(uuid, jsonb, jsonb, jsonb, jsonb) to authenticated;
grant execute on function public.toggle_map_like(uuid) to authenticated;

-- Le Publisher (GitHub Actions) : privilèges minimaux, explicites. `service_role` contourne la RLS,
-- mais pas l'absence de privilèges SQL.
grant usage on schema public to service_role;
grant select on all tables in schema public to service_role;
grant update (status, published_at, data, content_hash) on public.catalog_items to service_role;
grant delete on public.tasks, public.contribution_events to service_role;
grant execute on function public.run_maintenance() to service_role;

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select using (true);
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists task_types_read on public.task_types;
create policy task_types_read on public.task_types for select using (true);

drop policy if exists taxonomy_read on public.taxonomy_terms;
create policy taxonomy_read on public.taxonomy_terms for select using (true);

drop policy if exists tasks_read on public.tasks;
create policy tasks_read on public.tasks for select using (true);

drop policy if exists submissions_read on public.submissions;
create policy submissions_read on public.submissions for select using (true);

-- Indépendance des relecteurs : une revue n'est visible des autres qu'une fois la décision prise.
drop policy if exists reviews_read on public.reviews;
create policy reviews_read on public.reviews for select using (
  reviewer_id = auth.uid()
  or exists (select 1 from public.submissions s where s.id = submission_id and s.status <> 'in_review'));

drop policy if exists catalog_read on public.catalog_items;
create policy catalog_read on public.catalog_items for select using (true);

drop policy if exists maps_read on public.maps;
create policy maps_read on public.maps for select using (is_public or owner_id = auth.uid());
drop policy if exists maps_insert_own on public.maps;
create policy maps_insert_own on public.maps for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists maps_update_own on public.maps;
create policy maps_update_own on public.maps for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists maps_delete_own on public.maps;
create policy maps_delete_own on public.maps for delete to authenticated using (owner_id = auth.uid());

drop policy if exists map_likes_read on public.map_likes;
create policy map_likes_read on public.map_likes for select using (true);

drop policy if exists events_read on public.contribution_events;
create policy events_read on public.contribution_events for select using (true);
-- app_config : aucune politique => illisible et inmodifiable depuis l'API.

-- -------------------------------------------------------------------------------------
-- 10. STOCKAGE : bucket de transit pour les artefacts en cours de revue
--     (les artefacts validés sont republiés sur R2 / Hugging Face par le Publisher)
-- -------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit)
    values ('staging', 'staging', true, 20971520)
    on conflict (id) do nothing;

    execute 'drop policy if exists staging_read on storage.objects';
    execute $p$create policy staging_read on storage.objects for select using (bucket_id = 'staging')$p$;
    execute 'drop policy if exists staging_upload_own on storage.objects';
    -- Chaque contributeur n'écrit que sous son propre dossier : staging/<uid>/...
    execute $p$create policy staging_upload_own on storage.objects for insert to authenticated
      with check (bucket_id = 'staging' and (storage.foldername(name))[1] = auth.uid()::text)$p$;
    execute 'drop policy if exists staging_delete_own on storage.objects';
    execute $p$create policy staging_delete_own on storage.objects for delete to authenticated
      using (bucket_id = 'staging' and (storage.foldername(name))[1] = auth.uid()::text)$p$;
  end if;
end $$;

-- -------------------------------------------------------------------------------------
-- 11. MAINTENANCE PLANIFIÉE (facultative : claim_task fait déjà le ménage au fil de l'eau)
--     Activez l'extension pg_cron dans Database > Extensions puis rejouez ce bloc.
-- -------------------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('terraloom-maintenance', '*/10 * * * *', 'select app_private.maintenance()');
  end if;
end $$;

-- -------------------------------------------------------------------------------------
-- 12. DONNÉES D'AMORÇAGE
-- -------------------------------------------------------------------------------------
insert into public.app_config (key, value) values
  ('queue_low_watermark', '40'),
  ('max_proposals_per_meta', '20'),
  -- false : une entrée validée par les pairs reste "candidate" jusqu'à sa reconstruction de
  --         confiance (porte G4) et sa publication par le Publisher (GitHub Actions).
  -- true : elle est publiée aussitôt, sans cette porte (développement seulement).
  ('auto_publish', 'false')
on conflict (key) do nothing;

-- Les types de revue d'abord (ils sont référencés par les autres).
insert into public.task_types
  (id, title, description, kind, capabilities, produces_kind, review_type_id, verify_type_id, review_quorum, min_trust_level, lease_seconds, max_attempts, reward_points, instructions)
values
  ('asset.review.visual', 'Revue visuelle d''asset', 'Juger les vignettes d''un asset par rapport à son brief (IA de vision).',
   'review', '{vision}', null, null, null, 0, 0, 600, 25, 4,
   'Regarde chaque vignette. Note chaque critère de la grille de 0 à 5. Rejette si un critère est sous 2 ou si l''objet ne correspond pas au brief.'),
  ('asset.verify.replay', 'Rejeu déterministe', 'Reconstruire l''asset depuis sa recette et comparer l''empreinte des métriques. Aucun crédit IA requis.',
   'review', '{blender}', null, null, null, 0, 0, 900, 25, 4,
   'Exécute la recette avec la version de Blender épinglée. Accepte si et seulement si metricsHash est identique.'),
  ('logic.review', 'Revue logique', 'Vérifier la plausibilité d''une règle, d''un kit ou d''une liste de propositions.',
   'review', '{llm}', null, null, null, 0, 0, 600, 25, 3,
   'Vérifie chaque critère de la grille. Rejette toute donnée incohérente, redondante ou référant à des identifiants inexistants.')
on conflict (id) do nothing;

insert into public.task_types
  (id, title, description, kind, capabilities, produces_kind, review_type_id, verify_type_id, review_quorum, min_trust_level, lease_seconds, max_attempts, reward_points, instructions)
values
  ('asset.create', 'Créer un asset 3D', 'Écrire une recette paramétrique, la faire construire par Blender en local, soumettre le manifeste.',
   'generate', '{llm,blender}', 'asset', 'asset.review.visual', 'asset.verify.replay', 2, 0, 1800, 3, 20,
   'Choisis un générateur autorisé et remplis ses paramètres pour satisfaire le brief. Tu n''écris jamais de code Blender : uniquement la recette JSON.'),
  ('material.define', 'Référencer un matériau PBR', 'Associer un jeu de textures CC0 à une classe PBR.',
   'generate', '{llm}', 'material', 'logic.review', null, 1, 0, 900, 3, 6,
   'Utilise exclusivement des textures sous licence CC0 (ambientCG, Poly Haven). Renseigne la source et la taille réelle d''une répétition.'),
  ('biome.author', 'Écrire une règle de biome', 'Décrire la niche climatique, les couches de sol et de végétation d''un biome.',
   'generate', '{llm}', 'biome_rule', 'logic.review', null, 2, 0, 900, 3, 15,
   'Appuie-toi sur l''écologie réelle : densités par hectare, pentes tolérées, étagement de la végétation. N''utilise que les tags et matériaux fournis.'),
  ('stylekit.author', 'Écrire un kit architectural', 'Définir la grammaire de bâtiment d''un style.',
   'generate', '{llm}', 'style_kit', 'logic.review', null, 2, 0, 900, 3, 15,
   'Tous les modules doivent partager le même pas de grille. Ne référence que des assets existants.'),
  ('lighting.author', 'Écrire un preset d''éclairage', 'Paramétrer une ambiance lumineuse physiquement plausible.',
   'generate', '{llm}', 'lighting_preset', 'logic.review', null, 1, 0, 900, 3, 6,
   'Reste physiquement plausible : turbidité 2 à 10, brouillard cohérent avec la météo.'),
  ('generator.author', 'Écrire un générateur Blender', 'Nouveau générateur paramétrique Python (contributeurs de confiance).',
   'generate', '{llm,blender}', 'generator', 'logic.review', null, 3, 2, 3600, 3, 60,
   'Le générateur doit être déterministe, borné en triangles et passer toutes les portes de validation sur 20 jeux de paramètres aléatoires.'),
  ('meta.gap_analysis', 'Analyse des manques', 'Lire la couverture du catalogue et proposer de nouvelles tâches utiles.',
   'meta', '{llm}', null, 'logic.review', null, 1, 1, 900, 3, 10,
   'Repère les cases vides ou pauvres de la matrice catégorie × biome × style. Propose des tâches précises, variées et non redondantes.'),
  ('meta.taxonomy_expand', 'Étendre la taxonomie', 'Proposer de nouveaux biomes, styles ou catégories.',
   'meta', '{llm}', null, 'logic.review', null, 3, 2, 900, 3, 12,
   'Propose des termes réellement distincts de l''existant et utiles à des jeux vidéo.')
on conflict (id) do nothing;

insert into public.taxonomy_terms (dimension, slug, title) values
  ('category', 'building', 'Bâtiment monobloc'), ('category', 'building_module', 'Module architectural'),
  ('category', 'vegetation_tree', 'Arbre'), ('category', 'vegetation_bush', 'Buisson'),
  ('category', 'vegetation_ground', 'Végétation basse'), ('category', 'rock', 'Rocher'),
  ('category', 'prop', 'Accessoire'), ('category', 'infrastructure', 'Infrastructure'),
  ('category', 'light_fixture', 'Luminaire'), ('category', 'landmark', 'Point de repère'),
  ('biome', 'temperate_forest', 'Forêt tempérée'), ('biome', 'alpine_meadow', 'Prairie d''altitude'),
  ('biome', 'boreal_taiga', 'Taïga boréale'), ('biome', 'mediterranean_scrub', 'Garrigue méditerranéenne'),
  ('biome', 'arid_desert', 'Désert aride'), ('biome', 'tropical_rainforest', 'Forêt tropicale humide'),
  ('biome', 'grassland_steppe', 'Steppe herbeuse'), ('biome', 'wetland_marsh', 'Marais'),
  ('style', 'medieval_timber', 'Colombages médiévaux'), ('style', 'mediterranean_stone', 'Pierre méditerranéenne'),
  ('style', 'nordic_wood', 'Bois nordique'), ('style', 'desert_adobe', 'Adobe du désert'),
  ('style', 'modern_suburban', 'Pavillonnaire moderne'), ('style', 'industrial_brick', 'Brique industrielle'),
  ('pbr_class', 'ground.grass', 'Sol herbeux'), ('pbr_class', 'ground.dirt', 'Terre'),
  ('pbr_class', 'ground.rock', 'Roche'), ('pbr_class', 'ground.sand', 'Sable'),
  ('pbr_class', 'wood.planks', 'Planches'), ('pbr_class', 'stone.masonry', 'Maçonnerie'),
  ('pbr_class', 'roof.thatch', 'Chaume'), ('pbr_class', 'roof.tiles', 'Tuiles'),
  ('pbr_class', 'plaster.lime', 'Enduit'), ('pbr_class', 'metal.iron', 'Fer'),
  ('pbr_class', 'bark.rough', 'Écorce'), ('pbr_class', 'foliage.broadleaf', 'Feuillage caduc'),
  ('pbr_class', 'foliage.conifer', 'Feuillage persistant'),
  ('settlement_kind', 'village', 'Village'), ('settlement_kind', 'town', 'Bourg'),
  ('settlement_kind', 'farmstead', 'Ferme'), ('settlement_kind', 'outpost', 'Avant-poste'),
  ('settlement_kind', 'harbor', 'Port'), ('settlement_kind', 'castle', 'Château'),
  ('settlement_kind', 'ruins', 'Ruines'), ('settlement_kind', 'camp', 'Campement')
on conflict do nothing;

-- Les deux générateurs fondateurs du blender-sdk.
insert into public.catalog_items (kind, slug, version, status, title, category, data, published_at) values
  ('generator', 'core.shape_program', 1, 'published', 'Programme de formes', 'prop',
   '{"id":"core.shape_program","version":1,"title":"Programme de formes","description":"Arbre d''opérations sûres (primitives, extrusion, biseau, réseau, booléen, bruit) interprété par le blender-sdk.","category":"prop","paramsSchema":{"type":"object","required":["ops"],"properties":{"ops":{"type":"array","maxItems":64}}},"entrypoint":"generators.shape_program","determinism":"metric"}'::jsonb,
   now()),
  ('generator', 'veg.tree_broadleaf', 1, 'published', 'Arbre feuillu paramétrique', 'vegetation_tree',
   '{"id":"veg.tree_broadleaf","version":1,"title":"Arbre feuillu paramétrique","description":"Tronc et branches par colonisation de l''espace, houppier en cartes de feuilles.","category":"vegetation_tree","paramsSchema":{"type":"object","properties":{"heightM":{"type":"number","minimum":3,"maximum":30},"crownRadiusM":{"type":"number","minimum":1,"maximum":12},"trunkRadiusM":{"type":"number","minimum":0.1,"maximum":1.5},"branchLevels":{"type":"integer","minimum":1,"maximum":4},"leafDensity":{"type":"number","minimum":0,"maximum":1}}},"entrypoint":"generators.tree_broadleaf","determinism":"metric"}'::jsonb,
   now())
on conflict (kind, slug, version) do nothing;

-- Premières tâches : de quoi occuper les premiers contributeurs avant la première méta-tâche.
insert into public.tasks (type_id, title, priority, payload, dedupe_key, origin, required_capabilities, max_attempts) values
  ('material.define', 'Matériau : herbe de prairie', 150,
   '{"pbrClass":"ground.grass","description":"Herbe de prairie tempérée, verte et dense, vue de dessus.","providers":["ambientcg","polyhaven"]}',
   'material.define:ground-grass-meadow', 'seed', '{llm}', 3),
  ('material.define', 'Matériau : planches de bois vieillies', 150,
   '{"pbrClass":"wood.planks","description":"Planches de chêne grisées par le temps, joints visibles.","providers":["ambientcg","polyhaven"]}',
   'material.define:wood-planks-aged', 'seed', '{llm}', 3),
  ('material.define', 'Matériau : maçonnerie de pierre brute', 150,
   '{"pbrClass":"stone.masonry","description":"Mur de moellons irréguliers jointoyés à la chaux.","providers":["ambientcg","polyhaven"]}',
   'material.define:stone-masonry-rough', 'seed', '{llm}', 3),
  ('lighting.author', 'Éclairage : heure dorée', 140,
   '{"presetId":"golden_hour","description":"Soleil rasant chaud de fin de journée, longues ombres, légère brume."}',
   'lighting.author:golden-hour', 'seed', '{llm}', 3),
  ('lighting.author', 'Éclairage : midi clair', 140,
   '{"presetId":"clear_noon","description":"Plein soleil d''été, ciel bleu profond, ombres courtes et nettes."}',
   'lighting.author:clear-noon', 'seed', '{llm}', 3),
  ('asset.create', 'Caisse en bois de marchandises', 130,
   '{"brief":{"title":"Caisse en bois de marchandises","description":"Caisse cubique en planches clouées avec renforts d''angle. Empilable.","category":"prop","tags":["crate","clutter"],"biomes":[],"styleIds":[],"targetDimensionsM":[0.9,0.8,0.9],"triangleBudget":800,"requiredSockets":[],"materialClasses":["wood.planks"]},"generatorIds":["core.shape_program"],"referenceAssetIds":[]}',
   'asset.create:caisse-en-bois-de-marchandises', 'seed', '{llm,blender}', 3),
  ('asset.create', 'Chêne pédonculé adulte', 130,
   '{"brief":{"title":"Chêne pédonculé adulte","description":"Chêne de plein champ, tronc court et trapu, houppier large et arrondi.","category":"vegetation_tree","tags":["tree","broadleaf","oak"],"biomes":["temperate_forest"],"styleIds":[],"targetDimensionsM":[9,12,9],"triangleBudget":9000,"requiredSockets":[],"materialClasses":["bark.rough","foliage.broadleaf"]},"generatorIds":["veg.tree_broadleaf"],"referenceAssetIds":[]}',
   'asset.create:chene-pedoncule-adulte', 'seed', '{llm,blender}', 3),
  ('asset.create', 'Module de mur à colombages 3 m', 130,
   '{"brief":{"title":"Module de mur à colombages 3 m","description":"Pan de mur plein de 3 m de large et 2,8 m de haut, connectable des deux côtés.","category":"building_module","tags":["wall","module","medieval"],"biomes":[],"styleIds":["medieval_timber"],"targetDimensionsM":[3,2.8,0.3],"triangleBudget":1200,"requiredSockets":[{"type":"wall.edge.3m","count":2}],"materialClasses":["plaster.lime","wood.planks"]},"generatorIds":["core.shape_program"],"referenceAssetIds":[]}',
   'asset.create:module-de-mur-a-colombages-3-m', 'seed', '{llm,blender}', 3)
on conflict (dedupe_key) do nothing;

-- Fin. Vérification rapide : select * from public.queue_stats;
