-- Xyra - Echanges cabinet / entreprise, validation du mois et visa du bilan (etape 2c "Xyra, ton propre comptable")
-- Script purement additif : 3 nouvelles tables et 1 colonne ajoutee, rien n'est modifie ni supprime.
-- A executer sur Supabase TEST (dqnqssezkvfbizkbaeeu), puis PROD, apres 2026-12-23-revision-blocs.sql.
-- RLS activee sans politique : acces uniquement par le serveur (cle service).

-- Demande du cabinet a l'entreprise (piece, question) ou note : un fil de messages par demande.
create table if not exists public.cabinet_demandes (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  company_id         uuid references public.companies(id) on delete cascade,
  acces_id           uuid references public.cabinet_acces(id) on delete set null,
  cabinet_id         uuid references public.cabinets(id) on delete set null,
  type               text not null check (type in ('piece','question','note')),
  visibilite         text not null default 'client' check (visibilite in ('client','interne')),
  objet_type         text not null default 'aucun' check (objet_type in ('aucun','ecriture','note_frais')),
  objet_id           uuid,
  titre              text not null,
  statut             text not null default 'ouverte' check (statut in ('ouverte','repondue','resolue','annulee')),
  auto               boolean not null default false,
  cree_par           uuid,
  cree_par_email     text,
  nb_relances        integer not null default 0,
  derniere_relance   timestamptz,
  resolu_le          timestamptz,
  resolu_par_email   text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists cabinet_demandes_tenant_idx on public.cabinet_demandes (tenant_id, statut);
-- Une seule demande ouverte par objet (pas de doublon quand le robot redemande une piece)
create unique index if not exists cabinet_demandes_objet_ouverte_idx
  on public.cabinet_demandes (tenant_id, objet_type, objet_id)
  where objet_id is not null and statut in ('ouverte','repondue');
alter table public.cabinet_demandes enable row level security;

-- Messages et fichiers d'une demande : journal complet (qui, quand, quoi).
create table if not exists public.cabinet_messages (
  id               uuid primary key default gen_random_uuid(),
  demande_id       uuid not null references public.cabinet_demandes(id) on delete cascade,
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  auteur_type      text not null check (auteur_type in ('cabinet','entreprise','robot')),
  auteur_id        uuid,
  auteur_email     text,
  texte            text,
  fichier_chemin   text,
  fichier_nom      text,
  fichier_type     text,
  fichier_taille   integer,
  created_at       timestamptz not null default now()
);
create index if not exists cabinet_messages_demande_idx on public.cabinet_messages (demande_id, created_at);
alter table public.cabinet_messages enable row level security;

-- Validation d'un mois ou visa du bilan par le cabinet, avec l'empreinte de la periode a ce moment.
create table if not exists public.revision_visas (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  company_id         uuid references public.companies(id) on delete cascade,
  cabinet_id         uuid references public.cabinets(id) on delete set null,
  type               text not null check (type in ('mois','bilan')),
  periode            text not null,
  empreinte          text not null,
  valide_par         uuid,
  valide_par_email   text,
  valide_le          timestamptz not null default now(),
  created_at         timestamptz not null default now()
);
create unique index if not exists revision_visas_unique_idx
  on public.revision_visas (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), type, periode);
alter table public.revision_visas enable row level security;

-- Demandes automatiques de pieces (option du cabinet, dossier par dossier)
alter table public.cabinet_acces add column if not exists demandes_auto boolean not null default false;

-- Prise en compte immediate par l'API Supabase
notify pgrst, 'reload schema';

-- Verification : 4 lignes attendues
--   cabinet_demandes 20 colonnes, cabinet_messages 12, revision_visas 11, cabinet_acces.demandes_auto 1
select c.relname as table_name, c.relrowsecurity as rls,
       (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as nb_colonnes
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('cabinet_demandes','cabinet_messages','revision_visas')
union all
select 'cabinet_acces.demandes_auto', true, count(*)
from information_schema.columns where table_schema = 'public' and table_name = 'cabinet_acces' and column_name = 'demandes_auto';
