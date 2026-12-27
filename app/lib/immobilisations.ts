// Immobilisations et amortissements (etape 3d « Xyra, ton propre comptable »).
// Fichier sans dependance : navigateur et serveur.
//
// Regles retenues (a valider par l'expert-comptable, rappele dans l'interface) :
// - Un bien durable (ordinateur, vehicule, mobilier...) n'est pas une charge d'un coup : il entre a
//   l'actif (classe 2) puis son cout est reparti sur sa duree d'utilisation (amortissement).
// - Lineaire : prorata temporis au jour pres a partir de la mise en service (annee de 360 jours,
//   mois de 30 jours, usage comptable). Degressif : a partir du 1er jour du mois de mise en service,
//   coefficient fiscal du pays, bascule en lineaire des que celui-ci devient plus fort.
// - Le robot passe chaque mois une ecriture de dotations (journal OD, dernier jour du mois), si bien
//   que le resultat du mois est juste, pas seulement celui de l'annee.
// - Vente ou mise au rebut : sortie du bien (valeur brute, amortissements, valeur restante) et prix
//   de vente en produit. Les comptes sont ceux du plan du pays ; le cabinet peut les changer bien par bien.

import type { PlanComptable } from './pays';

export type Immobilisation = {
  id?: string | null;
  company_id?: string | null;
  libelle?: string | null;
  categorie?: string | null;
  compte_immo?: string | null;
  compte_amort?: string | null;
  compte_dotation?: string | null;
  valeur_ht?: number | string | null;
  date_acquisition?: string | null;
  date_mise_en_service?: string | null;
  duree_mois?: number | string | null;
  mode?: string | null; // 'lineaire' | 'degressif'
  achat_id?: string | null;
  reference_piece?: string | null;
  statut?: string | null; // 'en_service' | 'cedee' | 'rebut' | 'ecartee' (achat qui n'est pas un bien durable)
  date_sortie?: string | null;
  prix_cession?: number | string | null;
  amort_anterieur?: number | string | null; // amortissements deja passes par l'ancien comptable (bilan d'ouverture)
  created_at?: string | null;
};

