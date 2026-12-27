// Cloture de l'exercice (etape 4b « Xyra, ton propre comptable »).
// Fichier sans dependance (sauf le plan comptable) : navigateur et serveur.
//
// A la fin de l'annee, Xyra fait ce que fait le comptable :
// - Ecritures d'inventaire au 31/12 (journal OD) : factures non parvenues, charges constatees
//   d'avance, factures a etablir, produits constates d'avance, stock, creances douteuses. Chacune est
//   extournee (passee a l'envers) le 1er janvier suivant : l'annee suivante ne compte que sa part.
// - Impot sur les societes : resultat comptable + reintegrations - deductions - deficits anterieurs,
//   taux reduit PME 15 % jusqu'a 42 500 € puis 25 % (France). Ecriture au 31/12 (charge / Etat).
//   Le montant est calcule sur la compta enregistree (la reference legale) puis garde dans la
//   cloture : l'ecriture reprend ce montant, fige a la cloture.
// - A-nouveaux : les soldes des comptes de bilan au 31/12 sont repris au 1er janvier (FEC, balance),
//   et le resultat de chaque annee passee entre au compte de resultat (bénéfice ou perte) jusqu'a
//   son affectation par l'assemblee (reserves, dividendes, report a nouveau).
// L'exercice suit l'annee civile, comme le reste de la compta enregistree (numerotation, FEC).

import { comptesDuPlan, type PlanComptable } from './pays';

export type TypeInventaire = 'fnp' | 'cca' | 'fae' | 'pca' | 'stock' | 'provision';
export type NatureStock = 'marchandises' | 'matieres' | 'produits';

export const TYPES_INVENTAIRE: { id: TypeInventaire; libelle: string; detail: string; compte: 'charge' | 'produit' | null; tva: boolean }[] = [
  { id: 'fnp', libelle: 'Facture non parvenue', detail: 'Charge de cette année dont la facture arrive après le 31/12 (électricité de décembre, honoraires…). Montant HT.', compte: 'charge', tva: true },
  { id: 'cca', libelle: 'Charge constatée d’avance', detail: 'Part d’une charge de cette année qui concerne l’an prochain (assurance ou loyer payés d’avance). Montant HT.', compte: 'charge', tva: false },
  { id: 'fae', libelle: 'Facture à établir', detail: 'Travail fait cette année, facturé l’an prochain. Montant HT.', compte: 'produit', tva: true },
  { id: 'pca', libelle: 'Produit constaté d’avance', detail: 'Part d’une vente facturée cette année qui concerne l’an prochain (abonnement, prestation pas encore faite). Montant HT.', compte: 'produit', tva: false },
  { id: 'stock', libelle: 'Stock au 31/12', detail: 'Valeur d’achat des marchandises, matières ou produits encore en stock (inventaire physique).', compte: null, tva: false },
  { id: 'provision', libelle: 'Créance douteuse', detail: 'Client qui risque de ne pas payer : part HT de la facture jugée perdue (dépréciation).', compte: null, tva: false },
];
export const NATURES_STOCK: { id: NatureStock; libelle: string }[] = [
  { id: 'marchandises', libelle: 'Marchandises (achetées pour être revendues)' },
  { id: 'matieres', libelle: 'Matières premières et fournitures' },
  { id: 'produits', libelle: 'Produits finis (fabriqués par l’entreprise)' },
];

