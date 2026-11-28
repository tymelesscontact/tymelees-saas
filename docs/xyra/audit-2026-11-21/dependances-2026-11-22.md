# Complément dépendances — 22 novembre 2026

Audit demandé et transmission au registre npm explicitement autorisée par l’utilisateur. Commande : `npm audit --package-lock-only --ignore-scripts --json`. Code de sortie 1 : alertes trouvées ; requête terminée sans erreur réseau. Aucun paquet installé ni modifié.

## Résultat

34 entrées de paquets affectés : 1 critique, 18 élevées, 15 modérées. Ces entrées comprennent des dépendances transitives et des alertes propagées ; elles ne représentent pas 34 failles indépendantes ni 34 exploitations démontrées. Le verrou déclare 709 dépendances au total selon npm. Résultat brut : [npm-audit-2026-11-22.json](npm-audit-2026-11-22.json).

## Priorité Next.js

Version verrouillée : `next@16.3.6`. npm propose `16.4.6` ; la [publication officielle 16.4.6](https://github.com/vercel/next.js/releases/tag/v16.4.6) existe. `eslint-config-next` est actuellement en 16.2.1.

Deux avis critiques du paquet ont été vérifiés chez l’éditeur :

- [Exécution distante via use cache](https://github.com/vercel/next.js/security/advisories/GHSA-673q-mjm6-r5xr) : requiert des fonctions de cache particulières. Aucun `use cache`, `unstable_cache` ou `cacheComponents` repéré dans `app/` et `next.config.ts`. Exploitabilité non démontrée sur Xyra ; la version reste signalée et l’éditeur demande la mise à jour.
- [Exécution distante via optimisation SVG](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw) : l’éditeur indique `sharp >=0.35.5` comme mesure de protection. Le verrou local contient déjà `sharp@0.35.5`. Aucun import `next/image` repéré dans `app/`. Ce résultat n’atteste pas de la version réellement déployée.

## Exposition des autres familles

- Flutterwave : import réel dans `app/inscription/page.tsx`. Chaîne Axios 0.21.4 signalée ; les avis côté serveur ne s’appliquent pas automatiquement à un usage navigateur. Vérifier les fonctions effectivement utilisées avant remédiation.
- node-vibrant : utilisé côté serveur dans `/api/branding`, sur une image distante. La chaîne Jimp/file-type est concernée par les alertes ; cette surface doit être priorisée après Next.js.
- puppeteer-core : dépendance déclarée ; aucun usage trouvé dans `app/` par recherche ciblée. Plusieurs alertes élevées de sa chaîne ne sont pas démontrées accessibles dans les routes actuelles. Ne pas confondre dépendance présente et chemin exploitable.
- PostCSS, Browserslist, ESLint : chaînes de compilation ou d’analyse à mettre à jour séparément ; elles ne sont pas nécessairement exposées dans le serveur de production.
- DOMPurify : dépendance transitive de la génération PDF navigateur ; vérifier les fonctions jsPDF utilisées avant de conclure sur l’exposition.

## Pourquoi éviter une correction forcée globale

npm propose notamment un retour de node-vibrant 4.0.4 vers 3.1.6 et de flutterwave-react-v3 1.3.3 vers 1.0.7, ainsi qu’un passage majeur de Puppeteer. Ces suggestions ne constituent pas un plan de migration compatible. Aucun `npm audit fix --force` exécuté.

## Lot de correction autorisé et appliqué

Fichiers : `package.json` (next et eslint-config-next) et `package-lock.json`. Passer les deux dépendances à `16.4.6`, régénérer le verrou avec scripts d’installation désactivés et sans mise à jour globale. Contrôler le diff et les scripts des dépendances nécessaires avant toute exécution ultérieure.

Risque : changement mineur de Next.js et évolution transitive du verrou ; possibles régressions de compilation ou de routage. Tests prévus : 18 tests de régression existants, audit npm renouvelé, lint, typecheck et build isolé ; ensuite recette de connexion/navigation sur le seul environnement TEST après déploiement explicitement autorisé. Les erreurs préexistantes doivent rester signalées.

Mise à jour autorisée puis appliquée le 22 novembre : `next` et `eslint-config-next` installés et verrouillés en `16.4.6`. Aucun script d’installation exécuté. Audit après mise à jour : 33 paquets affectés (0 critique, 18 élevés, 15 modérés), sans entrée `next`. Voir [résultat après mise à jour](npm-audit-apres-next-2026-11-22.json). Les autres familles restent ouvertes ; aucun déploiement effectué. Les tableaux ci-dessous conservent l’état initial pour traçabilité.

## Paquets signalés

| Paquet | Gravité npm | Versions verrouillées | Direct | Suggestion npm |
|---|---|---|---|---|
| `next` | critical | 16.3.6 | oui | next@16.4.6 |
| `@puppeteer/browsers` | high | 2.13.2 | non | puppeteer-core@25.18.1 |
| `axios` | high | 0.21.4 | non | flutterwave-react-v3@1.0.7 |
| `basic-ftp` | high | 5.3.1 | non | puppeteer-core@25.18.1 |
| `brace-expansion` | high | 1.1.15,5.0.6 | non | disponible dans les plages |
| `browserslist` | high | 4.28.2 | non | disponible dans les plages |
| `chromium-bidi` | high | 14.0.0 | non | puppeteer-core@25.18.1 |
| `extract-zip` | high | 2.0.1 | non | puppeteer-core@25.18.1 |
| `flutterwave-react-v3` | high | 1.3.3 | oui | flutterwave-react-v3@1.0.7 |
| `follow-redirects` | high | 1.16.0 | non | disponible dans les plages |
| `get-uri` | high | 6.0.5 | non | puppeteer-core@25.18.1 |
| `ip-address` | high | 10.2.0 | non | disponible dans les plages |
| `js-yaml` | high | 4.2.0 | non | disponible dans les plages |
| `pac-proxy-agent` | high | 7.2.0 | non | puppeteer-core@25.18.1 |
| `postcss` | high | 8.5.15 | non | disponible dans les plages |
| `proxy-agent` | high | 6.5.0 | non | puppeteer-core@25.18.1 |
| `puppeteer-core` | high | 24.43.1 | oui | puppeteer-core@25.18.1 |
| `source-map-js` | high | 1.2.1 | non | disponible dans les plages |
| `zod` | high | 3.25.76,4.4.3 | non | puppeteer-core@25.18.1 |
| `@jimp/core` | moderate | 0.22.12 | non | node-vibrant@3.1.6 |
| `@jimp/custom` | moderate | 0.22.12 | non | node-vibrant@3.1.6 |
| `@tailwindcss/postcss` | moderate | 4.3.1 | oui | disponible dans les plages |
| `@typescript-eslint/eslint-plugin` | moderate | 8.61.1 | non | disponible dans les plages |
| `@typescript-eslint/parser` | moderate | 8.61.1 | non | disponible dans les plages |
| `@typescript-eslint/type-utils` | moderate | 8.61.1 | non | disponible dans les plages |
| `@typescript-eslint/typescript-estree` | moderate | 8.61.1 | non | disponible dans les plages |
| `@typescript-eslint/utils` | moderate | 8.61.1 | non | disponible dans les plages |
| `@vibrant/image-node` | moderate | 4.0.4 | non | node-vibrant@3.1.6 |
| `baseline-browser-mapping` | moderate | 2.10.37 | non | disponible dans les plages |
| `dompurify` | moderate | 3.4.10 | non | disponible dans les plages |
| `file-type` | moderate | 16.5.4 | non | node-vibrant@3.1.6 |
| `minimatch` | moderate | 10.2.5 | non | disponible dans les plages |
| `node-vibrant` | moderate | 4.0.4 | oui | node-vibrant@3.1.6 |
| `typescript-eslint` | moderate | 8.61.1 | non | disponible dans les plages |

Vérifications terminées : build webpack isolé réussi, 18 tests verts, contrôles TypeScript/ESLint sans nouveaux diagnostics. [Détail de livraison](mise-a-jour-next-2026-11-22.md).
