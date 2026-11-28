# Mise à jour Next.js — 22 novembre 2026

Mise à jour ciblée autorisée puis appliquée sur la branche locale `test`.

## Modifications

- `package.json` et `package-lock.json` : `next` 16.3.6 → 16.4.6 ; `eslint-config-next` 16.2.1 → 16.4.6, versions exactes.
- Verrou limité aux paquets Next.js associés et à `fastq` transitif (1.20.1 → 1.20.3). React et les autres dépendances directes sont inchangés.
- Résolution avec scripts désactivés. Une installation ordinaire avait laissé les anciens fichiers malgré le verrou actualisé ; `npm ci --ignore-scripts --no-audit --no-fund` a remis `node_modules` en cohérence. Les versions réellement présentes ont été vérifiées.
- Aucun nouveau script d’installation ajouté dans les paquets modifiés. Aucun script de cycle d’installation exécuté.

## Résultats

- 18 tests de régression passants, aucun échec.
- Build webpack réussi sous Next.js 16.4.6 dans une copie temporaire sans `.env` et avec identifiants factices. Le répertoire `.next` du projet utilisateur n’a pas été remplacé. Le build Turbopack standard n’a pas été revalidé : la copie isolée emploie un lien node_modules externe, refusé par sa racine de résolution.
- La configuration préexistante ignore le typage pendant le build. Le contrôle séparé reste en échec : 3 533 diagnostics avant et après, aucun nouveau diagnostic après normalisation des positions.
- ESLint reste en échec : 1 369 erreurs avant et après. Aucune règle désactivée.
- Serveur démarré sur 127.0.0.1 dans la copie isolée : `/login` → 200 ; `/mon-espace` → 307 vers `/login` ; `/api/clients` sans connexion → 401. Serveur arrêté ensuite. Il s’agit de lectures HTTP, pas d’une recette visuelle authentifiée.
- Audit npm : 34 → 33 paquets affectés ; 1 → 0 critique ; 18 élevés et 15 modérés restent signalés. Aucune entrée Next.js ne subsiste dans l’audit du verrou actualisé. Cela ne clôt pas les autres défauts de l’application.
- Diff vérifié sans erreur de format. Preuves structurées : [verification-next-2026-11-22.json](verification-next-2026-11-22.json), [audit npm après mise à jour](npm-audit-apres-next-2026-11-22.json).

Les premières tentatives TypeScript/ESLint étaient bloquées dans le sandbox ; seuls leurs processus identifiés ont été arrêtés. Les mêmes contrôles ont ensuite terminé hors sandbox. Journaux détaillés : `/private/tmp/xyra-next-upgrade-2026-11-22/`.

## État de livraison

Modification locale terminée. Aucun commit, push, migration ou déploiement. La recette authentifiée sur `xyratest1-xi.vercel.app` et le transfert vers production restent à effectuer après autorisation de déploiement. Un éventuel serveur de développement déjà ouvert doit être redémarré pour charger les nouvelles dépendances.

Référence : [publication officielle Next.js 16.4.6](https://github.com/vercel/next.js/releases/tag/v16.4.6).
