-- Xyra - Revision par blocs (etape 2b "Xyra, ton propre comptable")
-- Script purement additif : 1 nouvelle table, rien n'est modifie ni supprime.
-- A executer sur Supabase TEST (dqnqssezkvfbizkbaeeu), puis PROD, apres 2026-12-23-espace-cabinet.sql.
-- RLS activee sans politique : acces uniquement par le serveur (cle service).

-- Validation d'un bloc de comptes (cycle) d'un exercice : revision (collaborateur) puis supervision (expert).
-- L'empreinte et les soldes sont ceux du bloc au moment de la validation : s'ils changent ensuite,
-- le bloc repasse "a revoir" et les comptes modifies sont signales.
create table if not exists public.revision_cycles (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  company_id           uuid references public.companies(id) on delete cascade,
  cabinet_id           uuid references public.cabinets(id) on delete set null,
  annee                integer not null check (annee between 2000 and 2100),
  cycle                text not null,
  statut               text not null check (statut in ('revise','supervise')),
  empreinte            text not null,
  soldes               jsonb,
  revise_par           uuid,
  revise_par_email     text,
  revise_le            timestamptz,
  supervise_par        uuid,
  supervise_par_email  text,
  supervise_le         timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create unique index if not exists revision_cycles_unique_idx
  on public.revision_cycles (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), annee, cycle);
alter table public.revision_cycles enable row level security;

-- Prise en compte immediate par l'API Supabase
notify pgrst, 'reload schema';

-- Verification : 1 ligne attendue, rls = true, nb_colonnes = 17
select c.relname as table_name, c.relrowsecurity as rls,
       (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as nb_colonnes
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'revision_cycles';
