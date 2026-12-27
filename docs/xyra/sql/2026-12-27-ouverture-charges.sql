-- Etape 3e : bilan d'ouverture (reprise de l'ancien comptable) et factures attendues des charges fixes.
-- Ajouts seulement : aucune donnee modifiee ni supprimee. A executer sur TEST, puis sur PROD.

-- 1. Bilan d'ouverture : date de debut de la compta dans Xyra et soldes repris (un par societe)
create table if not exists public.bilans_ouverture (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  company_id        uuid references public.companies(id) on delete cascade,
  date_debut        date not null check (extract(day from date_debut) = 1),
  lignes            jsonb not null default '[]'::jsonb,
  valide_le         timestamptz,
  valide_par_email  text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index if not exists bilans_ouverture_dossier
  on public.bilans_ouverture (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.bilans_ouverture enable row level security;

-- 2. Journal des a-nouveaux (AN) autorise dans la compta enregistree
alter table public.ecritures_comptables drop constraint if exists ecritures_comptables_journal_check;
alter table public.ecritures_comptables add constraint ecritures_comptables_journal_check check (journal in ('VT','BQ','AC','OD','AN'));

-- 3. Biens achetes avant Xyra : amortissements deja passes par l'ancien comptable
alter table public.immobilisations add column if not exists amort_anterieur numeric(14,2) check (amort_anterieur is null or amort_anterieur >= 0);

-- 4. Charges fixes : fournisseur et echeance, pour que le robot attende chaque facture
alter table public.charges add column if not exists fournisseur text;
alter table public.charges add column if not exists jour_echeance smallint check (jour_echeance is null or (jour_echeance between 1 and 31));
alter table public.charges add column if not exists premiere_echeance date;

-- 5. Charges reperees par le robot que l'entreprise a ecartees (il ne les propose plus)
create table if not exists public.charges_suggestions_ecartees (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  company_id  uuid references public.companies(id) on delete cascade,
  cle         text not null,
  created_at  timestamptz not null default now()
);
create unique index if not exists charges_suggestions_ecartees_cle
  on public.charges_suggestions_ecartees (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), cle);
alter table public.charges_suggestions_ecartees enable row level security;

notify pgrst, 'reload schema';

-- Verification : doit afficher true sur chaque colonne
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'bilans_ouverture') as bilan_ouverture,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'immobilisations' and column_name = 'amort_anterieur') as deja_amorti,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'charges' and column_name = 'fournisseur') as charges_fournisseur,
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'charges_suggestions_ecartees') as suggestions,
  (select pg_get_constraintdef(oid) like '%AN%' from pg_constraint where conname = 'ecritures_comptables_journal_check') as journal_an;