export type LigneInventaire = {
  id: string; type: TypeInventaire; libelle?: string | null; compte?: string | null; nature?: NatureStock | null;
  montant?: number | string | null; tva?: number | string | null; tiers?: string | null; source?: string | null;
};
export type LigneFiscale = { libelle?: string | null; montant?: number | string | null };
export type ImpotCloture = {
  reintegrations?: LigneFiscale[] | null; deductions?: LigneFiscale[] | null;
  deficits?: number | string | null; credits?: number | string | null; pme?: boolean | null; taux?: number | string | null;
};
export type AffectationResultat = { date?: string | null; reserve_legale?: number | string | null; autres_reserves?: number | string | null; dividendes?: number | string | null };
export type MontantsCloture = {
  resultatAvantImpot: number; reintegrations: number; deductions: number; resultatFiscal: number;
  deficitImpute: number; deficitRestant: number; base: number; impotTauxReduit: number; impotTauxNormal: number;
  impotBrut: number; credits: number; impot: number; resultatNet: number; paiementsIs: number; soldeIs: number;
  taux: number | null; aSaisir: boolean;
};
export type ClotureCompta = {
  id?: string | null; annee: number | string; inventaire?: LigneInventaire[] | null; impot?: ImpotCloture | null;
  affectation?: AffectationResultat | null; montants?: Partial<MontantsCloture> | null; ignorees?: string[] | null;
  cloturee_le?: string | null; cloturee_par_email?: string | null; updated_at?: string | null;
};