type Plan = Exclude<PlanComptable, 'LIBRE'>;
const planDe = (plan: PlanComptable): Plan => (plan === 'LIBRE' ? 'PCG' : plan);
const n = (v: unknown) => Number(v || 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

// ── Categories de biens et comptes ───────────────────────────────────────────

export type CategorieImmo = { id: string; libelle: string; dureeMois: number; incorporelle: boolean };
export const CATEGORIES_IMMO: CategorieImmo[] = [
  { id: 'informatique', libelle: 'Ordinateur, téléphone, matériel informatique', dureeMois: 36, incorporelle: false },
  { id: 'logiciel', libelle: 'Logiciel, site internet, licence', dureeMois: 36, incorporelle: true },
  { id: 'vehicule', libelle: 'Véhicule', dureeMois: 60, incorporelle: false },
  { id: 'mobilier', libelle: 'Mobilier de bureau', dureeMois: 120, incorporelle: false },
  { id: 'materiel', libelle: 'Machine, outillage, matériel professionnel', dureeMois: 60, incorporelle: false },
  { id: 'agencements', libelle: 'Travaux et aménagement des locaux', dureeMois: 120, incorporelle: false },
  { id: 'autre', libelle: 'Autre bien durable', dureeMois: 60, incorporelle: false },
];
export const categorieImmoValide = (c: unknown) => typeof c === 'string' && CATEGORIES_IMMO.some(x => x.id === c);
const categorieDe = (id: unknown) => CATEGORIES_IMMO.find(c => c.id === id) || CATEGORIES_IMMO[CATEGORIES_IMMO.length - 1];

// [compte du bien, libelle, compte d'amortissement, libelle]
const COMPTES_BIEN: Record<Plan, Record<string, [string, string, string, string]>> = {
  PCG: {
    informatique: ['218300', 'Materiel de bureau et informatique', '281830', 'Amortissements materiel de bureau et informatique'],
    logiciel: ['205000', 'Concessions, brevets, licences, logiciels', '280500', 'Amortissements concessions, brevets, logiciels'],
    vehicule: ['218200', 'Materiel de transport', '281820', 'Amortissements materiel de transport'],
    mobilier: ['218400', 'Mobilier', '281840', 'Amortissements mobilier'],
    materiel: ['215400', 'Materiel industriel', '281540', 'Amortissements materiel industriel'],
    agencements: ['218100', 'Installations generales, agencements, amenagements divers', '281810', 'Amortissements installations generales, agencements'],
    autre: ['218800', 'Immobilisations corporelles diverses', '281880', 'Amortissements immobilisations corporelles diverses'],
  },
  SYSCOHADA: {
    informatique: ['244200', 'Materiel informatique', '284420', 'Amortissements materiel informatique'],
    logiciel: ['213000', 'Logiciels et sites internet', '281300', 'Amortissements logiciels et sites internet'],
    vehicule: ['245000', 'Materiel de transport', '284500', 'Amortissements materiel de transport'],
    mobilier: ['244400', 'Mobilier de bureau', '284440', 'Amortissements mobilier de bureau'],
    materiel: ['241000', 'Materiel et outillage industriel et commercial', '284100', 'Amortissements materiel et outillage'],
    agencements: ['234000', 'Amenagements, agencements et installations techniques', '283400', 'Amortissements amenagements et agencements'],
    autre: ['248000', 'Autres materiels et mobiliers', '284800', 'Amortissements autres materiels et mobiliers'],
  },
  CGNC: {
    informatique: ['235500', 'Materiel informatique', '283550', 'Amortissements du materiel informatique'],
    logiciel: ['222000', 'Brevets, marques, droits et valeurs similaires', '282200', 'Amortissements des brevets, marques, droits'],
    vehicule: ['234000', 'Materiel de transport', '283400', 'Amortissements du materiel de transport'],
    mobilier: ['235100', 'Mobilier de bureau', '283510', 'Amortissements du mobilier de bureau'],
    materiel: ['233200', 'Materiel et outillage', '283320', 'Amortissements du materiel et outillage'],
    agencements: ['235600', 'Agencements, installations et amenagements divers', '283560', 'Amortissements des agencements et amenagements'],
    autre: ['238000', 'Autres immobilisations corporelles', '283800', 'Amortissements des autres immobilisations corporelles'],
  },
};

export type ComptesImmo = {
  dotCorporelle: [string, string]; dotIncorporelle: [string, string];
  vncCorporelle: [string, string]; vncIncorporelle: [string, string];
  produitCorporelle: [string, string]; produitIncorporelle: [string, string];
  creanceCession: [string, string]; fournisseursImmo: [string, string]; tvaImmo: [string, string];
};
export const COMPTES_IMMO: Record<Plan, ComptesImmo> = {
  PCG: {
    dotCorporelle: ['681120', 'Dotations aux amortissements des immobilisations corporelles'],
    dotIncorporelle: ['681110', 'Dotations aux amortissements des immobilisations incorporelles'],
    vncCorporelle: ['675000', 'Valeurs comptables des elements d actif cedes'], vncIncorporelle: ['675000', 'Valeurs comptables des elements d actif cedes'],
    produitCorporelle: ['775000', 'Produits des cessions d elements d actif'], produitIncorporelle: ['775000', 'Produits des cessions d elements d actif'],
    creanceCession: ['462000', 'Creances sur cessions d immobilisations'], fournisseursImmo: ['404000', 'Fournisseurs d immobilisations'],
    tvaImmo: ['445620', 'TVA deductible sur immobilisations'],
  },
  SYSCOHADA: {
    dotCorporelle: ['681300', 'Dotations aux amortissements des immobilisations corporelles'],
    dotIncorporelle: ['681200', 'Dotations aux amortissements des immobilisations incorporelles'],
    vncCorporelle: ['812000', 'Valeurs comptables des cessions d immobilisations corporelles'], vncIncorporelle: ['811000', 'Valeurs comptables des cessions d immobilisations incorporelles'],
    produitCorporelle: ['822000', 'Produits des cessions d immobilisations corporelles'], produitIncorporelle: ['821000', 'Produits des cessions d immobilisations incorporelles'],
    creanceCession: ['485000', 'Creances sur cessions d immobilisations'], fournisseursImmo: ['481000', 'Fournisseurs d investissements'],
    tvaImmo: ['445100', 'TVA recuperable sur immobilisations'],
  },
  CGNC: {
    dotCorporelle: ['619300', 'Dotations d exploitation aux amortissements des immobilisations corporelles'],
    dotIncorporelle: ['619200', 'Dotations d exploitation aux amortissements des immobilisations incorporelles'],
    vncCorporelle: ['651300', 'VNA des immobilisations corporelles cedees'], vncIncorporelle: ['651200', 'VNA des immobilisations incorporelles cedees'],
    produitCorporelle: ['751300', 'Produits des cessions des immobilisations corporelles'], produitIncorporelle: ['751200', 'Produits des cessions des immobilisations incorporelles'],
    creanceCession: ['348100', 'Creances sur cessions d immobilisations'], fournisseursImmo: ['448100', 'Dettes sur acquisitions d immobilisations'],
    tvaImmo: ['345510', 'Etat TVA recuperable sur immobilisations'],
  },
};
export const comptesImmoDuPlan = (plan: PlanComptable) => COMPTES_IMMO[planDe(plan)];

/** Comptes proposes pour une categorie de bien, dans le plan du pays. */
export function comptesDeCategorieImmo(categorie: unknown, plan: PlanComptable) {
  const cat = categorieDe(categorie);
  const [immo, libImmo, amort, libAmort] = COMPTES_BIEN[planDe(plan)][cat.id] || COMPTES_BIEN[planDe(plan)].autre;
  const [dot, libDot] = cat.incorporelle ? comptesImmoDuPlan(plan).dotIncorporelle : comptesImmoDuPlan(plan).dotCorporelle;
  return { immo, libImmo, amort, libAmort, dot, libDot, dureeMois: cat.dureeMois, incorporelle: cat.incorporelle };
}

// Comptes saisis par le cabinet : bien en classe 2 (hors 28/29), amortissement en 28, dotation en classe 6
export const compteImmoValide = (c: unknown) => typeof c === 'string' && /^2[0-79]\d{1,6}$/.test(c.trim()) && !/^29/.test(c.trim());
export const compteAmortValide = (c: unknown) => typeof c === 'string' && /^28\d{1,6}$/.test(c.trim());
export const compteDotationValide = (c: unknown) => typeof c === 'string' && /^6\d{2,7}$/.test(c.trim());

/** Comptes effectifs d'un bien : ceux saisis par le cabinet, sinon ceux de sa categorie. */
export function comptesDuBien(immo: Immobilisation, plan: PlanComptable) {
  const def = comptesDeCategorieImmo(immo.categorie, plan);
  const lib = String(immo.libelle || '').slice(0, 60);
  const choisi = (v: unknown, valide: (c: unknown) => boolean, defaut: string, libDefaut: string): [string, string] =>
    (valide(v) && String(v).trim() !== defaut ? [String(v).trim(), lib || libDefaut] : [defaut, libDefaut]);
  const K = comptesImmoDuPlan(plan);
  return {
    immo: choisi(immo.compte_immo, compteImmoValide, def.immo, def.libImmo),
    amort: choisi(immo.compte_amort, compteAmortValide, def.amort, def.libAmort),
    dot: choisi(immo.compte_dotation, compteDotationValide, def.dot, def.libDot),
    vnc: def.incorporelle ? K.vncIncorporelle : K.vncCorporelle,
    produit: def.incorporelle ? K.produitIncorporelle : K.produitCorporelle,
  };
}

// ── Dates ────────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const dateValide = (s: unknown) => typeof s === 'string' && DATE_RE.test(s) && !isNaN(new Date(`${s}T12:00:00`).getTime());
const mois = (iso: string) => iso.slice(0, 7);
const moisSuivant = (m: string) => { const [a, b] = m.split('-').map(Number); return b === 12 ? `${a + 1}-01` : `${a}-${String(b + 1).padStart(2, '0')}`; };
const moisPrecedent = (m: string) => { const [a, b] = m.split('-').map(Number); return b === 1 ? `${a - 1}-12` : `${a}-${String(b - 1).padStart(2, '0')}`; };
export const finDeMois = (m: string) => { const [a, b] = m.split('-').map(Number); return `${m}-${String(new Date(a, b, 0).getDate()).padStart(2, '0')}`; };
// Jour sur une annee de 360 jours (mois de 30 jours) : usage comptable du prorata temporis
const j360 = (iso: string) => { const [a, b, c] = iso.split('-').map(Number); return a * 360 + (b - 1) * 30 + Math.min(c, 30); };
const jusquA360 = (m: string) => j360(`${m}-30`);

export const DUREE_MAX_MOIS = 600;
export const dureeValide = (d: unknown) => Number.isInteger(Number(d)) && Number(d) >= 1 && Number(d) <= DUREE_MAX_MOIS;
/** Le degressif suppose une duree d'au moins 3 ans, en annees entieres. */
export const degressifPossible = (dureeMois: unknown) => dureeValide(dureeMois) && Number(dureeMois) >= 36 && Number(dureeMois) % 12 === 0;

/** Coefficient fiscal du degressif selon le pays et la duree (annees). */
export function coefficientDegressif(plan: PlanComptable, annees: number) {
  const t = { PCG: [1.25, 1.75, 2.25], SYSCOHADA: [1.5, 2, 2.5], CGNC: [1.5, 2, 3] }[planDe(plan)];
  return annees <= 4 ? t[0] : annees <= 6 ? t[1] : t[2];
}

// ── Plan d'amortissement ─────────────────────────────────────────────────────

export type LignePlan = { mois: string; dotation: number; cumul: number; vnc: number };

/** Le bien compte en comptabilite : en service, vendu ou jete (pas « ecarte »), avec des donnees completes. */
export function immoActive(immo: Immobilisation) {
  return ['en_service', 'cedee', 'rebut'].includes(String(immo.statut || 'en_service')) && dateValide(immo.date_mise_en_service) && dureeValide(immo.duree_mois);
}
export const immoSortie = (immo: Immobilisation) => (immo.statut === 'cedee' || immo.statut === 'rebut') && dateValide(immo.date_sortie);

/**
 * Plan d'amortissement mois par mois, du mois de mise en service jusqu'a la fin (ou la sortie du bien).
 * Cumuls arrondis au centime, dotation = difference des cumuls : le total tombe juste.
 */
export function planAmortissement(immo: Immobilisation, base: number, plan: PlanComptable = 'PCG'): LignePlan[] {
  if (!immoActive(immo) || !(base > 0)) return [];
  const debut = String(immo.date_mise_en_service);
  const duree = Number(immo.duree_mois);
  const sortie = immoSortie(immo) && String(immo.date_sortie) >= debut ? String(immo.date_sortie) : null;
  const degressif = immo.mode === 'degressif' && degressifPossible(duree);

  // Cumul theorique (non arrondi) a la fin d'un mois
  let cumulFin: (m: string) => number;
  if (!degressif) {
    const total = duree * 30;
    const cumulAuJour = (jour: number) => base * Math.min(1, Math.max(0, jour - j360(debut) + 1) / total);
    cumulFin = m => cumulAuJour(sortie && m === mois(sortie) ? j360(sortie) : jusquA360(m));
  } else {
    const annees = duree / 12;
    const taux = coefficientDegressif(plan, annees) / annees;
    const anneeDebut = Number(debut.slice(0, 4)), moisDebut = Number(debut.slice(5, 7));
    // Annuites par exercice (annee civile) : 1re annee au prorata des mois, bascule en lineaire
    const annuites: number[] = [];
    let vnc = base;
    for (let k = 0; k < annees && vnc > 0; k++) {
      const restant = annees - k;
      // Derniere annee : le solde ; 1re annee : au prorata des mois d'utilisation
      let a = restant === 1 ? vnc : vnc * Math.max(taux, 1 / restant);
      if (k === 0 && restant > 1) a *= (13 - moisDebut) / 12;
      a = Math.min(a, vnc);
      annuites.push(a);
      vnc -= a;
    }
    cumulFin = (m: string) => {
      const a = Number(m.slice(0, 4)), b = Number(m.slice(5, 7));
      const k = a - anneeDebut;
      if (k < 0) return 0;
      let c = annuites.slice(0, Math.min(k, annuites.length)).reduce((s, x) => s + x, 0);
      if (k < annuites.length) {
        const moisAnnee = k === 0 ? 13 - moisDebut : 12;
        const ecoules = k === 0 ? b - moisDebut + 1 : b;
        c += annuites[k] * Math.max(0, Math.min(ecoules, moisAnnee)) / moisAnnee;
      }
      return Math.min(base, c);
    };
  }

  const lignes: LignePlan[] = [];
  // Degressif : pas de dotation pour le mois de la sortie (calcul jusqu'au 1er jour du mois de cession)
  const dernier = sortie ? (degressif ? moisPrecedent(mois(sortie)) : mois(sortie)) : null;
  let precedent = 0;
  for (let m = mois(debut), i = 0; i < DUREE_MAX_MOIS + 24; m = moisSuivant(m), i++) {
    if (dernier && m > dernier) break;
    const cumul = r2(cumulFin(m));
    const dotation = r2(cumul - precedent);
    lignes.push({ mois: m, dotation, cumul, vnc: r2(base - cumul) });
    precedent = cumul;
    if (cumul >= base) break;
  }
  return lignes.filter(l => l.dotation !== 0 || l.mois === mois(debut));
}

// ── Reprise d'un bien achete avant Xyra (bilan d'ouverture) ─────────────────

export type RepriseImmo = {
  repris: boolean;          // achete avant le debut de la compta dans Xyra : il entre par le bilan d'ouverture
  horsCompta: boolean;      // vendu ou jete avant ce debut : il ne concerne plus Xyra
  anterieurPropose: number; // ce que le plan aurait amorti avant le debut (proposition de Xyra)
  anterieur: number;        // amortissements anterieurs retenus (saisis, sinon la proposition)
  anterieurSaisi: boolean;
  lignes: LignePlan[];      // plan a partir du debut seulement (cumuls avec l'anterieur)
};

/** Date d'achat du bien (a defaut, sa mise en service). */
export const dateAchatImmo = (immo: Immobilisation) => String(dateValide(immo.date_acquisition) ? immo.date_acquisition : immo.date_mise_en_service || '');

/**
 * Plan d'un bien quand la compta commence dans Xyra a la date debut (AAAA-MM-01).
 * Sans debut, ou bien achete apres : plan normal. Bien achete avant : Xyra reprend les amortissements
 * deja passes (saisis, sinon ceux du plan) et ne passe que la suite. Si l'ancien comptable a amorti
 * plus ou moins que le plan, le reste a amortir est reparti sur la duree restante, au meme rythme.
 */
export function repriseImmo(immo: Immobilisation, base: number, plan: PlanComptable, debut: string | null | undefined): RepriseImmo {
  const theorique = planAmortissement(immo, base, plan);
  const sans: RepriseImmo = { repris: false, horsCompta: false, anterieurPropose: 0, anterieur: 0, anterieurSaisi: false, lignes: theorique };
  if (!debut || !dateValide(debut) || !immoActive(immo) || !(base > 0)) return sans;
  const achat = dateAchatImmo(immo);
  if (!achat || achat >= debut) return sans;
  if (immoSortie(immo) && String(immo.date_sortie) < debut) return { ...sans, repris: true, horsCompta: true, lignes: [] };
  const mDebut = mois(debut);
  const avant = theorique.filter(l => l.mois < mDebut);
  const propose = avant.length ? avant[avant.length - 1].cumul : 0;
  const saisi = immo.amort_anterieur != null && String(immo.amort_anterieur).trim() !== '' && isFinite(Number(immo.amort_anterieur));
  const anterieur = r2(Math.min(base, Math.max(0, saisi ? n(immo.amort_anterieur) : propose)));
  const apres = theorique.filter(l => l.mois >= mDebut);
  const resteTheo = r2(base - propose), resteReel = r2(base - anterieur);
  const lignes: LignePlan[] = [];
  if (resteReel > 0 && resteTheo > 0 && apres.length) {
    const f = resteReel / resteTheo;
    let precedent = anterieur;
    for (const l of apres) {
      const cumul = r2(Math.min(base, anterieur + (l.cumul - propose) * f));
      const dotation = r2(cumul - precedent);
      if (dotation !== 0) lignes.push({ mois: l.mois, dotation, cumul, vnc: r2(base - cumul) });
      precedent = cumul;
    }
  } else if (resteReel > 0 && !(immoSortie(immo) && mois(String(immo.date_sortie)) <= mDebut && apres.length === 0)) {
    // Le plan etait fini, l'ancien comptable n'avait pas tout amorti : le reste passe au 1er mois
    lignes.push({ mois: mDebut, dotation: resteReel, cumul: base, vnc: 0 });
  }
  return { repris: true, horsCompta: false, anterieurPropose: propose, anterieur, anterieurSaisi: saisi, lignes };
}

/** Plan regroupe par annee (exercice civil), pour l'affichage. */
export function planAnnuel(lignes: LignePlan[]) {
  const parAnnee = new Map<string, { annee: string; dotation: number; cumul: number; vnc: number }>();
  for (const l of lignes) {
    const a = l.mois.slice(0, 4);
    const x = parAnnee.get(a) || { annee: a, dotation: 0, cumul: 0, vnc: 0 };
    x.dotation = r2(x.dotation + l.dotation); x.cumul = l.cumul; x.vnc = l.vnc;
    parAnnee.set(a, x);
  }
  return [...parAnnee.values()];
}

/** Situation d'un bien a la fin d'un mois : amortissements cumules et valeur restante. */
export function situationAu(lignes: LignePlan[], base: number, m: string) {
  const passees = lignes.filter(l => l.mois <= m);
  const cumul = passees.length ? passees[passees.length - 1].cumul : 0;
  return { cumul, vnc: r2(base - cumul), dotationMois: lignes.find(l => l.mois === m)?.dotation || 0 };
}

// ── Base amortissable ───────────────────────────────────────────────────────

type AchatBase = { id?: string | null; montant_ht?: number | string | null; montant_ttc?: number | string | null; montant_tva?: number | string | null };
/** Base du bien : le HT de sa facture d'achat (deja dans la devise du dossier), sinon la valeur saisie. */
export function baseImmo(immo: Immobilisation, achat?: AchatBase | null) {
  if (achat) return r2(achat.montant_ht != null ? n(achat.montant_ht) : n(achat.montant_ttc) - n(achat.montant_tva));
  return r2(n(immo.valeur_ht));
}

// ── Ecritures ────────────────────────────────────────────────────────────────

export type LigneImmo = { compte: string; libCompte: string; debit: number; credit: number };
export type EcritureImmo = { journal: 'OD'; libJournal: string; date: Date; piece: string; libelle: string; lignes: LigneImmo[]; source: { type: string; id: string } };

const jour = (iso: string) => new Date(`${iso}T12:00:00`);
const court = (id: unknown) => String(id || '').replace(/-/g, '').slice(0, 8).toUpperCase();

/**
 * Ecritures des biens, jusqu'au mois jusquAu (AAAA-MM) inclus :
 * - bien saisi sans facture d'achat : entree a l'actif (bien / fournisseur d'immobilisations) ;
 *   avec facture, l'entree est l'ecriture d'achat elle-meme (compte du bien au lieu d'une charge) ;
 * - dotations du mois, une ecriture par mois pour tous les biens (comptes regroupes) ;
 * - vente ou mise au rebut : sortie du bien et prix de vente.
 * achats : factures fournisseurs comptabilisees, par id (un bien relie a une facture non comptabilisee est ignore).
 */
export function ecrituresImmobilisations(immos: Immobilisation[], achats: Map<string, AchatBase>, plan: PlanComptable, jusquAu: string, debut: string | null = null): EcritureImmo[] {
  const K = comptesImmoDuPlan(plan);
  const res: EcritureImmo[] = [];
  const dotations = new Map<string, Map<string, LigneImmo>>();
  const ajouter = (m: string, compte: [string, string], debit: number, credit: number) => {
    const lignes = dotations.get(m) || new Map<string, LigneImmo>();
    const cle = `${compte[0]}|${debit ? 'D' : 'C'}`;
    const l = lignes.get(cle) || { compte: compte[0], libCompte: compte[1], debit: 0, credit: 0 };
    l.debit = r2(l.debit + debit); l.credit = r2(l.credit + credit);
    lignes.set(cle, l); dotations.set(m, lignes);
  };
  for (const immo of immos) {
    if (!immo.id || !immoActive(immo)) continue;
    const achat = immo.achat_id ? achats.get(String(immo.achat_id)) : undefined;
    if (immo.achat_id && !achat) continue;
    const base = baseImmo(immo, achat);
    if (!(base > 0)) continue;
    const c = comptesDuBien(immo, plan);
    const libelle = String(immo.libelle || 'Bien').slice(0, 120);
    const piece = immo.reference_piece ? String(immo.reference_piece).slice(0, 30) : `IMMO-${court(immo.id)}`;
    const acquisition = dateValide(immo.date_acquisition) ? String(immo.date_acquisition) : String(immo.date_mise_en_service);
    if (!achat && mois(acquisition) <= jusquAu && !(debut && acquisition < debut)) {
      res.push({ journal: 'OD', libJournal: 'Operations diverses', date: jour(acquisition), piece, libelle: `Acquisition ${libelle}`.slice(0, 200), lignes: [
        { compte: c.immo[0], libCompte: c.immo[1], debit: base, credit: 0 },
        { compte: K.fournisseursImmo[0], libCompte: K.fournisseursImmo[1], debit: 0, credit: base },
      ], source: { type: 'immobilisation', id: String(immo.id) } });
    }
    // Bien achete avant le debut de la compta dans Xyra : il entre par le bilan d'ouverture (app/lib/ouverture.ts)
    const rep = repriseImmo(immo, base, plan, debut);
    if (rep.horsCompta) continue;
    const lignes = rep.lignes;
    for (const l of lignes) {
      if (l.mois > jusquAu || !l.dotation) continue;
      ajouter(l.mois, c.dot, l.dotation, 0);
      ajouter(l.mois, c.amort, 0, l.dotation);
    }
    if (immoSortie(immo) && mois(String(immo.date_sortie)) <= jusquAu) {
      const sortie = String(immo.date_sortie);
      const cumul = lignes.length ? lignes[lignes.length - 1].cumul : rep.anterieur;
      const vnc = r2(base - cumul), prix = r2(Math.max(0, n(immo.prix_cession)));
      const lignesSortie: LigneImmo[] = [
        { compte: c.amort[0], libCompte: c.amort[1], debit: cumul, credit: 0 },
        { compte: c.vnc[0], libCompte: c.vnc[1], debit: vnc, credit: 0 },
        { compte: c.immo[0], libCompte: c.immo[1], debit: 0, credit: base },
      ];
      if (prix > 0) lignesSortie.push(
        { compte: K.creanceCession[0], libCompte: K.creanceCession[1], debit: prix, credit: 0 },
        { compte: c.produit[0], libCompte: c.produit[1], debit: 0, credit: prix },
      );
      res.push({ journal: 'OD', libJournal: 'Operations diverses', date: jour(sortie), piece, libelle: `${immo.statut === 'rebut' ? 'Mise au rebut' : 'Cession'} ${libelle}`.slice(0, 200), lignes: lignesSortie, source: { type: 'cession', id: String(immo.id) } });
    }
  }
  for (const [m, lignes] of [...dotations.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const l = [...lignes.values()].sort((a, b) => (b.debit - a.debit) || a.compte.localeCompare(b.compte));
    res.push({ journal: 'OD', libJournal: 'Operations diverses', date: jour(finDeMois(m)), piece: `AMO-${m.replace('-', '')}`, libelle: `Dotations aux amortissements ${m.slice(5, 7)}/${m.slice(0, 4)}`, lignes: l, source: { type: 'dotations', id: m } });
  }
  return res;
}

/** Biens relies a une facture d'achat (achat_id -> bien), hors biens ecartes. */
export function immosParAchat(immos: Immobilisation[]) {
  return new Map(immos.filter(i => i.achat_id && immoActive(i)).map(i => [String(i.achat_id), i]));
}

/** Mouvements du resultat pour le journal de l'ecran : dotations par mois, valeur restante et prix des biens sortis. */
export function resultatImmobilisations(immos: Immobilisation[], achats: Map<string, AchatBase>, plan: PlanComptable, jusquAu: string, debut: string | null = null) {
  const lignes: { date: string; libelle: string; montant: number; type: 'recette' | 'depense' }[] = [];
  for (const e of ecrituresImmobilisations(immos, achats, plan, jusquAu, debut)) {
    if (debut && e.date < jour(debut)) continue;
    const date = `${e.date.getFullYear()}-${String(e.date.getMonth() + 1).padStart(2, '0')}-${String(e.date.getDate()).padStart(2, '0')}`;
    const charges = r2(e.lignes.filter(l => /^6/.test(l.compte) || (/^8/.test(l.compte) && l.debit > 0)).reduce((s, l) => s + l.debit - l.credit, 0));
    const produits = r2(e.lignes.filter(l => /^7/.test(l.compte) || (/^8/.test(l.compte) && l.credit > 0)).reduce((s, l) => s + l.credit - l.debit, 0));
    if (charges) lignes.push({ date, libelle: e.source.type === 'dotations' ? e.libelle : `Valeur restante — ${e.libelle}`, montant: charges, type: 'depense' });
    if (produits) lignes.push({ date, libelle: `Prix de vente — ${e.libelle}`, montant: produits, type: 'recette' });
  }
  return lignes;
}

// ── Achats qui ressemblent a un bien durable ────────────────────────────────

// Seuil de tolerance (France : 500 EUR HT) ; equivalents approximatifs pour les autres devises
const SEUILS: Record<string, number> = { EUR: 500, XOF: 330000, XAF: 330000, MAD: 5000, USD: 550, GBP: 450, CHF: 500 };
const MOTS_BIEN = /\b(ordinateur|portable|laptop|macbook|imac|pc|ecran|serveur|imprimante|telephone|iphone|smartphone|tablette|ipad|camera|appareil photo|vehicule|voiture|scooter|camion|meuble|bureau|chaise|fauteuil|armoire|machine|outillage|perceuse|four|frigo|refrigerateur|climatiseur|climatisation|travaux|amenagement|logiciel|licence perpetuelle)\b/i;
const sansAccents = (s: unknown) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Une facture d'achat comptabilisee en charge qui ressemble a un bien durable (a immobiliser ?). */
export function ressembleAUnBien(a: { montant_ht?: unknown; montant_ttc?: unknown; montant_tva?: unknown; categorie?: unknown; compte_charge?: unknown; devise?: unknown; type_document?: unknown; fournisseur_nom?: unknown; lib_compte?: unknown; numero?: unknown }) {
  const seuil = SEUILS[String(a.devise || 'EUR').toUpperCase()];
  if (!seuil || a.type_document === 'avoir' || /^2/.test(String(a.compte_charge || ''))) return false;
  const ht = a.montant_ht != null ? n(a.montant_ht) : n(a.montant_ttc) - n(a.montant_tva);
  if (!(ht > seuil)) return false;
  return ['petit_equipement', 'fournitures', 'autre'].includes(String(a.categorie || '')) || MOTS_BIEN.test(sansAccents(`${a.fournisseur_nom || ''} ${a.lib_compte || ''}`));
}
