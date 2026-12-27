-- Xyra - Banque : lecture des comptes et pointage (etape 3b "Xyra, ton propre comptable")
-- Script purement additif : 2 nouvelles tables + colonnes facultatives sur wallet_ibans.
-- Rien n'est modifie ni supprime. A executer sur Supabase TEST (dqnqssezkvfbizkbaeeu), puis PROD.
-- RLS activee sans politique : acces uniquement par le serveur (cle service).

-- Les IBAN deja enregistres deviennent les comptes bancaires de l'entreprise (pas de double saisie).
alter table public.wallet_ibans add column if not exists company_id uuid references public.companies(id) on delete cascade;
alter table public.wallet_ibans add column if not exists libelle text;
alter table public.wallet_ibans add column if not exists devise text not null default 'EUR';
alter table public.wallet_ibans add column if not exists actif boolean not null default true;
alter table public.wallet_ibans add column if not exists principal boolean not null default false;
alter table public.wallet_ibans add column if not exists connexion_id uuid;
alter table public.wallet_ibans add column if not exists compte_externe_uid text;
alter table public.wallet_ibans add column if not exists solde_banque numeric(14,2);
alter table public.wallet_ibans add column if not exists solde_le timestamptz;
alter table public.wallet_ibans add column if not exists derniere_synchro timestamptz;
alter table public.wallet_ibans add column if not exists updated_at timestamptz;

-- Autorisation donnee par l'entreprise a Xyra pour lire ses comptes (via Enable Banking, agree DSP2).
-- statut : en_attente (l'utilisateur est sur le site de sa banque) / active / expiree / revoquee / erreur.
create table if not exists public.banque_connexions (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  company_id       uuid references public.companies(id) on delete cascade,
  fournisseur      text not null default 'enable_banking',
  banque_nom       text not null,
  banque_pays      text not null,
  etat             text not null unique,
  session_id       text,
  statut           text not null default 'en_attente' check (statut in ('en_attente','active','expiree','revoquee','erreur')),
  valide_jusqu     timestamptz,
  derniere_synchro timestamptz,
  derniere_erreur  text,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists banque_connexions_tenant_idx on public.banque_connexions (tenant_id, statut);
alter table public.banque_connexions enable row level security;

-- Mouvement bancaire (lu par la connexion ou importe d'un releve). montant : positif = entree, negatif = sortie.
-- statut : a_pointer / pointee (reliee a un document) / ignoree (sans document, avec une raison).
create table if not exists public.banque_lignes (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  company_id     uuid references public.companies(id) on delete cascade,
  compte_id      uuid not null references public.wallet_ibans(id) on delete cascade,
  date_operation date not null,
  date_valeur    date,
  montant        numeric(14,2) not null,
  devise         text not null default 'EUR',
  libelle        text,
  contrepartie   text,
  reference      text,
  source         text not null default 'connexion' check (source in ('connexion','releve')),
  empreinte      text not null,
  statut         text not null default 'a_pointer' check (statut in ('a_pointer','pointee','ignoree')),
  pointe_type    text check (pointe_type in ('facture','achat','wallet')),
  pointe_id      uuid,
  pointe_par     text check (pointe_par in ('robot','humain')),
  pointe_le      timestamptz,
  pointe_user    uuid,
  etat_avant     jsonb,
  suggestion     jsonb,
  note           text,
  created_at     timestamptz not null default now()
);
-- Un meme mouvement n'est jamais enregistre deux fois (releve importe deux fois, synchro repetee)
create unique index if not exists banque_lignes_empreinte_idx on public.banque_lignes (tenant_id, compte_id, empreinte);
-- Un document n'est pointe qu'une seule fois
create unique index if not exists banque_lignes_document_idx on public.banque_lignes (tenant_id, pointe_type, pointe_id) where pointe_id is not null;
create index if not exists banque_lignes_tenant_idx on public.banque_lignes (tenant_id, company_id, statut, date_operation);
alter table public.banque_lignes enable row level security;

-- Prise en compte immediate par l'API Supabase
notify pgrst, 'reload schema';

-- Verification : 3 lignes attendues
-- (banque_connexions rls=true, banque_lignes rls=true, wallet_ibans nouvelles colonnes = 11)
select 'banque_connexions' as objet, c.relrowsecurity::text as rls, '' as nb
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'banque_connexions'
union all
select 'banque_lignes', c.relrowsecurity::text, ''
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'banque_lignes'
union all
select 'wallet_ibans nouvelles colonnes', '', count(*)::text
  from information_schema.columns where table_schema = 'public' and table_name = 'wallet_ibans'
  and column_name in ('company_id','libelle','devise','actif','principal','connexion_id','compte_externe_uid','solde_banque','solde_le','derniere_synchro','updated_at');
