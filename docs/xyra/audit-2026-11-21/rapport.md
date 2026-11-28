# Audit Xyra — 21 novembre 2026

Xyra est un SaaS multi-entreprises Next.js/Supabase : CRM, devis, factures, Wallet, équipe, planning, stock, Club, IA et communications. Hypothèse de charge : plusieurs entreprises et plusieurs utilisateurs peuvent agir simultanément.

## État réel de la mission

**Audit technique partiel approfondi, non certification complète.** La cartographie couvre 36 modules métier, 32 pages, 107 routes API et 1 074 contrôles JSX (dont 689 occurrences textuelles de onClick). Elle ne signifie pas que chaque bouton a été actionné. Les 20 constats ci-dessous reposent sur lecture ciblée, tests de gestionnaires ou lectures HTTP. Les autres zones sont seulement inventoriées.

Branche locale : `test`. Environnement distant consulté : `https://xyratest1-xi.vercel.app` uniquement. Aucune écriture en base distante, aucun email, appel, achat, paiement, signature ou déploiement. Aucun secret affiché.

## Vérifications et preuves

- 35 lectures HTTP anonymes conservées dans [http.json](http.json). Pages statiques publiques : statuts seulement, sans preuve de bon fonctionnement de leur interface.
- 7 anomalies reproduites en exécutant les gestionnaires réels avec une base simulée ; programme et résultats dans `/private/tmp/xyra-audit-2026-11-21/`. Les quatre premières reproductions précèdent les corrections.
- Lot Sessions : 2 tests rouges avant correction ; 11 tests verts après correction (proxy, création de session et connexion avec/sans 2FA). Commande : `node --test tests/security-sessions.test.mjs`.
- TypeScript : 3 533 diagnostics dans 41 fichiers. Une partie provient de fichiers générés `.next`. Ce nombre n’est pas un nombre de bugs utilisateurs distincts.
- ESLint initial : 1 369 erreurs. Les deux erreurs introduites dans le fichier de test ont été corrigées ; le contrôle ciblé tests/proxy/sessions ne contient aucune erreur. Le formulaire login conserve ses 3 erreurs `no-explicit-any` préexistantes.
- `next.config.ts` contient `typescript.ignoreBuildErrors: true` : une compilation réussie ne validerait pas le typage.
- Build initial bloqué le 21 novembre. Après mise à jour ciblée du 22 novembre : build webpack isolé réussi sous Next.js 16.4.6 ; contrôle TypeScript séparé toujours en échec avec les mêmes diagnostics. Voir la [preuve de mise à jour](mise-a-jour-next-2026-11-22.md).
- Scan limité des fichiers suivis : aucune clé Anthropic longue, clé Stripe live, clé privée ou référence service_role dans un composant client détectée par les signatures choisies ; aucun `.env*` suivi. Pas de conclusion sur l’historique Git ou tous les formats de secrets.
- Supabase TEST : le connecteur refuse `get_project` pour manque de permission. Schéma réel, RLS, contraintes uniques et Storage non vérifiés. Aucune commande SQL exécutée.
- Navigateur : accès d’automatisation indisponible/instable ; pas de recette connectée visuelle, clavier, mobile ou lecteur d’écran.
- Audit npm complété le 22 novembre après autorisation explicite de transmission : 34 paquets affectés avant mise à jour ; après passage local de Next.js/ESLint Next à 16.4.6 : 33 (0 critique, 18 élevés, 15 modérés). Voir le [complément dépendances](dependances-2026-11-22.md). Aucun `audit fix`. Installation ciblée autorisée et réalisée le 22 novembre sans scripts ; non déployée.

## Constats prioritaires

### 1. P1 — Le jeton d’inscription est refusé pour une adresse email valide

