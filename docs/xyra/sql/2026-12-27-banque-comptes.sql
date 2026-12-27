-- Etape 3b (suite) : chaque compte bancaire a son propre compte en comptabilite (512100, 512200...).
-- Ajout seulement : aucune donnee modifiee ni supprimee. A executer sur TEST, puis sur PROD.
alter table public.wallet_ibans add column if not exists compte_comptable text;
notify pgrst, 'reload schema';
-- Verification : doit afficher true
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wallet_ibans' and column_name = 'compte_comptable') as colonne_ajoutee;
