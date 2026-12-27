-- Etape 3c : lettrage. Le robot relie seul factures et reglements (calcule, rien a stocker) ;
-- cette table garde seulement les choix du cabinet (relier a la main, defaire un lettrage).
-- Ajout seulement : aucune donnee modifiee ni supprimee. A executer sur TEST, puis sur PROD.
create table if not exists public.lettrages_manuels (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  company_id       uuid references public.companies(id) on delete cascade,
  cabinet_id       uuid,
  compte           text not null,
  compte_aux       text,
  type             text not null check (type in ('lettrer','delettrer')),
  cles             text[] not null,
  created_by       uuid,
  created_by_email text,
  created_at       timestamptz not null default now()
);
create index if not exists lettrages_manuels_dossier on public.lettrages_manuels (tenant_id, company_id);
alter table public.lettrages_manuels enable row level security;
notify pgrst, 'reload schema';
-- Verification : doit afficher true / true
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'lettrages_manuels') as table_creee,
  (select relrowsecurity from pg_class where oid = 'public.lettrages_manuels'::regclass) as securite_active;
