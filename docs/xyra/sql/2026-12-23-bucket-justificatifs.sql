-- Xyra - Espace de stockage prive des justificatifs (notes de frais, pieces echangees avec le cabinet)
-- Utilise par app/api/ocr/route.ts, app/lib/echanges.ts et app/api/cabinet/route.ts.
-- Absent de la base TEST le 23/12/2026 (erreur "Bucket not found"). Script additif, sans effet s'il existe deja.
-- Prive : les fichiers ne sont lus que par le serveur, via des liens temporaires de 5 minutes.

insert into storage.buckets (id, name, public)
values ('justificatifs', 'justificatifs', false)
on conflict (id) do nothing;

-- Verification : liste de tous les espaces de stockage de la base (justificatifs doit apparaitre, public = false)
select id, public, created_at from storage.buckets order by id;