**Preuve :** [app/api/registration-intent/route.ts:42](../../../app/api/registration-intent/route.ts#L42). Reproduction locale conservée dans `/private/tmp/xyra-audit-2026-11-21/registration-reproduction.json`.

**Problème et conséquence :** le jeton signé contient `email.timestamp.uuid.signature`. Le validateur découpe sur chaque point, puis suppose que `parties[0]` est l’email entier et `parties[1]` la date. Toute adresse acceptée contenant un point voit ses morceaux confondus avec les séparateurs. Un jeton généré pour `audit@example.com` puis vérifié immédiatement retourne `false`. La finalisation d’inscription dépend de ce validateur.

**Correctif minimal proposé :** lire timestamp et UUID depuis la fin du payload, puis recomposer l’email avec les morceaux précédents. Conserver la signature et les contrôles temporels. Tests : email simple et sous-domaines, signature altérée, expiration et email différent.

**État :** reproduit sur les fonctions réelles avec secret factice et sans réseau ; non corrigé.

### 2. P1 — Sessions : contrôle du propriétaire et gestion des erreurs


**Preuve :** [proxy.ts:154](../../../proxy.ts#L154).

**Problème et conséquence :** Avec un jeton utilisateur A et un cookie de session actif B, le proxy ne vérifiait pas le propriétaire de la session. Il faut déjà posséder les deux jetons ; ce défaut seul ne fournit pas une connexion anonyme.

**Correctif minimal proposé :** Filtrer aussi par user_id authentifié.

**État :** Corrigé localement ; test de refus A/B passant, non déployé.

**Défaut associé à la création et à la connexion :**


**Preuve :** [app/api/sessions/route.ts:94](../../../app/api/sessions/route.ts#L94).

**Problème et conséquence :** Une insertion refusée par la base produisait un succès et un cookie inexistant en base. Les deux branches de connexion redirigeaient même après un HTTP d’échec.

**Correctif minimal proposé :** Refuser sans cookie en cas d’erreur ; vérifier la réponse dans app/login/page.tsx.

**État :** Corrigé localement ; tests API et connexion avec/sans 2FA passants, non déployé.

### 3. P1 — La connexion administrateur boucle et ne crée pas la session requise

**Preuve :** [proxy.ts:98](../../../proxy.ts#L98).

**Problème et conséquence :** HTTP TEST : /admin/login répond 307 vers lui-même sans cookie. Le matcher couvre /admin/login. Même si le formulaire était accessible, app/admin/login/page.tsx ne crée pas de session_id ni ne suit le parcours 2FA exigé par le proxy.

**Correctif minimal proposé :** Rendre seulement la page de connexion publique et réutiliser le parcours de connexion complet pour l’administrateur.

**État :** Observé sur TEST + lecture du code ; non corrigé.

### 4. P1 — La sauvegarde du profil contourne la vérification 2FA et le rôle

**Preuve :** [app/api/profil-entreprise/route.ts:84](../../../app/api/profil-entreprise/route.ts#L84).

**Problème et conséquence :** La route entière est dans API_OUVERTES. La sauvegarde exige seulement un jeton Supabase et une appartenance tenant ; elle ne vérifie ni preuve 2FA, ni session active, ni droit de modifier la société. Un membre autorisé au tenant peut changer sa raison sociale et son adresse.

**Correctif minimal proposé :** Ne laisser publique que la vérification SIRET ; protéger la sauvegarde avec session complète et rôle autorisé.

**État :** Gestionnaire exécuté avec base simulée : écriture acceptée ; aucune écriture distante.

### 5. P1 — Un membre peut remplacer la configuration IA ou WhatsApp de l’entreprise

**Preuve :** [app/api/whatsapp-config/route.ts:35](../../../app/api/whatsapp-config/route.ts#L35).

**Problème et conséquence :** whatsapp-config et ia-config acceptent une appartenance tenant sans vérifier owner/Admin. Un salarié membre du tenant peut désactiver WhatsApp, remplacer ses identifiants ou supprimer la clé IA.

**Correctif minimal proposé :** Réutiliser estAutoriseGererEquipe avant les mutations des deux routes.

**État :** Confirmé dans le code ; rôles réels non recettés.

### 6. P1 — Le droit de paiement ne protège pas la modification de l’IBAN fournisseur

**Preuve :** [app/api/fournisseurs/route.ts:42](../../../app/api/fournisseurs/route.ts#L42).

**Problème et conséquence :** commander est réservé owner/Admin, mais modifier permet à tout membre ayant accès au module de remplacer l’IBAN de la fiche. Le paiement suivant utilise cet IBAN.

**Correctif minimal proposé :** Restreindre les modifications d’IBAN et les autres champs sensibles au même rôle autorisé.

**État :** Confirmé dans le code ; aucun paiement exécuté.

### 7. P1 — Les droits des sociétés peuvent être modifiés sans rôle administrateur

**Preuve :** [app/api/multi-societes/route.ts:148](../../../app/api/multi-societes/route.ts#L148).

**Problème et conséquence :** set_access/remove_access vérifient que la société appartient au tenant, puis écrivent company_access sans vérifier le rôle du membre demandeur ni valider le rôle fourni.

**Correctif minimal proposé :** Exiger un rôle autorisé pour gérer les accès et autoriser explicitement les rôles acceptables.

**État :** Confirmé dans le code ; effet sur les autres lectures company_access à recetter.

### 8. P1 — Le webhook WhatsApp accepte les messages sans signature si le secret manque

**Preuve :** [app/api/webhook/route.ts:117](../../../app/api/webhook/route.ts#L117).

**Problème et conséquence :** Lorsque WHATSAPP_APP_SECRET est absent, la route publique journalise un avertissement puis traite le JSON. Un appel forgé peut alors déclencher messages, IA et écritures. La présence du secret dans TEST/PROD n’a pas été vérifiée.

**Correctif minimal proposé :** Refuser le traitement si le secret est absent, comme le fait déjà le webhook Vapi.

**État :** Défaut conditionnel confirmé dans le code ; aucun message forgé envoyé.

### 9. P1 — WhatsApp peut rattacher un message à la conversation d’une autre entreprise

**Preuve :** [app/api/webhook/route.ts:206](../../../app/api/webhook/route.ts#L206).

**Problème et conséquence :** Si le numéro récepteur est inconnu, introuvable ou celui de la plateforme, tenantRecepteur reste null. La recherche de conversation devient globale et prend le premier téléphone dont les neuf derniers chiffres correspondent. Les historiques conduit sont également cherchés sans tenant.

**Correctif minimal proposé :** Résoudre explicitement le destinataire avant traitement ; conserver un périmètre de plateforme distinct et filtrer les conversations par entreprise.

**État :** Confirmé dans le code ; nécessité de données TEST de deux entreprises pour validation distante.

### 10. P1 — La preuve de vérification d’un contrat survit au renvoi ou à l’annulation

**Preuve :** [app/api/contrats/route.ts:225](../../../app/api/contrats/route.ts#L225).

**Problème et conséquence :** envoyer change le lien et le code sans effacer code_verifie_a. signer accepte tout statut autre que signe dès que cette date existe : un document annulé ou renvoyé déjà vérifié reste signable avec son lien. La preuve de vérification est partagée au niveau du contrat.

**Correctif minimal proposé :** Réinitialiser la vérification au renvoi, invalider les liens annulés et limiter la signature au statut attendu avec preuve liée à la tentative.

**État :** Confirmé dans le code ; aucun contrat signé pendant l’audit.

### 11. P1 — La limite des essais du code de contrat est contournable en parallèle

**Preuve :** [app/api/contrats/route.ts:203](../../../app/api/contrats/route.ts#L203).

**Problème et conséquence :** Plusieurs requêtes simultanées peuvent lire le même compteur puis écrire toutes la même valeur : la limite de cinq essais n’est pas atomique. Le code est aussi généré avec Math.random et conservé en clair.

**Correctif minimal proposé :** Réutiliser le comptage conditionnel déjà présent dans /api/2fa et crypto.randomInt ; protéger le code stocké.

**État :** Analyse de concurrence du code ; aucun essai de force brute distant.

### 12. P1 — Une dépense carte remplace le cumul existant

**Preuve :** [app/api/cartes/route.ts:133](../../../app/api/cartes/route.ts#L133).

**Problème et conséquence :** ajouter_transaction met solde au montant de la dernière transaction. Avec un cumul de 100 et un débit de 20, le gestionnaire écrit 20 au lieu de 120 ; il ignore aussi le sens pour cette mise à jour.

**Correctif minimal proposé :** Calculer le cumul selon le sens, avec validation du montant et écriture atomique.

**État :** Reproduit sur le vrai gestionnaire avec base simulée ; non corrigé.

### 13. P1 — Approuver deux fois une transaction la compte deux fois

**Preuve :** [app/api/cartes/route.ts:141](../../../app/api/cartes/route.ts#L141).

**Problème et conséquence :** Aucun contrôle du statut actuel ni transition conditionnelle. Deux approbations successives ajoutent deux fois 20 au cumul initial de 100 : résultat 140 au lieu de 120. Aucun rôle spécifique n’est exigé pour l’approbation.

**Correctif minimal proposé :** Réserver l’approbation au rôle autorisé ; rendre la transition et le mouvement comptable atomiques et idempotents.

**État :** Reproduit sur le vrai gestionnaire avec base simulée ; non corrigé.

### 14. P1 — Un transfert de stock refusé peut déjà avoir débité la source

**Preuve :** [app/api/stock/route.ts:139](../../../app/api/stock/route.ts#L139).

**Problème et conséquence :** La source est écrite avant la validation de destination. Une source à 10 passe à 7, puis la route renvoie 400 si la destination manque. Les autres écritures ne sont pas transactionnelles et certains résultats sont ignorés.

**Correctif minimal proposé :** Valider d’abord les emplacements et leur entreprise ; traiter ensuite l’atomicité de source/destination/historique.

**État :** Reproduit sur le vrai gestionnaire avec base simulée ; validation préalable des emplacements corrigée localement après accord ; 7 tests Stock passants. L’atomicité et les écritures concurrentes restent à traiter.

### 15. P1 — La consolidation compte deux fois les factures encaissées

**Preuve :** [app/api/multi-societes/route.ts:63](../../../app/api/multi-societes/route.ts#L63).

**Problème et conséquence :** Le webhook facture inscrit le paiement dans le Wallet. La consolidation additionne ensuite les entrées Wallet et les factures payées. Une facture de 100 présente dans les deux donne 200 de CA. Les taux sont également codés en dur, sans date.

**Correctif minimal proposé :** Définir une seule source pour le CA ou exclure explicitement les doublons ; séparer la correction des taux.

**État :** Double comptage reproduit sur le vrai gestionnaire avec base simulée ; non corrigé.

### 16. P1 — La devise choisie par le client peut changer le prix réel du paiement

**Preuve :** [app/api/create-checkout-flutterwave/route.ts:26](../../../app/api/create-checkout-flutterwave/route.ts#L26).

**Problème et conséquence :** Le tarif EUR est converti uniquement si currency vaut XOF ; toute autre devise reprend la même valeur numérique. Un abonnement à 249 EUR peut ainsi être demandé à 249 XAF. Le webhook active le plan sur statut successful sans comparer le montant/devise au tarif attendu. La boutique accepte aussi une devise client sans conversion cohérente côté Stripe.

**Correctif minimal proposé :** Autoriser les seules devises gérées et calculer le montant serveur ; vérifier montant, devise et référence avant activation.

**État :** Confirmé dans le code ; aucun checkout ni paiement créé.

### 17. P1 — Un webhook de commande rejoué décrémente de nouveau le stock

**Preuve :** [app/api/stripe-webhook/route.ts:201](../../../app/api/stripe-webhook/route.ts#L201).

**Problème et conséquence :** Les handlers Stripe et Flutterwave marquent la commande payée puis sortent les articles à chaque livraison de l’événement. Aucun garde de traitement unique n’est présent sur cette branche ; les fournisseurs peuvent relivrer les événements.

**Correctif minimal proposé :** Dédupliquer l’événement ou effectuer une transition atomique en_attente→payée avant l’unique sortie de stock.

**État :** Confirmé dans les deux handlers ; contraintes de base non accessibles, donc garanties DB inconnues.

### 18. P1 — La page /prospection renvoie une erreur serveur

**Preuve :** [app/prospection/page.tsx:11](../../../app/prospection/page.tsx#L11).

**Problème et conséquence :** Le fichier page.tsx contient des gestionnaires HTTP GET/POST et aucun composant exporté par défaut. TypeScript le signale et GET /prospection renvoie 500 sur TEST. Le module dashboard utilise séparément /api/prospection.

**Correctif minimal proposé :** Vérifier les liens vers cette ancienne page puis la remplacer par le composant attendu ou une redirection autorisée ; retirer ses anciens handlers uniquement après validation.

**État :** HTTP 500 observé + diagnostic TypeScript ; non corrigé.

### 19. P2 — Des contrôles visibles n’exécutent aucune action réelle

**Preuve :** [app/modules/PageCartes.tsx:260](../../../app/modules/PageCartes.tsx#L260).

**Problème et conséquence :** Cartes : Refuser déclenche seulement un toast ; onglet Sécurité avec champs sans sauvegarde et interrupteurs sans gestionnaire. Scoring : les quatre boutons de filtre ont un onClick vide. Les numéros de carte sont générés localement, sans émetteur bancaire dans la route de création.

**Correctif minimal proposé :** Brancher les actions attendues ou afficher clairement leur indisponibilité, selon décision produit. Ne pas présenter des protections comme actives sans application serveur.

**État :** Confirmé dans le code ; rendu, clavier et lecteur d’écran non testés.

### 20. P2 — L’API présentée aux utilisateurs ne correspond pas au serveur actuel

**Preuve :** [app/modules/PageAPI.tsx:24](../../../app/modules/PageAPI.tsx#L24).

**Problème et conséquence :** La documentation liste /api/v1/*, absents de l’arbre des routes. Le proxy renvoie 401 avant résolution, ce qui ne prouve pas leur existence. Le texte affirme que la clé ne sera visible qu’une fois, mais GET renvoie key_value et le bouton œil la révèle ; aucun rôle spécifique ne protège ce GET. Un taux de succès nul devient 100 via d.tauxSucces||100.

**Correctif minimal proposé :** Aligner la documentation sur les endpoints implémentés ; réserver les secrets aux administrateurs et décider de leur cycle de vie ; utiliser ?? pour préserver le zéro.

**État :** Confirmé dans le code ; consommation externe par clé non opérationnellement vérifiée.

## Parcours cartographiés, module par module

Tous les contrôles sont référencés dans [controles.csv](controles.csv) avec module, ligne, événement, libellé statique lorsqu’il existe et gestionnaire. « Inventorié » n’équivaut pas à « testé ». L’inventaire des routes et actions est dans [inventaire.json](inventaire.json).

| Module | Occurrences onClick | Routes appelées | Niveau de preuve |
|---|---:|---|---|
| PageAPI.tsx | 17 | `/api/api-xyra`, `/api/v1`, `/api/v1/analytique`, `/api/v1/clients`, `/api/v1/clients/`, `/api/v1/deals`, `/api/v1/factures`, `/api/v1/wallet/solde`, `/api/v1/wallet/virement` | Documentation, clés et actions relues |
| PageAccueil.tsx | 5 | `/api/brief-ia`, `/api/charges`, `/api/crm`, `/api/factures`, `/api/planning-missions`, `/api/signalements`, `/api/tenant-info`, `/api/wallet` | Inventaire statique ; parcours connecté à vérifier |
| PageAnalytique.tsx | 4 | `/api/analytique` | Inventaire statique ; parcours connecté à vérifier |
| PageAnnuaire.tsx | 10 | `/api/annuaire`, `/api/chat` | Inventaire statique ; parcours connecté à vérifier |
| PageCRM.tsx | 15 | `/api/crm` | Inventaire statique ; parcours connecté à vérifier |
| PageCartes.tsx | 14 | `/api/cartes` | Gestionnaires reproduits + lecture ciblée |
| PageChat.tsx | 36 | `/api/chat`, `/api/stock` | Inventaire statique ; parcours connecté à vérifier |
| PageClients.tsx | 14 | `/api/clients` | CRUD et enrichissement relus |
| PageClubAffaires.tsx | 27 | `/api/chat`, `/api/club`, `/api/club-deals`, `/api/club-observateur`, `/api/club-paiement`, `/api/contrats`, `/api/evenements` | Inventaire statique ; parcours connecté à vérifier |
| PageCompta.tsx | 4 | `/api/factures`, `/api/notefrais`, `/api/wallet` | Inventaire statique ; parcours connecté à vérifier |
| PageConversationsWhatsapp.tsx | 5 | `/api/conversations-whatsapp` | Webhook entrant relu ; interface non recettée |
| PageDeals.tsx | 26 | `/api/deals`, `/api/devis` | Inventaire statique ; parcours connecté à vérifier |
| PageDeploiementTenant.tsx | 23 | `/api/deploiement` | Inventaire statique ; parcours connecté à vérifier |
| PageDevis.tsx | 26 | `/api/branding`, `/api/devis`, `/api/devis/notify`, `/api/factures`, `/api/produits-catalogue`, `/api/services-catalogue`, `/api/whoami` | Inventaire statique ; parcours connecté à vérifier |
| PageEquipe.tsx | 83 | `/api/absences`, `/api/chat`, `/api/contrats`, `/api/equipe`, `/api/pulse-bienetre`, `/api/recrutement`, `/api/whoami` | Inventaire statique ; parcours connecté à vérifier |
| PageEvenements.tsx | 15 | `/api/evenements` | Inventaire statique ; parcours connecté à vérifier |
| PageFacturation.tsx | 11 | `/api/clients`, `/api/factures`, `/api/marges-cibles`, `/api/services-catalogue` | Inventaire statique ; parcours connecté à vérifier |
| PageFormation.tsx | 20 | `/api/equipe` | Inventaire statique ; parcours connecté à vérifier |
| PageFournisseurs.tsx | 6 | `/api/fournisseurs` | CRUD et parcours paiement/IBAN relus |
| PageInvestissement.tsx | 15 | `/api/charges`, `/api/fournisseurs`, `/api/investissement` | Inventaire statique ; parcours connecté à vérifier |
| PageMultiSocietes.tsx | 12 | `/api/multi-societes` | Consolidation reproduite + droits relus |
| PageNoteFrais.tsx | 14 | `/api/justificatif`, `/api/notefrais`, `/api/ocr` | Inventaire statique ; parcours connecté à vérifier |
| PageNotifications.tsx | 9 | `/api/notifications` | Inventaire statique ; parcours connecté à vérifier |
| PageOverview.tsx | 7 | `/api/clients`, `/api/deals`, `/api/devis`, `/api/factures`, `/api/ia`, `/api/partenaires`, `/api/tresorerie`, `/api/wallet` | Inventaire statique ; parcours connecté à vérifier |
| PagePartenaires.tsx | 31 | `/api/partenaires` | Inventaire statique ; parcours connecté à vérifier |
| PagePlanning.tsx | 39 | `/api/absences`, `/api/biens`, `/api/equipe`, `/api/feuilles-heures`, `/api/planning-missions`, `/api/position`, `/api/signalements` | Inventaire statique ; parcours connecté à vérifier |
| PageProspection.tsx | 16 | `/api/crm`, `/api/entreprises-recherche`, `/api/prospection`, `/api/relance` | Lecture ciblée ; exemples désormais étiquetés |
| PageRevendeur.tsx | 5 | `/api/revendeur` | Inventaire statique ; parcours connecté à vérifier |
| PageScoring.tsx | 21 | `/api/scoring` | Filtre vide repéré |
| PageServices.tsx | 16 | `/api/produits-catalogue`, `/api/services-catalogue`, `/api/stock` | Inventaire statique ; parcours connecté à vérifier |
| PageSettings.tsx | 63 | `/api/2fa`, `/api/branding`, `/api/change-password`, `/api/create-checkout`, `/api/create-checkout-flutterwave`, `/api/domaine`, `/api/equipe`, `/api/ia-config`, `/api/integrations`, `/api/notifications`, `/api/paiements-historique`, `/api/profil-entreprise`, `/api/rgpd`, `/api/secteur`, `/api/sessions`, `/api/tenant-info`, `/api/tickets`, `/api/whatsapp-config`, `/api/whoami` | Routes session/profil/config relues ; UI non recettée |
| PageSignatures.tsx | 22 | `/api/contrats` | Cycle serveur de signature relu |
| PageStock.tsx | 19 | `/api/stock` | Gestionnaire reproduit + lecture ciblée |
| PageTresorerie.tsx | 11 | `/api/tresorerie` | Inventaire statique ; parcours connecté à vérifier |
| PageWallet.tsx | 17 | `/api/devis`, `/api/equipe`, `/api/factures`, `/api/wallet`, `/api/wallet-objectifs` | Inventaire statique ; parcours connecté à vérifier |
| PageWalletMembres.tsx | 11 | `/api/wallet-membres` | Inventaire statique ; parcours connecté à vérifier |

## Contrôles positifs observés

- Sans connexion, les API Clients, Cartes, Stock, Tickets, Sessions et API Xyra testées répondent 401. L’ancien `admin=true` ne donne pas accès aux tickets anonymement.
- Changement d’entreprise : l’appartenance du tenant demandé est contrôlée. Plusieurs routes sensibles réutilisent déjà les filtres tenant et les helpers de rôle (RH, Wallet, IBAN).
- Les clés d’intégration et jetons WhatsApp ne sont pas renvoyés en clair par leurs routes GET dédiées. Cela ne couvre pas la route API Xyra signalée au constat 20.
- Les chiffres LinkedIn d’exemple sont désormais explicitement étiquetés dans le module. Le constat de l’audit d’octobre sur des métriques non étiquetées ne doit pas être repris sans cette précision.
- Le webhook Vapi refuse l’absence de secret ; la route d’envoi d’email historique répond désormais 410 dans le code.

## Corrections livrées localement

- `proxy.ts` : session active filtrée par utilisateur authentifié.
- `app/api/sessions/route.ts` : erreur d’insertion → HTTP 500, sans cookie.
- `app/login/page.tsx` : aucune redirection après erreur de création de session, avec ou sans 2FA.
- `tests/security-sessions.test.mjs` : 11 cas sans réseau et sans nouvelle dépendance.
- `app/api/stock/route.ts` : existence et appartenance des emplacements vérifiées avant toute écriture ; destination obligatoire vérifiée avant débit. Les autres écritures restent non transactionnelles.
- `tests/stock-transfers.test.mjs` : 7 cas (absence, inconnue, autre entreprise, erreur de base et transferts valides via les deux actions).
- Aucune opération Git de transfert ; aucun déploiement ni migration. Le constat 2 et la partie corrigée du constat 14 restent présents sur TEST tant que le correctif n’y est pas déployé et recetté.

## Suite de recette nécessaire

1. Recetter sur TEST les correctifs Sessions et Stock après déploiement explicitement autorisé. Les 18 tests locaux passent ; aucune modification n’est encore déployée.
2. Corriger le jeton d’inscription en priorité et les rôles/routes publiques, puis signatures et communications avant des essais avec données sensibles.
3. Corriger l’exactitude des montants, les doubles traitements de paiement et les écritures concurrentes avec contraintes/transactions vérifiées sur TEST.
4. Ouvrir une session de recette TEST et tester les contrôles inventoriés : état initial, saisie invalide, succès, erreur serveur, rechargement, double clic, rôles owner/Admin/salarié et isolation d’une deuxième entreprise.
5. Tester les paiements uniquement avec moyens sandbox et les communications avec destinataires de test explicitement autorisés.
6. Reprendre la construction produit à partir de la feuille de route validée après sécurisation des parcours existants.

**Verdict :** corriger les contrôles d’accès et l’intégrité des données avant extension fonctionnelle. La cartographie est livrée ; la recette bouton par bouton reste ouverte.

**Non vérifié :** parcours authentifiés complets, permissions DB réelles, efficacité réelle des cartes bancaires, virements, fournisseurs externes, charge, historique Git et exploitabilité réelle des dépendances signalées.

Référence technique consultée pour les retours `error` d’insertion : [documentation Supabase insert](https://supabase.com/docs/reference/javascript/insert).
