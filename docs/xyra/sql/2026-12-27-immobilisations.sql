-- Etape 3d : immobilisations (biens durables) et amortissements.
-- Le robot calcule les ecritures (dotations, ventes) ; cette table garde seulement le registre des biens.
-- Ajout seulement : aucune donnee modifiee ni supprimee. A executer sur TEST, puis sur PROD.
create table if not exists public.immobilisations (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  company_id          uuid references public.companies(id) on delete cascade,
  achat_id            uuid references public.factures_achat(id) on delete set null,
  libelle             text not null,
  categorie           text,
  compte_immo         text,
  compte_amort        text,
  compte_dotation     text,
  valeur_ht           numeric(14,2),
  date_acquisition    date,
  date_mise_en_service date,
  duree_mois          integer check (duree_mois is null or (duree_mois between 1 and 600)),
  mode                text not null default 'lineaire' check (mode in ('lineaire','degressif')),
  reference_piece     text,
  statut              text not null default 'en_service' check (statut in ('en_service','cedee','rebut','ecartee')),
  date_sortie         date,
  prix_cession        numeric(14,2),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists immobilisations_dossier on public.immobilisations (tenant_id, company_id);
create unique index if not exists immobilisations_achat_unique on public.immobilisations (achat_id) where achat_id is not null;
alter table public.immobilisations enable row level security;
notify pgrst, 'reload schema';
-- Verification : doit afficher true / true
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'immobilisations') as table_creee,
  (select relrowsecurity from pg_class where oid = 'public.immobilisations'::regclass) as securite_active;