const n = (v: unknown) => { const x = Number(String(v ?? '').replace(',', '.').replace(/\s/g, '')); return isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round(v * 100) / 100;
export const MAX_LIGNES_INVENTAIRE = 200;
export const MAX_LIGNES_FISCALES = 30;
export const SEUIL_TAUX_REDUIT = 42500;
export const TAUX_REDUIT = 15;
export const TAUX_NORMAL = 25;
export const SEUIL_ACOMPTES_IS = 3000;

type Cpt = [string, string];
type ComptesCloture = {
  cca: Cpt; pca: Cpt; fnp: Cpt; tvaFnp: Cpt; fae: Cpt; tvaFae: Cpt; provision: Cpt; dotation: Cpt; reprise: Cpt;
  benefice: Cpt; perte: Cpt; impot: Cpt; reserveLegale: Cpt; autresReserves: Cpt; reportCrediteur: Cpt; reportDebiteur: Cpt;
  dividendes: Cpt; chargeDefaut: Cpt; produitDefaut: Cpt; stocks: Record<NatureStock, { stock: Cpt; variation: Cpt }>;
  classesResultat: string[];
};
const COMPTES_CLOTURE: Record<'PCG' | 'SYSCOHADA' | 'CGNC', ComptesCloture> = {
  PCG: {
    cca: ['486000', 'Charges constatees d avance'], pca: ['487000', 'Produits constates d avance'],
    fnp: ['408100', 'Fournisseurs - factures non parvenues'], tvaFnp: ['445860', 'TVA sur factures non parvenues'],
    fae: ['418100', 'Clients - factures a etablir'], tvaFae: ['445870', 'TVA sur factures a etablir'],
    provision: ['491000', 'Depreciations des comptes clients'], dotation: ['681740', 'Dotations aux depreciations des creances'], reprise: ['781740', 'Reprises sur depreciations des creances'],
    benefice: ['120000', 'Resultat de l exercice (benefice)'], perte: ['129000', 'Resultat de l exercice (perte)'],
    impot: ['695000', 'Impots sur les benefices'], reserveLegale: ['106100', 'Reserve legale'], autresReserves: ['106800', 'Autres reserves'],
    reportCrediteur: ['110000', 'Report a nouveau (solde crediteur)'], reportDebiteur: ['119000', 'Report a nouveau (solde debiteur)'],
    dividendes: ['457000', 'Associes - dividendes a payer'], chargeDefaut: ['628000', 'Charges diverses'], produitDefaut: ['706000', 'Prestations de services'],
    stocks: {
      marchandises: { stock: ['370000', 'Stocks de marchandises'], variation: ['603700', 'Variation des stocks de marchandises'] },
      matieres: { stock: ['310000', 'Matieres premieres'], variation: ['603100', 'Variation des stocks de matieres premieres'] },
      produits: { stock: ['355000', 'Produits finis'], variation: ['713500', 'Variation des stocks de produits'] },
    },
    classesResultat: ['6', '7'],
  },
  SYSCOHADA: {
    cca: ['476000', 'Charges constatees d avance'], pca: ['477000', 'Produits constates d avance'],
    fnp: ['408100', 'Fournisseurs factures non parvenues'], tvaFnp: ['445800', 'Etat TVA a regulariser'],
    fae: ['418100', 'Clients factures a etablir'], tvaFae: ['443800', 'Etat TVA facturee a regulariser'],
    provision: ['491100', 'Depreciations des comptes clients'], dotation: ['659400', 'Charges provisionnees sur creances'], reprise: ['759400', 'Reprises de charges provisionnees sur creances'],
    benefice: ['131000', 'Resultat net : benefice'], perte: ['139000', 'Resultat net : perte'],
    impot: ['891000', 'Impots sur les benefices de l exercice'], reserveLegale: ['111000', 'Reserve legale'], autresReserves: ['118000', 'Autres reserves'],
    reportCrediteur: ['121000', 'Report a nouveau crediteur'], reportDebiteur: ['129000', 'Report a nouveau debiteur'],
    dividendes: ['465000', 'Associes dividendes a payer'], chargeDefaut: ['638000', 'Autres charges externes'], produitDefaut: ['706000', 'Services vendus'],
    stocks: {
      marchandises: { stock: ['311000', 'Marchandises'], variation: ['603100', 'Variations des stocks de marchandises'] },
      matieres: { stock: ['321000', 'Matieres premieres'], variation: ['603200', 'Variations des stocks de matieres premieres'] },
      produits: { stock: ['361000', 'Produits finis'], variation: ['736000', 'Variations des stocks de produits finis'] },
    },
    classesResultat: ['6', '7', '8'],
  },
  CGNC: {
    cca: ['349100', 'Charges constatees d avance'], pca: ['449100', 'Produits constates d avance'],
    fnp: ['441700', 'Fournisseurs - factures non parvenues'], tvaFnp: ['345800', 'Etat TVA sur factures non parvenues'],
    fae: ['342700', 'Clients - factures a etablir'], tvaFae: ['445800', 'Etat TVA sur factures a etablir'],
    provision: ['394200', 'Provisions pour depreciation des clients'], dotation: ['619600', 'Dotations aux provisions pour depreciation de l actif circulant'], reprise: ['719600', 'Reprises sur provisions pour depreciation de l actif circulant'],
    benefice: ['119100', 'Resultat net en instance d affectation (crediteur)'], perte: ['119900', 'Resultat net en instance d affectation (debiteur)'],
    impot: ['670100', 'Impots sur les resultats'], reserveLegale: ['114000', 'Reserve legale'], autresReserves: ['115200', 'Reserves facultatives'],
    reportCrediteur: ['116100', 'Report a nouveau (solde crediteur)'], reportDebiteur: ['116900', 'Report a nouveau (solde debiteur)'],
    dividendes: ['446500', 'Associes - dividendes a payer'], chargeDefaut: ['614000', 'Autres charges externes'], produitDefaut: ['712400', 'Ventes de services produits au Maroc'],
    stocks: {
      marchandises: { stock: ['311100', 'Marchandises'], variation: ['611400', 'Variation des stocks de marchandises'] },
      matieres: { stock: ['312100', 'Matieres premieres'], variation: ['612400', 'Variation des stocks de matieres et fournitures'] },
      produits: { stock: ['315100', 'Produits finis'], variation: ['713200', 'Variation des stocks de produits finis'] },
    },
    classesResultat: ['6', '7'],
  },
};

export function comptesCloture(plan: PlanComptable): ComptesCloture & { impotDu: Cpt } {
  const c = COMPTES_CLOTURE[plan === 'SYSCOHADA' || plan === 'CGNC' ? plan : 'PCG'];
  return { ...c, impotDu: comptesDuPlan(plan).impotBenefices };
}

/** Compte de produits ou de charges (resultat) dans ce plan. SYSCOHADA : classe 8 (HAO, impot) aussi. */
export const estCompteResultat = (compte: unknown, plan: PlanComptable = 'PCG') => comptesCloture(plan).classesResultat.includes(String(compte ?? '').trim().charAt(0));
export const estCompteBilan = (compte: unknown) => /^[1-5]/.test(String(compte ?? '').trim());

const compteCharge = (c: unknown) => /^6\d{2,7}$/.test(String(c ?? '').trim());
const compteProduit = (c: unknown) => /^7\d{2,7}$/.test(String(c ?? '').trim());

export const anneeTerminee = (annee: number, aujourdhui: string) => aujourdhui > `${annee}-12-31`;
const libType = (t: TypeInventaire) => TYPES_INVENTAIRE.find(x => x.id === t)?.libelle || 'Inventaire';

// ── Ecritures ───────────────────────────────────────────────────────────────

export type LigneCloture = { compte: string; libCompte: string; aux?: string; libAux?: string; debit: number; credit: number };
export type EcritureCloture = { journal: 'OD'; libJournal: string; date: Date; piece: string; libelle: string; lignes: LigneCloture[]; source: { type: string; id: string } };

const L = (c: Cpt, debit: number, credit: number, lib?: string): LigneCloture => ({ compte: c[0], libCompte: lib ? `${c[1]} — ${lib}`.slice(0, 120) : c[1], debit: r2(debit), credit: r2(credit) });

/** Lignes de l'ecriture d'inventaire (au 31/12), dans le sens « constat ». null si la ligne est invalide. */
export function lignesInventaire(l: LigneInventaire, plan: PlanComptable): LigneCloture[] | null {
  const K = comptesCloture(plan);
  const m = r2(Math.abs(n(l.montant)));
  if (!m) return null;
  const tva = r2(Math.max(0, n(l.tva)));
  const lib = String(l.libelle || '').slice(0, 60);
  const charge: Cpt = compteCharge(l.compte) ? [String(l.compte).trim(), 'Charge'] : K.chargeDefaut;
  const produit: Cpt = compteProduit(l.compte) ? [String(l.compte).trim(), 'Produit'] : K.produitDefaut;
  switch (l.type) {
    case 'fnp': return [L(charge, m, 0, lib), ...(tva ? [L(K.tvaFnp, tva, 0)] : []), L(K.fnp, 0, r2(m + tva), lib)];
    case 'cca': return [L(K.cca, m, 0, lib), L(charge, 0, m, lib)];
    case 'fae': return [L(K.fae, r2(m + tva), 0, lib), L(produit, 0, m, lib), ...(tva ? [L(K.tvaFae, 0, tva)] : [])];
    case 'pca': return [L(produit, m, 0, lib), L(K.pca, 0, m, lib)];
    case 'stock': { const s = K.stocks[l.nature && K.stocks[l.nature] ? l.nature : 'marchandises']; return [L(s.stock, m, 0, lib), L(s.variation, 0, m, lib)]; }
    case 'provision': return [L(K.dotation, m, 0, lib), L(K.provision, 0, m, lib)];
    default: return null;
  }
}

/** Ecriture du 1er janvier suivant : l'inventaire passe a l'envers (la provision est reprise). */
function lignesExtourne(l: LigneInventaire, lignes: LigneCloture[], plan: PlanComptable): LigneCloture[] {
  const K = comptesCloture(plan);
  if (l.type === 'provision') { const m = lignes[0].debit; return [L(K.provision, m, 0, String(l.libelle || '').slice(0, 60)), L(K.reprise, 0, m, String(l.libelle || '').slice(0, 60))]; }
  return lignes.map(x => ({ ...x, debit: x.credit, credit: x.debit }));
}

/** Inventaire saisi : lignes valides seulement (montant, type connu). */
export function inventaireValide(c: ClotureCompta | null | undefined): LigneInventaire[] {
  return (c?.inventaire || []).slice(0, MAX_LIGNES_INVENTAIRE).filter(l => l && TYPES_INVENTAIRE.some(t => t.id === l.type) && r2(Math.abs(n(l.montant))) > 0);
}

/**
 * Ecritures de cloture de chaque exercice : inventaire (31/12) et son extourne (1er janvier suivant),
 * impot (31/12, montant calcule sur la compta et garde dans la cloture), affectation du resultat
 * (date de l'assemblee, une fois l'exercice cloture).
 */
export function ecrituresCloture(clotures: ClotureCompta[] | null | undefined, plan: PlanComptable = 'PCG'): EcritureCloture[] {
  const K = comptesCloture(plan);
  const res: EcritureCloture[] = [];
  for (const c of clotures || []) {
    const annee = Number(c?.annee);
    if (!(annee >= 2000 && annee <= 2100)) continue;
    const fin = new Date(`${annee}-12-31T12:00:00`), lendemain = new Date(`${annee + 1}-01-01T12:00:00`);
    inventaireValide(c).forEach((l, i) => {
      const lignes = lignesInventaire(l, plan);
      if (!lignes) return;
      const id = `${annee}:${String(l.id || i).slice(0, 40)}`;
      const lib = `${libType(l.type)}${l.libelle ? ` : ${l.libelle}` : ''}`.slice(0, 180);
      res.push({ journal: 'OD', libJournal: 'Operations diverses', date: fin, piece: `INV${annee}-${String(i + 1).padStart(3, '0')}`, libelle: lib, lignes, source: { type: 'inventaire', id } });
      res.push({ journal: 'OD', libJournal: 'Operations diverses', date: lendemain, piece: `EXT${annee}-${String(i + 1).padStart(3, '0')}`, libelle: `Extourne : ${lib}`.slice(0, 200), lignes: lignesExtourne(l, lignes, plan), source: { type: 'extourne', id } });
    });
    const impot = r2(n(c.montants?.impot));
    if (impot > 0) {
      res.push({ journal: 'OD', libJournal: 'Operations diverses', date: fin, piece: `IS-${annee}`, libelle: `Impot sur les benefices ${annee}`, lignes: [L(K.impot, impot, 0), L(K.impotDu, 0, impot)], source: { type: 'impot', id: String(annee) } });
    }
    const aff = lignesAffectation(c, plan);
    if (aff) res.push({ journal: 'OD', libJournal: 'Operations diverses', date: new Date(`${aff.date}T12:00:00`), piece: `AFF-${annee}`, libelle: `Affectation du resultat ${annee}`, lignes: aff.lignes, source: { type: 'affectation', id: String(annee) } });
  }
  return res;
}

/** Repartition decidee par l'assemblee. Benefice : reserves, dividendes, le reste en report a nouveau. Perte : report a nouveau debiteur. */
export function repartitionResultat(resultatNet: number, a: AffectationResultat | null | undefined) {
  const r = r2(resultatNet);
  if (r <= 0) return { reserveLegale: 0, autresReserves: 0, dividendes: 0, report: r, valide: true };
  const reserveLegale = r2(Math.max(0, n(a?.reserve_legale))), autresReserves = r2(Math.max(0, n(a?.autres_reserves))), dividendes = r2(Math.max(0, n(a?.dividendes)));
  const report = r2(r - reserveLegale - autresReserves - dividendes);
  return { reserveLegale, autresReserves, dividendes, report, valide: report >= -0.005 };
}

function lignesAffectation(c: ClotureCompta, plan: PlanComptable): { date: string; lignes: LigneCloture[] } | null {
  const date = String(c.affectation?.date || '').slice(0, 10);
  if (!c.cloturee_le || !/^\d{4}-\d{2}-\d{2}$/.test(date) || c.montants?.resultatNet == null) return null;
  const K = comptesCloture(plan);
  const r = r2(n(c.montants.resultatNet));
  if (!r) return null;
  if (r < 0) return { date, lignes: [L(K.reportDebiteur, -r, 0), L(K.perte, 0, -r)] };
  const p = repartitionResultat(r, c.affectation);
  if (!p.valide) return null;
  const lignes = [L(K.benefice, r, 0)];
  if (p.reserveLegale) lignes.push(L(K.reserveLegale, 0, p.reserveLegale));
  if (p.autresReserves) lignes.push(L(K.autresReserves, 0, p.autresReserves));
  if (p.dividendes) lignes.push(L(K.dividendes, 0, p.dividendes));
  if (p.report > 0) lignes.push(L(K.reportCrediteur, 0, p.report));
  return { date, lignes };
}

// ── Impot sur les societes ──────────────────────────────────────────────────

const somme = (ls: LigneFiscale[] | null | undefined) => r2((ls || []).slice(0, MAX_LIGNES_FISCALES).reduce((s, l) => s + Math.max(0, n(l?.montant)), 0));

/**
 * Calcul de l'impot. France : deficits anterieurs imputes dans la limite de 1 M€ + 50 % du surplus,
 * taux reduit 15 % jusqu'a 42 500 € pour une PME (chiffre d'affaires < 10 M€, capital entierement
 * libere et detenu a 75 % au moins par des personnes physiques), 25 % au-dela. Autres pays : taux saisi.
 * Impot sur le revenu : pas d'impot dans la societe.
 */
export function calculerImpot(x: { resultatAvantImpot: number; impot: ImpotCloture | null | undefined; france: boolean; regime: 'is' | 'ir'; paiementsIs?: number; soldeIsAvant?: number }): MontantsCloture {
  const i = x.impot || {};
  const resultatAvantImpot = r2(x.resultatAvantImpot);
  const reintegrations = somme(i.reintegrations), deductions = somme(i.deductions);
  const resultatFiscal = r2(resultatAvantImpot + reintegrations - deductions);
  const deficits = r2(Math.max(0, n(i.deficits)));
  const plafond = r2(1_000_000 + 0.5 * Math.max(0, resultatFiscal - 1_000_000));
  const deficitImpute = resultatFiscal > 0 ? r2(Math.min(deficits, x.france ? plafond : resultatFiscal, resultatFiscal)) : 0;
  const deficitRestant = r2(deficits - deficitImpute + (resultatFiscal < 0 ? -resultatFiscal : 0));
  const base = r2(Math.max(0, resultatFiscal - deficitImpute));
  let impotTauxReduit = 0, impotTauxNormal = 0, taux: number | null = null, aSaisir = false;
  if (x.regime === 'is') {
    if (x.france) {
      taux = TAUX_NORMAL;
      const reduite = i.pme ? Math.min(base, SEUIL_TAUX_REDUIT) : 0;
      impotTauxReduit = r2(reduite * TAUX_REDUIT / 100);
      impotTauxNormal = r2((base - reduite) * TAUX_NORMAL / 100);
    } else {
      const t = n(i.taux);
      if (t > 0 && t <= 60) { taux = r2(t); impotTauxNormal = r2(base * t / 100); } else aSaisir = base > 0;
    }
  }
  const impotBrut = r2(impotTauxReduit + impotTauxNormal);
  const credits = r2(Math.min(impotBrut, Math.max(0, n(i.credits))));
  const impot = r2(impotBrut - credits);
  const paiementsIs = r2(x.paiementsIs || 0);
  return {
    resultatAvantImpot, reintegrations, deductions, resultatFiscal, deficitImpute, deficitRestant, base,
    impotTauxReduit, impotTauxNormal, impotBrut, credits, impot, resultatNet: r2(resultatAvantImpot - impot),
    paiementsIs, soldeIs: r2((x.soldeIsAvant || 0) + impot), taux, aSaisir,
  };
}

/** Impot calcule a la cloture, par annee (calendrier fiscal : solde et acomptes suivants). */
export function impotsParAnnee(clotures: ClotureCompta[] | null | undefined): Record<string, { impot: number; soldeIs: number }> {
  const res: Record<string, { impot: number; soldeIs: number }> = {};
  for (const c of clotures || []) if (c.impot && c.montants?.impot != null) res[String(c.annee)] = { impot: Number(c.montants.impot) || 0, soldeIs: Number(c.montants.soldeIs) || 0 };
  return res;
}

/** Acompte d'IS de l'exercice suivant : le quart de l'impot, seulement au-dela de 3 000 €. */
export const acompteIsSuivant = (impot: number) => (r2(impot) > SEUIL_ACOMPTES_IS ? r2(impot / 4) : 0);

// ── Resultats et a-nouveaux tires des ecritures ─────────────────────────────

export type MvtCloture = { annee: number; compte: string; libCompte?: string | null; aux?: string | null; libAux?: string | null; debit: number; credit: number; sourceType?: string | null };

/** Resultat de chaque annee (produits - charges). */
export function resultatsParAnnee(mvts: MvtCloture[], plan: PlanComptable = 'PCG'): Map<number, number> {
  const res = new Map<number, number>();
  for (const m of mvts) if (estCompteResultat(m.compte, plan)) res.set(m.annee, r2((res.get(m.annee) || 0) + n(m.credit) - n(m.debit)));
  return res;
}

/**
 * Lignes d'a-nouveaux au 1er janvier de `annee` : solde de chaque compte de bilan (et de chaque tiers)
 * a la fin de l'annee precedente, et le resultat de chaque annee passee au compte de resultat
 * (benefice au credit, perte au debit). L'affectation par l'assemblee solde ensuite ce compte.
 */
export function lignesANouveaux(mvts: MvtCloture[], annee: number, plan: PlanComptable = 'PCG'): LigneCloture[] {
  const K = comptesCloture(plan);
  const soldes = new Map<string, { compte: string; libCompte: string; aux: string; libAux: string; solde: number }>();
  const avant = mvts.filter(m => m.annee < annee);
  for (const m of avant) {
    if (!estCompteBilan(m.compte) || estCompteResultat(m.compte, plan)) continue;
    const k = `${m.compte}|${m.aux || ''}`;
    const s = soldes.get(k) || { compte: String(m.compte), libCompte: String(m.libCompte || ''), aux: String(m.aux || ''), libAux: String(m.libAux || ''), solde: 0 };
    s.solde = r2(s.solde + n(m.debit) - n(m.credit));
    soldes.set(k, s);
  }
  const lignes: LigneCloture[] = [...soldes.values()].filter(s => Math.abs(s.solde) >= 0.005).sort((a, b) => a.compte.localeCompare(b.compte) || a.aux.localeCompare(b.aux))
    .map(s => ({ compte: s.compte, libCompte: s.libCompte, ...(s.aux ? { aux: s.aux, libAux: s.libAux } : {}), debit: s.solde > 0 ? s.solde : 0, credit: s.solde < 0 ? -s.solde : 0 }));
  for (const [a, r] of [...resultatsParAnnee(avant, plan).entries()].sort((x, y) => x[0] - y[0])) {
    if (Math.abs(r) < 0.005) continue;
    lignes.push(r > 0 ? L(K.benefice, 0, r, `exercice ${a}`) : L(K.perte, -r, 0, `exercice ${a}`));
  }
  return lignes;
}

// ── Propositions du robot ───────────────────────────────────────────────────

export type SuggestionInventaire = { cle: string; type: TypeInventaire; libelle: string; montant: number; tva: number; compte?: string | null; nature?: NatureStock | null; detail: string };
type OccurrenceAttendue = { echeance: string; statut: string };
type ChargeSuivie = { id: string; libelle: string; fournisseur?: string | null; montant: number; frequence: string; occurrences: OccurrenceAttendue[] };
type FactureClient = { id?: string | null; numero?: string | null; client_nom?: string | null; montant_ht?: number | string | null; montant_ttc?: number | string | null; montant_tva?: number | string | null; statut?: string | null; date_emission?: string | null; date_paiement?: string | null };
type ArticleStock = { qte?: number | string | null; quantite?: number | string | null; prixu?: number | string | null };

/**
 * Ce que le robot propose d'ajouter a l'inventaire de `annee` (rien n'est passe sans accord) :
 * - facture attendue d'une charge fixe, pas recue ni payee : facture non parvenue (TVA 20 % supposee en France) ;
 * - charge annuelle payee en cours d'annee : la part de l'an prochain en charge constatee d'avance ;
 * - facture client de plus de 6 mois toujours impayee au 31/12 : creance douteuse a examiner ;
 * - articles du module Stock : valeur actuelle du stock (a ramener au 31/12).
 */
export function suggestionsInventaire(x: {
  annee: number; attendues?: ChargeSuivie[]; factures?: FactureClient[]; stock?: ArticleStock[]; france: boolean;
  ignorees?: string[] | null; deja?: LigneInventaire[] | null;
}): SuggestionInventaire[] {
  const a = x.annee, res: SuggestionInventaire[] = [];
  const ignorees = new Set(x.ignorees || []), prises = new Set((x.deja || []).map(l => String(l.source || '')).filter(Boolean));
  const ajoute = (s: SuggestionInventaire) => { if (!ignorees.has(s.cle) && !prises.has(s.cle) && s.montant > 0) res.push(s); };
  for (const c of x.attendues || []) {
    for (const o of c.occurrences || []) {
      if (o.echeance.slice(0, 4) !== String(a) || !['attendue', 'en_retard'].includes(o.statut)) continue;
      const ttc = r2(n(c.montant));
      const ht = x.france ? r2(ttc / 1.2) : ttc;
      ajoute({ cle: `fnp:${c.id}:${o.echeance}`, type: 'fnp', libelle: `${c.fournisseur || c.libelle} — échéance du ${o.echeance.split('-').reverse().join('/')}`.slice(0, 120), montant: ht, tva: r2(ttc - ht), detail: x.france ? 'Facture attendue jamais reçue ni payée. TVA à 20 % supposée : ajuste si besoin.' : 'Facture attendue jamais reçue ni payée.' });
    }
    if (c.frequence === 'annuelle') {
      const payee = (c.occurrences || []).find(o => o.echeance.slice(0, 4) === String(a) && ['recue', 'payee_sans_facture'].includes(o.statut));
      const mois = payee ? Number(payee.echeance.slice(5, 7)) : 0;
      if (payee && mois > 1) {
        const ht = x.france ? r2(n(c.montant) / 1.2) : r2(n(c.montant));
        ajoute({ cle: `cca:${c.id}:${a}`, type: 'cca', libelle: `${c.fournisseur || c.libelle} — part de ${a + 1}`.slice(0, 120), montant: r2(ht * (mois - 1) / 12), tva: 0, detail: `Charge annuelle du ${payee.echeance.split('-').reverse().join('/')} : ${mois - 1} mois sur 12 concernent ${a + 1}.` });
      }
    }
  }
  const limite = `${a}-06-30`;
  for (const f of x.factures || []) {
    const em = String(f.date_emission || '').slice(0, 10);
    if (!em || em > limite || n(f.montant_ttc) <= 0 || ['annulée', 'brouillon'].includes(String(f.statut))) continue;
    const payeeAvant = f.statut === 'payée' && (!f.date_paiement || String(f.date_paiement).slice(0, 10) <= `${a}-12-31`);
    if (payeeAvant) continue;
    const ht = f.montant_ht != null ? r2(n(f.montant_ht)) : r2(n(f.montant_ttc) - n(f.montant_tva));
    ajoute({ cle: `provision:${f.id}`, type: 'provision', libelle: `${f.client_nom || 'Client'} — facture ${f.numero || ''}`.trim().slice(0, 120), montant: ht, tva: 0, detail: `Impayée depuis le ${em.split('-').reverse().join('/')} : si le client risque de ne pas payer, garde la part jugée perdue (100 % proposé).` });
  }
  const valeurStock = r2((x.stock || []).reduce((s, art) => s + Math.max(0, n(art.qte ?? art.quantite)) * Math.max(0, n(art.prixu)), 0));
  if (valeurStock > 0) ajoute({ cle: `stock:${a}`, type: 'stock', nature: 'marchandises', libelle: `Stock du module Stock`, montant: valeurStock, tva: 0, detail: 'Valeur actuelle (quantités × prix d’achat) : ramène-la à ton inventaire du 31/12.' });
  return res;
}
