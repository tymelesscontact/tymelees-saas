// Regle unique du cout de l'equipe (meme calcul pour Paie, Equipe, Tresorerie, Analytique,
// brief IA et rentabilite client). Avant : certaines pages faisaient « net x 1.43 », d'autres
// « brut + 42 % », et le salaire net etait parfois pris pour un brut.
//
// Base : le salaire BRUT mensuel (colonne equipe.salaire_brut). Si seul le net est connu
// (anciennes fiches), on retrouve le brut a partir du net.
// Taux moyens d'une TPE/PME francaise, a affiner par un expert-comptable selon la convention.

import { deviseTx, versCible, type CibleDevise } from './chiffreAffaires';

export const TAUX_CHARGES_SALARIALES = 0.22;
export const TAUX_CHARGES_PATRONALES = 0.42;

export type MembreCout = { salaire?: number | string | null; salaire_brut?: number | string | null };

export function netDepuisBrut(brut: number): number {
  return Math.round(brut - Math.round(brut * TAUX_CHARGES_SALARIALES));
}

export function brutDepuisNet(net: number): number {
  return Math.round(net / (1 - TAUX_CHARGES_SALARIALES));
}

/** Salaire brut mensuel d'un membre : salaire_brut, sinon reconstitue depuis le net. */
export function salaireBrutMembre(m: MembreCout): number {
  const brut = Number(m.salaire_brut || 0);
  if (brut > 0) return brut;
  const net = Number(m.salaire || 0);
  return net > 0 ? brutDepuisNet(net) : 0;
}

/** Bulletin simplifie a partir d'un brut mensuel. */
export function calculerPaie(salaireBrut: number) {
  const chargesSalariales = Math.round(salaireBrut * TAUX_CHARGES_SALARIALES);
  const chargesPatronales = Math.round(salaireBrut * TAUX_CHARGES_PATRONALES);
  const salaireNet = salaireBrut - chargesSalariales;
  const coutTotal = salaireBrut + chargesPatronales;
  return { salaireBrut, chargesSalariales, chargesPatronales, salaireNet, coutTotal };
}

/** Cout employeur mensuel d'un membre (brut + charges patronales). */
export function coutEmployeurMembre(m: MembreCout): number {
  return calculerPaie(salaireBrutMembre(m)).coutTotal;
}

/** Cout employeur mensuel de toute l'equipe. */
export function coutEquipeMensuel(equipe: MembreCout[]): number {
  return (equipe || []).reduce((a, m) => a + coutEmployeurMembre(m), 0);
}

/** Charges fixes ramenees au mois : annuelle / 12, ponctuelle exclue, sinon mensuelle.
 *  Avec une cible { vers, conv }, chaque charge est convertie depuis sa devise (EUR si absente). */
export function chargesFixesMensuelles(charges: { montant?: number | string | null; frequence?: string | null; devise?: string | null }[], cible?: CibleDevise): number {
  return (charges || []).reduce((a, c) => {
    const m = versCible(Number(c.montant || 0), deviseTx(c), cible);
    if (c.frequence === 'annuelle') return a + m / 12;
    if (c.frequence === 'trimestrielle') return a + m / 3; // etape 3e : charges trimestrielles
    if (c.frequence === 'ponctuelle') return a;
    return a + m;
  }, 0);
}
