// Chiffre d'affaires : UNE seule regle pour toutes les pages (Accueil, Vue d'ensemble, Compta,
// Analytique, Multi-societes, Investissement, Tresorerie).
//
//   CA = entrees d'argent confirmees du Wallet
//      + factures payees dont l'encaissement n'est pas deja dans le Wallet.
//
// Quand une facture est payee par Stripe, le webhook cree une entree Wallet "Facture ..." dont
// la reference (ref) est le numero de la facture : cette facture ne doit pas etre comptee une
// seconde fois. Une facture passee "payee" a la main (virement recu hors Xyra) compte, elle.
// Montants bruts (TTC, avant commission Xyra) : c'est du chiffre d'affaires, pas un solde.
// Multi-devises : chaque entree garde sa devise (ligne Wallet : devise, facture : devise de son
// snapshot, EUR par defaut). Avec une cible { vers, conv }, chaque montant est converti dans la
// devise visee avant d'etre additionne ; sans cible, montants inchanges (comportement d'avant).
// Utilisable cote navigateur et cote serveur.

import { deviseFacture, type Conversion } from './pays';

export type TxCA = {
  type?: string | null;
  statut?: string | null;
  montant?: number | string | null;
  methode?: string | null;
  libelle?: string | null;
  ref?: string | null;
  created_at?: string | null;
  devise?: string | null;
};

export type FactureCA = {
  numero?: string | null;
  statut?: string | null;
  montant_ttc?: number | string | null;
  date_emission?: string | null;
  created_at?: string | null;
  tenant_snapshot?: { devise?: string | null } | null;
};

/** Devise d'arrivee et fonction de conversion (taux fixes a l'ecran, taux du jour cote serveur). */
export type CibleDevise = { vers: string; conv: Conversion };

/** Devise d'une ligne du Wallet (EUR si absente). */
export function deviseTx(t: { devise?: string | null } | null | undefined): string {
  return String(t?.devise || 'EUR').toUpperCase();
}

/** Montant ramene dans la devise cible ; inchange sans cible ou si la devise est deja la bonne. */
export function versCible(montant: number, devise: string, cible?: CibleDevise): number {
  if (!cible) return montant;
  const v = String(cible.vers || 'EUR').toUpperCase();
  return devise === v ? montant : cible.conv(montant, devise, v);
}

/** Numeros des factures dont le paiement Stripe est deja une entree du Wallet. */
export function refsFacturesDansWallet(wallet: TxCA[]): Set<string> {
  return new Set(wallet
    .filter(t => t.type === 'entree' && t.methode === 'stripe' && String(t.libelle || '').startsWith('Facture') && t.ref)
    .map(t => String(t.ref)));
}

/** Entrees du Wallet qui comptent dans le CA. */
export function entreesWalletCA<T extends TxCA>(wallet: T[]): T[] {
  return wallet.filter(t => t.type === 'entree' && t.statut === 'confirmé');
}

/** Facture entre deux societes du meme groupe (serie FI-, Multi-Societes). */
export function estFactureIntragroupe(f: FactureCA): boolean {
  return String(f.numero || '').startsWith('FI-');
}

/** Factures payees qui comptent dans le CA (celles deja encaissees via le Wallet sont exclues).
 *  Une facture intragroupe n'est jamais du CA : l'argent reste dans le groupe. Le CA propre a
 *  chaque societe qui l'inclut est calcule a part dans Multi-Societes. */
export function facturesPayeesHorsWallet<F extends FactureCA>(factures: F[], wallet: TxCA[]): F[] {
  const refs = refsFacturesDansWallet(wallet);
  return factures.filter(f => f.statut === 'payée' && !estFactureIntragroupe(f) && !(f.numero && refs.has(String(f.numero))));
}

export type EncaissementCA<T, F> =
  | { source: 'wallet'; date: Date; montant: number; devise: string; tx: T }
  | { source: 'facture'; date: Date; montant: number; devise: string; facture: F };

/** Tous les encaissements qui forment le CA, chacun compte une seule fois.
 *  devise = devise d'origine ; montant = converti dans cible.vers si une cible est donnee. */
export function encaissementsCA<T extends TxCA, F extends FactureCA>(wallet: T[], factures: F[], cible?: CibleDevise): EncaissementCA<T, F>[] {
  return [
    ...entreesWalletCA(wallet).map(tx => { const devise = deviseTx(tx); return { source: 'wallet' as const, date: new Date(tx.created_at || 0), montant: versCible(Number(tx.montant || 0), devise, cible), devise, tx }; }),
    ...facturesPayeesHorsWallet(factures, wallet).map(facture => { const devise = deviseFacture(facture); return { source: 'facture' as const, date: new Date(facture.date_emission || facture.created_at || 0), montant: versCible(Number(facture.montant_ttc || 0), devise, cible), devise, facture }; }),
  ];
}

/** CA total, ou sur une periode [debut, fin[ si elle est donnee (dans cible.vers si une cible est donnee). */
export function totalCA(wallet: TxCA[], factures: FactureCA[], debut?: Date, fin?: Date, cible?: CibleDevise): number {
  return encaissementsCA(wallet, factures, cible)
    .filter(e => (!debut || e.date >= debut) && (!fin || e.date < fin))
    .reduce((a, e) => a + e.montant, 0);
}
