-- Etape 4b : cloture de l'exercice (ecritures d'inventaire, impot sur les societes, affectation du resultat).
-- Ajouts seulement : aucune donnee modifiee ni supprimee. A executer sur TEST, puis sur PROD.

-- Une cloture par societe et par exercice (sans societe = la societe principale)
--   inventaire  = ecritures d'inventaire (factures non parvenues, charges constatees d'avance, stock...)
--   impot       = elements du calcul de l'impot (reintegrations, deductions, deficits, taux reduit PME)
--   montants    = resultat et impot calcules sur la compta (figes a la cloture)
--   affectation = decision de l'assemblee (reserves, dividendes, report a nouveau)
--   ignorees    = propositions du robot ecartees
create table if not exists public.clotures_exercice (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  company_id          uuid references public.companies(id) on delete cascade,
  annee               integer not null check (annee between 2000 and 2100),
  inventaire          jsonb not null default '[]'::jsonb,
  impot               jsonb,
  montants            jsonb,
  affectation         jsonb,
  ignorees            jsonb not null default '[]'::jsonb,
  cloturee_le         timestamptz,
  cloturee_par_email  text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create unique index if not exists clotures_exercice_annee
  on public.clotures_exercice (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), annee);
-- Serveur seul (aucune politique : le navigateur n'y accede jamais directement)
alter table public.clotures_exercice enable row level security;

notify pgrst, 'reload schema';

-- Verification : doit afficher true sur chaque colonne
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'clotures_exercice') as clotures,
  (select relrowsecurity from pg_class where oid = 'public.clotures_exercice'::regclass) as securite_active,
  (select pg_get_constraintdef(oid) like '%OD%' from pg_constraint where conname = 'ecritures_comptables_journal_check') as journal_od;
