# Sauvegarde et restauration de la base

## Ce qui est sauvegardé
- Base Supabase de production « tymelesscontact's Project » (`jigwcrybfhvlmzoclbih`, production de Xyra) : schémas `public` (toutes les données de l'app), `auth` (comptes) et `storage` (références des fichiers).
- Le code de l'app (toutes les branches) : fichier `code/code-AAAA-MM-JJ.bundle`, 14 jours. Pour le récupérer : `git clone code-AAAA-MM-JJ.bundle xyra`.

## Quand et où
- Chaque nuit vers 3 h (workflow GitHub `Sauvegarde de la base`, `.github/workflows/sauvegarde-base.yml`).
- Seau Cloudflare R2 `xyra-sauvegardes` (juridiction UE, séparé de Tymeless Pro) :
  - `quotidien/` : 14 derniers jours ;
  - `hebdomadaire/` : copie du dimanche, 8 dernières semaines.
- Lancer une copie à la main : GitHub → Actions → « Sauvegarde de la base » → Run workflow.

## Restaurer
1. Télécharger le fichier voulu depuis le tableau de bord Cloudflare (R2 → `xyra-sauvegardes`).
2. Installer `pg_restore` 17 (Mac : `brew install postgresql@17`).
3. Restaurer **d'abord dans un projet Supabase vide** pour vérifier, jamais directement sur la production :
   ```bash
   pg_restore --no-owner --no-privileges --clean --if-exists \
     --dbname "<chaîne de connexion Session pooler du projet cible>" xyra-AAAA-MM-JJ.dump
   ```
4. Pour ne remettre que les données de l'app : ajouter `--schema=public`.
5. Une restauration sur la production se décide avec Curtiss.

## Secrets GitHub utilisés
`SAUVEGARDE_DB_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (voir l'en-tête du workflow). Ne jamais les écrire dans le dépôt.
