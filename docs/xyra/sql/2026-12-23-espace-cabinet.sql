-- Xyra - Espace cabinet (etape 2a "Xyra, ton propre comptable")
-- Script purement additif : 4 nouvelles tables, rien n'est modifie ni supprime.
-- A executer sur Supabase TEST (dqnqssezkvfbizkbaeeu), puis PROD.
-- RLS activee sans politique : acces uniquement par le serveur (cle service).

-- Un cabinet d'expertise comptable (gratuit pour lui)
create table if not exists public.cabinets (
  id          uuid primary key default gen_random_uuid(),
  nom         text not null,
  mode        text not null default 'solo' check (mode in ('solo','equipe')),
  cree_par    uuid not null,
  created_at  timestamptz not null default now()
);
alter table public.cabinets enable row level security;

-- Les personnes du cabinet (compte de connexion Xyra)
create table if not exists public.cabinet_membres (
  id          uuid primary key default gen_random_uuid(),
  cabinet_id  uuid not null references public.cabinets(id) on delete cascade,
  user_id     uuid not null,
  email       text,
  role        text not null default 'expert' check (role in ('expert','collaborateur')),
  created_at  timestamptz not null default now()
);
create unique index if not exists cabinet_membres_unique_idx on public.cabinet_membres (cabinet_id, user_id);
create index if not exists cabinet_membres_user_idx on public.cabinet_membres (user_id);
alter table public.cabinet_membres enable row level security;

-- Acces d'un cabinet a la comptabilite d'une entreprise (une societe, ou la societe principale)
create table if not exists public.cabinet_acces (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  company_id          uuid references public.companies(id) on delete cascade,
  email_invite        text not null,
  nom_cabinet_invite  text,
  cabinet_id          uuid references public.cabinets(id) on delete set null,
  statut              text not null default 'invitee' check (statut in ('invitee','active','retiree')),
  invite_par          uuid,
  invite_le           timestamptz not null default now(),
  accepte_le          timestamptz,
  retire_le           timestamptz,
  created_at          timestamptz not null default now()
);
-- Un seul cabinet a la fois par dossier
create unique index if not exists cabinet_acces_dossier_idx
  on public.cabinet_acces (tenant_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where statut in ('invitee','active');
create index if not exists cabinet_acces_cabinet_idx on public.cabinet_acces (cabinet_id);
create index if not exists cabinet_acces_email_idx on public.cabinet_acces (lower(email_invite));
alter table public.cabinet_acces enable row level security;

-- Derniere revue d'un dossier par une personne du cabinet ("ce qui a change depuis")
create table if not exists public.cabinet_visites (
  id          uuid primary key default gen_random_uuid(),
  acces_id    uuid not null references public.cabinet_acces(id) on delete cascade,
  user_id     uuid not null,
  vu_le       timestamptz not null default now()
);
create unique index if not exists cabinet_visites_unique_idx on public.cabinet_visites (acces_id, user_id);
alter table public.cabinet_visites enable row level security;

-- Prise en compte immediate par l'API Supabase
notify pgrst, 'reload schema';

-- Verification : 4 lignes attendues, rls = true partout ; nb_colonnes = 5 (cabinets), 6 (cabinet_membres), 12 (cabinet_acces), 4 (cabinet_visites)
select c.relname as table_name, c.relrowsecurity as rls,
       (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as nb_colonnes
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('cabinets','cabinet_membres','cabinet_acces','cabinet_visites')
order by 1;
