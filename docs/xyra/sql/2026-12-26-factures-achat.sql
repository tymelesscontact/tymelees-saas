-- Xyra - Factures fournisseurs (etape 3a "Xyra, ton propre comptable")
-- Script purement additif : 2 nouvelles tables + 1 colonne facultative sur wallet_transactions.
-- Rien n'est modifie ni supprime. A executer sur Supabase TEST (dqnqssezkvfbizkbaeeu), puis PROD.
-- RLS activee sans politique : acces uniquement par le serveur (cle service).
-- Les fichiers vont dans le stockage prive existant "justificatifs" (dossier <tenant>/achats/...).

-- Facture d'achat (ou avoir) recue d'un fournisseur.
-- statut : a_verifier (le robot n'est pas sur) / validee (comptabilisee) / payee (reglee hors Wallet) / rejetee.
create table if not exists public.factures_achat (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  company_id         uuid references public.companies(id) on delete cascade,
  fournisseur_id     uuid,
  fournisseur_nom    text,
  fournisseur_cle    text,
  fournisseur_siren  text,
  fournisseur_tva    text,
  fournisseur_iban   text,
  type_document      text not null default 'facture' check (type_document in ('facture','avoir')),
  numero             text,
  date_facture       date,
  date_echeance      date,
  devise             text not null default 'EUR',
  montant_ht         numeric(14,2),
  montant_tva        numeric(14,2),
  montant_ttc        numeric(14,2),
  categorie          text,
  compte_charge      text,
  lib_compte         text,
  nature             text not null default 'services' check (nature in ('biens','services')),
  statut             text not null default 'a_verifier' check (statut in ('a_verifier','validee','payee','rejetee')),
  lecture            text not null default 'ia' check (lecture in ('xml','ia','manuelle')),
  confiance          integer,
  raisons            jsonb not null default '[]'::jsonb,
  doublon_de         uuid,
  date_paiement      date,
  justificatif       jsonb,
  empreinte_fichier  text,
  source             text not null default 'depot',
  valide_par         uuid,
  valide_le          timestamptz,
  created_by         uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists factures_achat_tenant_idx on public.factures_achat (tenant_id, company_id, statut);
create index if not exists factures_achat_fournisseur_idx on public.factures_achat (tenant_id, fournisseur_cle, numero);
create index if not exists factures_achat_empreinte_idx on public.factures_achat (tenant_id, empreinte_fichier);
alter table public.factures_achat enable row level security;

-- Regle apprise par fournisseur : compte de charge et nature retenus a la derniere validation.
create table if not exists public.regles_fournisseurs (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  company_id      uuid references public.companies(id) on delete cascade,
  fournisseur_cle text not null,
  fournisseur_nom text,
  categorie       text,
  compte_charge   text not null,
  lib_compte      text,
  nature          text not null default 'services' check (nature in ('biens','services')),
  nb_validations  integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists regles_fournisseurs_unique_idx
  on public.regles_fournisseurs (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), fournisseur_cle);
alter table public.regles_fournisseurs enable row level security;

-- Paiement Wallet relie a la facture d'achat qu'il regle (sinon vide, comme avant).
alter table public.wallet_transactions add column if not exists facture_achat_id uuid;

-- Prise en compte immediate par l'API Supabase
notify pgrst, 'reload schema';

-- Verification : 3 lignes attendues (factures_achat rls=true nb=35, regles_fournisseurs rls=true nb=12,
-- wallet_transactions facture_achat_id present = 1)
select 'factures_achat' as objet, c.relrowsecurity as rls,
       (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as nb
from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'factures_achat'
union all
select 'regles_fournisseurs', c.relrowsecurity,
       (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)
from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'regles_fournisseurs'
union all
select 'wallet_transactions.facture_achat_id', true, count(*)
from information_schema.columns where table_schema = 'public' and table_name = 'wallet_transactions' and column_name = 'facture_achat_id';
