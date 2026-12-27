// Bilan d'ouverture (etape 3e « Xyra, ton propre comptable »).
// Fichier sans dependance : navigateur et serveur.
//
// Quand une entreprise arrive d'un autre comptable, Xyra ne recalcule pas son passe : on choisit la
// date de debut de la compta dans Xyra (1er jour d'un mois, en general le debut de l'exercice) et on
// reprend les soldes du dernier bilan de l'ancien comptable (banque, clients, fournisseurs, capital,
// emprunts...). Xyra en fait l'ecriture d'a-nouveaux (journal AN), datee du jour de debut.
// - Les documents dates d'avant ce jour ne passent plus en comptabilite : leurs soldes sont dans le
//   bilan d'ouverture (sinon ils compteraient deux fois).
// - Les biens achetes avant ce jour entrent par le bilan d'ouverture avec leurs amortissements deja
//   passes (app/lib/immobilisations.ts, repriseImmo) : leurs lignes s'ajoutent toutes seules.
// - L'ecriture n'est passee que si elle est equilibree ; sinon le robot le signale.

import type { PlanComptable } from './pays';
import { baseImmo, comptesDuBien, immoActive, repriseImmo, type Immobilisation } from './immobilisations';

export type LigneOuverture = {
  compte?: string | null;
  libelle?: string | null;
  aux?: string | null;     // code du tiers (client ou fournisseur), facultatif
  lib_aux?: string | null; // nom du tiers
  debit?: number | string | null;
  credit?: number | string | null;
};
export type OuvertureCompta = {
  id?: string | null;
  date_debut?: string | null;
  lignes?: LigneOuverture[] | null;
  valide_le?: string | null;
  valide_par_email?: string | null;
  updated_at?: string | null;
} | null | undefined;

const n = (v: unknown) => { const x = Number(v); return isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round(v * 100) / 100;
const DATE_RE = /^\d{4}-\d{2}-01$/;
export const MAX_LIGNES_OUVERTURE = 300;

/** Date de debut de la compta dans Xyra (AAAA-MM-01), ou null si aucun bilan d'ouverture. */
export function debutCompta(o: OuvertureCompta): string | null {
  const d = String(o?.date_debut || '').slice(0, 10);
  return DATE_RE.test(d) && !isNaN(new Date(`${d}T12:00:00`).getTime()) ? d : null;
}

/** Compte du plan : 3 a 8 chiffres, classes 1 a 5 (le bilan ; les comptes 6 et 7 sont soldes a la cloture). */
export const compteOuvertureValide = (c: unknown) => /^[1-5]\d{2,7}$/.test(String(c ?? '').trim());

export type LigneAN = { compte: string; libCompte: string; aux?: string; libAux?: string; debit: number; credit: number; auto?: boolean };

type AchatBase = { id?: string | null; montant_ht?: number | string | null; montant_ttc?: number | string | null; montant_tva?: number | string | null };

/** Lignes ajoutees par Xyra : chaque bien achete avant le debut, sa valeur et ses amortissements deja passes. */
export function lignesBiensRepris(immos: Immobilisation[], achats: Map<string, AchatBase>, plan: PlanComptable, debut: string): LigneAN[] {
  const res: LigneAN[] = [];
  for (const immo of immos) {
    if (!immo.id || !immoActive(immo)) continue;
    const achat = immo.achat_id ? achats.get(String(immo.achat_id)) : undefined;
    if (immo.achat_id && !achat) continue;
    const base = baseImmo(immo, achat);
    const rep = repriseImmo(immo, base, plan, debut);
    if (!rep.repris || rep.horsCompta) continue;
    const c = comptesDuBien(immo, plan);
    const lib = String(immo.libelle || 'Bien').slice(0, 80);
    res.push({ compte: c.immo[0], libCompte: `${c.immo[1]} — ${lib}`.slice(0, 120), debit: base, credit: 0, auto: true });
    if (rep.anterieur > 0) res.push({ compte: c.amort[0], libCompte: `${c.amort[1]} — ${lib}`.slice(0, 120), debit: 0, credit: rep.anterieur, auto: true });
  }
  return res;
}

export type BilanOuverture = {
  debut: string;
  lignes: LigneAN[];      // saisies puis ajoutees par Xyra (biens)
  totalDebit: number;
  totalCredit: number;
  ecart: number;          // debit - credit (0 = equilibre)
  equilibre: boolean;
  valide: boolean;        // valide par le cabinet
  comptesEnDouble: string[]; // compte saisi a la main ET venant d'un bien repris (compte deux fois ?)
};

/** Etat du bilan d'ouverture : lignes, totaux, equilibre. null sans bilan d'ouverture. */
export function etatOuverture(o: OuvertureCompta, immos: Immobilisation[], achats: Map<string, AchatBase>, plan: PlanComptable): BilanOuverture | null {
  const debut = debutCompta(o);
  if (!debut) return null;
  const saisies: LigneAN[] = [];
  for (const l of (o?.lignes || []).slice(0, MAX_LIGNES_OUVERTURE)) {
    const compte = String(l?.compte || '').trim();
    const debit = r2(Math.max(0, n(l?.debit))), credit = r2(Math.max(0, n(l?.credit)));
    if (!compte || (!debit && !credit)) continue;
    const aux = String(l?.aux || '').trim().slice(0, 17);
    saisies.push({ compte, libCompte: String(l?.libelle || 'Solde repris').slice(0, 120), ...(aux ? { aux, libAux: String(l?.lib_aux || aux).slice(0, 80) } : {}), debit, credit });
  }
  const biens = lignesBiensRepris(immos, achats, plan, debut);
  const lignes = [...saisies, ...biens];
  const totalDebit = r2(lignes.reduce((s, l) => s + l.debit, 0));
  const totalCredit = r2(lignes.reduce((s, l) => s + l.credit, 0));
  const ecart = r2(totalDebit - totalCredit);
  const comptesBiens = new Set(biens.map(l => l.compte));
  return {
    debut, lignes, totalDebit, totalCredit, ecart,
    equilibre: lignes.length >= 2 && Math.abs(ecart) < 0.01,
    valide: !!o?.valide_le,
    comptesEnDouble: [...new Set(saisies.filter(l => comptesBiens.has(l.compte)).map(l => l.compte))],
  };
}

export type EcritureAN = { journal: 'AN'; libJournal: string; date: Date; piece: string; libelle: string; lignes: LigneAN[]; source: { type: string; id: string } };

/** Ecriture d'a-nouveaux (journal AN, au jour de debut), seulement si le bilan d'ouverture est equilibre. */
export function ecritureOuverture(o: OuvertureCompta, immos: Immobilisation[], achats: Map<string, AchatBase>, plan: PlanComptable): EcritureAN | null {
  const b = etatOuverture(o, immos, achats, plan);
  if (!b || !b.equilibre) return null;
  return {
    journal: 'AN', libJournal: 'A-nouveaux', date: new Date(`${b.debut}T12:00:00`), piece: `AN-${b.debut.slice(0, 4)}${b.debut.slice(5, 7)}`,
    libelle: `Bilan d'ouverture au ${b.debut.slice(8, 10)}/${b.debut.slice(5, 7)}/${b.debut.slice(0, 4)}`,
    lignes: b.lignes.map(l => ({ ...l })), source: { type: 'ouverture', id: String(o?.id || b.debut) },
  };
}

/** Une date (AAAA-MM-JJ ou horodatage) est-elle d'avant le debut de la compta dans Xyra ? */
export const avantDebut = (date: unknown, debut: string | null) => !!debut && !!date && String(date).slice(0, 10) < debut;
