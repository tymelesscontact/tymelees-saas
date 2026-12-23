-- Xyra — Comptabilite enregistree (etape 1 « Xyra, ton propre comptable »)
-- Script purement additif : 3 nouvelles tables, rien n'est modifie ni supprime.
-- A executer sur Supabase TEST (dqnqssezkvfbizkbaeeu), puis PROD.
-- RLS activee sans politique : acces uniquement par le serveur (cle service), filtre par tenant_id.

create table if not exists public.ecritures_comptables (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  company_id     uuid references public.companies(id) on delete cascade,
  cle            text not null,
  source_type    text not null,
  source_id      text,
  journal        text not null check (journal in ('VT','BQ','AC','OD')),
  date_ecriture  date not null,
  periode        text not null check (periode ~ '^[0-9]{4}-[0-9]{2}$'),
  date_piece     date,
  numero         text,
  piece_ref      text,
  libelle        text,
  devise         text not null default 'EUR',
  empreinte      text not null,
  statut         text not null default 'active' check (statut in ('active','remplacee','annulee')),
  corrige_id     uuid references public.ecritures_comptables(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists ecritures_comptables_cle_active_idx
  on public.ecritures_comptables (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), cle)
  where statut = 'active';
create index if not exists ecritures_comptables_periode_idx on public.ecritures_comptables (tenant_id, company_id, periode);
alter table public.ecritures_comptables enable row level security;

create table if not exists public.lignes_ecriture (
  id              uuid primary key default gen_random_uuid(),
  ecriture_id     uuid not null references public.ecritures_comptables(id) on delete cascade,
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  ordre           integer not null default 1,
  compte          text not null,
  lib_compte      text,
  compte_aux      text,
  lib_aux         text,
  debit           numeric(16,2) not null default 0,
  credit          numeric(16,2) not null default 0,
  montant_devise  numeric(16,2),
  devise_origine  text
);
create index if not exists lignes_ecriture_ecriture_idx on public.lignes_ecriture (ecriture_id);
create index if not exists lignes_ecriture_tenant_compte_idx on public.lignes_ecriture (tenant_id, compte);
alter table public.lignes_ecriture enable row level security;

create table if not exists public.periodes_comptables (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  company_id       uuid references public.companies(id) on delete cascade,
  periode          text not null check (periode ~ '^[0-9]{4}-[0-9]{2}$'),
  statut           text not null default 'verrouillee' check (statut in ('ouverte','verrouillee')),
  verrouillee_le   timestamptz,
  verrouillee_par  uuid,
  created_at       timestamptz not null default now()
);
create unique index if not exists periodes_comptables_unique_idx
  on public.periodes_comptables (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), periode);
alter table public.periodes_comptables enable row level security;

-- Prise en compte immediate par l'API Supabase
notify pgrst, 'reload schema';

-- Verification : 3 lignes attendues, rls = true partout ; nb_colonnes = 19 (ecritures_comptables), 12 (lignes_ecriture), 8 (periodes_comptables)
select c.relname as table_name, c.relrowsecurity as rls,
       (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as nb_colonnes
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('ecritures_comptables','lignes_ecriture','periodes_comptables')
order by 1;
