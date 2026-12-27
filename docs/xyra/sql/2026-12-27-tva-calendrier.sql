-- Etape 4a : reglages fiscaux, declarations de TVA pre-remplies et calendrier fiscal.
-- Ajouts seulement : aucune donnee modifiee ni supprimee. A executer sur TEST, puis sur PROD.

-- 1. Reglages fiscaux d'une societe (un par societe ; sans societe = la societe principale)
create table if not exists public.parametres_fiscaux (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  company_id   uuid references public.companies(id) on delete cascade,
  regime_tva   text not null default 'mensuel' check (regime_tva in ('franchise','mensuel','trimestriel','annuel')),
  exigibilite  text not null default 'encaissements' check (exigibilite in ('encaissements','debits')),
  impot        text not null default 'is' check (impot in ('is','ir')),
  jour_limite  smallint not null default 19 check (jour_limite between 1 and 31),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists parametres_fiscaux_dossier
  on public.parametres_fiscaux (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.parametres_fiscaux enable row level security;

-- 2. Declarations de TVA (CA3 du mois ou du trimestre, CA12 de l'annee, acomptes de la CA12)
--    montants = ce qui a ete declare (fige au depot) ; ajustements = lignes saisies a la main
create table if not exists public.declarations_tva (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  company_id         uuid references public.companies(id) on delete cascade,
  type               text not null check (type in ('CA3','CA12','acompte')),
  periode_debut      date not null,
  periode_fin        date not null check (periode_fin >= periode_debut),
  statut             text not null default 'brouillon' check (statut in ('brouillon','deposee')),
  montants           jsonb,
  ajustements        jsonb not null default '{}'::jsonb,
  deposee_le         timestamptz,
  deposee_par_email  text,
  valide_le          timestamptz,
  valide_par_email   text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index if not exists declarations_tva_periode
  on public.declarations_tva (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), type, periode_debut);
alter table public.declarations_tva enable row level security;

-- 3. Journal OD pour l'ecriture de TVA : deja autorise (VT, BQ, AC, OD, AN) - rien a changer

-- 4. Calendrier fiscal : echeance marquee faite et rappel deja envoye (IS, CFE, liasse...)
create table if not exists public.echeances_fiscales (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  company_id  uuid references public.companies(id) on delete cascade,
  cle         text not null,
  fait_le     date,
  rappel_le   timestamptz,
  created_at  timestamptz not null default now()
);
create unique index if not exists echeances_fiscales_cle
  on public.echeances_fiscales (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), cle);
alter table public.echeances_fiscales enable row level security;

notify pgrst, 'reload schema';

-- Verification : doit afficher true sur chaque colonne
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'parametres_fiscaux') as reglages_fiscaux,
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'declarations_tva') as declarations_tva,
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'echeances_fiscales') as calendrier,
  (select pg_get_constraintdef(oid) like '%OD%' from pg_constraint where conname = 'ecritures_comptables_journal_check') as journal_od;
