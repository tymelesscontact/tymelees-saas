// Factures fournisseurs (etape 3a « Xyra, ton propre comptable »). Fichier sans dependance :
// navigateur et serveur.
//
// - Lecture exacte des factures electroniques (Factur-X / ZUGFeRD CII, UBL) : aucun montant devine.
// - Comptes de charge par categorie, selon le plan comptable (PCG, SYSCOHADA, CGNC).
// - Decision du robot : une facture n'est validee seule que si tout est lu, coherent, sans doublon,
//   et que le fournisseur a deja une regle validee par l'entreprise. Sinon : « A verifier », raisons a l'appui.

import type { PlanComptable } from './pays';

export type StatutAchat = 'a_verifier' | 'validee' | 'payee' | 'rejetee';
export type NatureAchat = 'biens' | 'services';

export type FactureAchat = {
  id?: string;
  company_id?: string | null;
  fournisseur_nom?: string | null;
  fournisseur_cle?: string | null;
  fournisseur_siren?: string | null;
  fournisseur_tva?: string | null;
  fournisseur_iban?: string | null;
  type_document?: string | null;
  numero?: string | null;
  date_facture?: string | null;
  date_echeance?: string | null;
  devise?: string | null;
  montant_ht?: number | string | null;
  montant_tva?: number | string | null;
  montant_ttc?: number | string | null;
  categorie?: string | null;
  compte_charge?: string | null;
  lib_compte?: string | null;
  nature?: string | null;
  statut?: string | null;
  lecture?: string | null;
  confiance?: number | null;
  raisons?: string[] | null;
  doublon_de?: string | null;
  date_paiement?: string | null;
  created_at?: string | null;
};

const n = (v: unknown) => Number(v || 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

// ── Categories et comptes de charge ─────────────────────────────────────────

export const CATEGORIES_ACHAT: { id: string; libelle: string; nature: NatureAchat }[] = [
  { id: 'marchandises', libelle: 'Marchandises revendues', nature: 'biens' },
  { id: 'matieres', libelle: 'Matières premières', nature: 'biens' },
  { id: 'fournitures', libelle: 'Fournitures de bureau', nature: 'biens' },
  { id: 'petit_equipement', libelle: 'Petit équipement (moins de 500 € HT)', nature: 'biens' },
  { id: 'energie', libelle: 'Eau, électricité, gaz, carburant', nature: 'biens' },
  { id: 'prestations', libelle: 'Prestations de services', nature: 'services' },
  { id: 'sous_traitance', libelle: 'Sous-traitance', nature: 'services' },
  { id: 'loyer', libelle: 'Loyer et charges locatives', nature: 'services' },
  { id: 'location', libelle: 'Location de matériel ou de véhicule', nature: 'services' },
  { id: 'entretien', libelle: 'Entretien et réparations', nature: 'services' },
  { id: 'assurance', libelle: 'Assurances', nature: 'services' },
  { id: 'honoraires', libelle: 'Honoraires (comptable, avocat, conseil)', nature: 'services' },
  { id: 'publicite', libelle: 'Publicité et marketing', nature: 'services' },
  { id: 'transport', libelle: 'Transport et livraison', nature: 'services' },
  { id: 'deplacement', libelle: 'Voyages et déplacements', nature: 'services' },
  { id: 'telecom', libelle: 'Téléphone, internet, frais postaux', nature: 'services' },
  { id: 'banque', libelle: 'Frais bancaires', nature: 'services' },
  { id: 'logiciel', libelle: 'Logiciels et abonnements en ligne', nature: 'services' },
  { id: 'formation', libelle: 'Formation et documentation', nature: 'services' },
  { id: 'autre', libelle: 'Autre charge', nature: 'services' },
];
const IDS_CATEGORIES = new Set(CATEGORIES_ACHAT.map(c => c.id));

type Plan = Exclude<PlanComptable, 'LIBRE'>;
const COMPTES_ACHAT: Record<Plan, Record<string, [string, string]>> = {
  PCG: {
    marchandises: ['607000', 'Achats de marchandises'], matieres: ['601000', 'Achats stockes de matieres premieres'],
    fournitures: ['606400', 'Fournitures administratives'], petit_equipement: ['606300', 'Fournitures d entretien et de petit equipement'],
    energie: ['606100', 'Fournitures non stockables (eau, energie)'], prestations: ['604000', 'Achats de prestations de services'],
    sous_traitance: ['611000', 'Sous-traitance generale'], loyer: ['613200', 'Locations immobilieres'], location: ['613500', 'Locations mobilieres'],
    entretien: ['615000', 'Entretien et reparations'], assurance: ['616000', 'Primes d assurances'], honoraires: ['622600', 'Honoraires'],
    publicite: ['623000', 'Publicite, publications, relations publiques'], transport: ['624100', 'Transports sur achats'],
    deplacement: ['625100', 'Voyages et deplacements'], telecom: ['626000', 'Frais postaux et de telecommunications'],
    banque: ['627000', 'Services bancaires et assimiles'], logiciel: ['651100', 'Redevances pour concessions, brevets, licences, logiciels'],
    formation: ['618500', 'Frais de colloques, seminaires, conferences'], autre: ['628000', 'Charges diverses'],
  },
  SYSCOHADA: {
    marchandises: ['601100', 'Achats de marchandises'], matieres: ['602100', 'Achats de matieres premieres'],
    fournitures: ['605500', 'Fournitures de bureau'], petit_equipement: ['605600', 'Achats de petit materiel et outillage'],
    energie: ['605200', 'Fournitures non stockables - electricite'], prestations: ['605000', 'Autres achats'],
    sous_traitance: ['621000', 'Sous-traitance generale'], loyer: ['622200', 'Locations de batiments'], location: ['622400', 'Locations de materiels et outillages'],
    entretien: ['624000', 'Entretien, reparations et maintenance'], assurance: ['625000', 'Primes d assurance'], honoraires: ['632400', 'Honoraires'],
    publicite: ['627000', 'Publicite, publications, relations publiques'], transport: ['611000', 'Transports sur achats'],
    deplacement: ['618100', 'Voyages et deplacements'], telecom: ['628000', 'Frais de telecommunications'],
    banque: ['631000', 'Frais bancaires'], logiciel: ['634000', 'Redevances pour brevets, licences, logiciels'],
    formation: ['633000', 'Frais de formation du personnel'], autre: ['638000', 'Autres charges externes'],
  },
  CGNC: {
    marchandises: ['611100', 'Achats de marchandises'], matieres: ['612100', 'Achats de matieres premieres'],
    fournitures: ['612560', 'Achats de fournitures de bureau'], petit_equipement: ['612550', 'Achats de fournitures d entretien et petit outillage'],
    energie: ['612520', 'Achats d electricite'], prestations: ['612600', 'Achats de travaux, etudes et prestations de service'],
    sous_traitance: ['612600', 'Achats de travaux, etudes et prestations de service'], loyer: ['613100', 'Locations et charges locatives'], location: ['613100', 'Locations et charges locatives'],
    entretien: ['613300', 'Entretien et reparations'], assurance: ['613400', 'Primes d assurances'], honoraires: ['613600', 'Remunerations d intermediaires et honoraires'],
    publicite: ['614400', 'Publicite, publications et relations publiques'], transport: ['614200', 'Transports'],
    deplacement: ['614300', 'Deplacements, missions et receptions'], telecom: ['614500', 'Frais postaux et frais de telecommunications'],
    banque: ['614700', 'Services bancaires'], logiciel: ['614000', 'Autres charges externes'],
    formation: ['614000', 'Autres charges externes'], autre: ['614000', 'Autres charges externes'],
  },
};

const planAchat = (plan: PlanComptable): Plan => (plan === 'LIBRE' ? 'PCG' : plan);

/** Compte de charge d'une categorie, dans le plan du pays. */
export function compteDeCategorie(categorie: string | null | undefined, plan: PlanComptable): [string, string] {
  const t = COMPTES_ACHAT[planAchat(plan)];
  return t[String(categorie || '')] || t.autre;
}
export function natureDeCategorie(categorie: string | null | undefined): NatureAchat {
  return CATEGORIES_ACHAT.find(c => c.id === categorie)?.nature || 'services';
}
export const categorieValide = (c: unknown) => typeof c === 'string' && IDS_CATEGORIES.has(c);
/** Un compte de charge saisi a la main : numerique, classe 6 (charges) ou 2 (immobilisations, etape 3d). */
export const compteChargeValide = (c: unknown) => typeof c === 'string' && /^[26]\d{2,7}$/.test(c.trim());

// ── Fournisseur ──────────────────────────────────────────────────────────────

const FORMES = /\b(SAS|SASU|SARL|EURL|SA|SNC|SCI|SCOP|SELARL|LTD|LIMITED|INC|GMBH|BV|SRL|SPA|LLC|CORP|CO|SOCIETE|STE|ETS)\b/g;

/** Cle stable d'un fournisseur : son SIREN s'il est connu, sinon son nom simplifie. */
export function cleFournisseur(nom: unknown, siren?: unknown): string {
  const s = String(siren || '').replace(/\D/g, '');
  if (s.length >= 9) return 'SIREN:' + s.slice(0, 9);
  const base = String(nom || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/\./g, '').replace(/[^A-Z0-9 ]+/g, ' ').replace(FORMES, ' ').replace(/\s+/g, ' ').trim();
  return base ? 'NOM:' + base.slice(0, 80) : '';
}
/** Code du compte auxiliaire fournisseur (F + 8 caracteres), comme C... pour les clients. */
export function codeFournisseur(nom: string) {
  const base = nom.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  return 'F' + (base || 'DIVERS');
}

// ── Lecture exacte des factures electroniques (XML) ──────────────────────────

export type LectureFacture = {
  fournisseur_nom: string | null; fournisseur_siren: string | null; fournisseur_tva: string | null; fournisseur_iban: string | null;
  type_document: 'facture' | 'avoir'; numero: string | null; date_facture: string | null; date_echeance: string | null;
  devise: string | null; montant_ht: number | null; montant_tva: number | null; montant_ttc: number | null;
  categorie: string | null; nature: NatureAchat | null; confiance: number | null; format?: 'CII' | 'UBL';
};

const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
// Premier contenu de la balise (prefixe d'espace de noms quelconque), dans un bloc donne
function balise(xml: string | null, nom: string): string | null {
  if (!xml) return null;
  const m = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${nom}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${nom}>`).exec(xml);
  return m ? decode(m[1]) : null;
}
function bloc(xml: string | null, nom: string): string | null {
  if (!xml) return null;
  const m = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${nom}(?:\\s[^>]*)?>[\\s\\S]*?</(?:[A-Za-z0-9_-]+:)?${nom}>`).exec(xml);
  return m ? m[0] : null;
}
function baliseAvecSchema(xml: string | null, nom: string, schema: string): string | null {
  if (!xml) return null;
  const m = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${nom}[^>]*schemeID="${schema}"[^>]*>([\\s\\S]*?)</`).exec(xml);
  return m ? decode(m[1]) : null;
}
const nombre = (s: string | null) => {
  if (s == null || s === '') return null;
  const v = Number(String(s).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(v) ? r2(v) : null;
};
const dateIso = (s: string | null) => {
  if (!s) return null;
  const t = s.replace(/\s/g, '');
  if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  return null;
};
const sirenDe = (s: string | null) => { const d = String(s || '').replace(/\D/g, ''); return d.length >= 9 ? d.slice(0, 9) : null; };

/** Facture electronique CII (Factur-X, ZUGFeRD) ou UBL : champs lus tels qu'ecrits. null si ce n'est pas une facture. */
export function lireFactureXml(xml: string): LectureFacture | null {
  if (/CrossIndustryInvoice/.test(xml)) {
    const doc = bloc(xml, 'ExchangedDocument');
    const vendeur = bloc(xml, 'SellerTradeParty');
    const reglement = bloc(xml, 'ApplicableHeaderTradeSettlement');
    const totaux = bloc(reglement, 'SpecifiedTradeSettlementHeaderMonetarySummation');
    const type = balise(doc, 'TypeCode');
    const ht = nombre(balise(totaux, 'TaxBasisTotalAmount'));
    const ttc = nombre(balise(totaux, 'GrandTotalAmount'));
    let tva = nombre(balise(totaux, 'TaxTotalAmount'));
    if (tva == null && ht != null && ttc != null) tva = r2(ttc - ht);
    const avoir = type === '381';
    const signe = (v: number | null) => (v == null ? null : avoir ? -Math.abs(v) : v);
    return {
      format: 'CII',
      fournisseur_nom: balise(vendeur, 'Name'),
      fournisseur_siren: sirenDe(baliseAvecSchema(vendeur, 'ID', '0002') || balise(bloc(vendeur, 'SpecifiedLegalOrganization'), 'ID')),
      fournisseur_tva: baliseAvecSchema(vendeur, 'ID', 'VA'),
      fournisseur_iban: balise(reglement, 'IBANID'),
      type_document: avoir ? 'avoir' : 'facture',
      numero: balise(doc, 'ID'),
      date_facture: dateIso(balise(bloc(doc, 'IssueDateTime'), 'DateTimeString')),
      date_echeance: dateIso(balise(bloc(reglement, 'DueDateDateTime'), 'DateTimeString')),
      devise: (balise(reglement, 'InvoiceCurrencyCode') || '').toUpperCase() || null,
      montant_ht: signe(ht), montant_tva: signe(tva), montant_ttc: signe(ttc),
      categorie: null, nature: null, confiance: 100,
    };
  }
  if (/<(?:[A-Za-z0-9_-]+:)?(Invoice|CreditNote)[\s>]/.test(xml) && /urn:oasis:names:specification:ubl/.test(xml)) {
    const avoir = /<(?:[A-Za-z0-9_-]+:)?CreditNote[\s>]/.test(xml);
    const vendeur = bloc(xml, 'AccountingSupplierParty');
    const totaux = bloc(xml, 'LegalMonetaryTotal');
    // Sans les lignes (InvoiceLine), le premier cbc:ID du document est le numero de facture
    const entete = xml.split(/<(?:[A-Za-z0-9_-]+:)?(?:InvoiceLine|CreditNoteLine|AccountingSupplierParty)[\s>]/)[0];
    const ht = nombre(balise(totaux, 'TaxExclusiveAmount'));
    const ttc = nombre(balise(totaux, 'TaxInclusiveAmount'));
    let tva = nombre(balise(bloc(xml, 'TaxTotal'), 'TaxAmount'));
    if (tva == null && ht != null && ttc != null) tva = r2(ttc - ht);
    const signe = (v: number | null) => (v == null ? null : avoir ? -Math.abs(v) : v);
    return {
      format: 'UBL',
      fournisseur_nom: balise(bloc(vendeur, 'PartyLegalEntity'), 'RegistrationName') || balise(bloc(vendeur, 'PartyName'), 'Name'),
      fournisseur_siren: sirenDe(balise(bloc(vendeur, 'PartyLegalEntity'), 'CompanyID')),
      fournisseur_tva: balise(bloc(vendeur, 'PartyTaxScheme'), 'CompanyID'),
      fournisseur_iban: balise(bloc(bloc(xml, 'PaymentMeans'), 'PayeeFinancialAccount'), 'ID'),
      type_document: avoir ? 'avoir' : 'facture',
      numero: balise(entete, 'ID'),
      date_facture: dateIso(balise(entete, 'IssueDate')),
      date_echeance: dateIso(balise(xml, 'DueDate') || balise(bloc(xml, 'PaymentMeans'), 'PaymentDueDate')),
      devise: (balise(entete, 'DocumentCurrencyCode') || '').toUpperCase() || null,
      montant_ht: signe(ht), montant_tva: signe(tva), montant_ttc: signe(ttc),
      categorie: null, nature: null, confiance: 100,
    };
  }
  return null;
}

// ── Decision du robot ────────────────────────────────────────────────────────

export type RegleFournisseur = { fournisseur_cle: string; compte_charge: string; lib_compte?: string | null; categorie?: string | null; nature?: string | null; nb_validations?: number | null };

/** Raisons pour lesquelles la facture doit etre verifiee (vide = tout est lu et coherent). */
export function controlesAchat(a: FactureAchat, x: { aujourdhui: string; existantes: FactureAchat[]; seuilConfiance?: number }): { raisons: string[]; doublonDe: string | null } {
  const raisons: string[] = [];
  if (!String(a.fournisseur_nom || '').trim()) raisons.push('Fournisseur non lu');
  if (!String(a.numero || '').trim()) raisons.push('Numéro de facture non lu');
  if (!a.date_facture || !/^\d{4}-\d{2}-\d{2}$/.test(String(a.date_facture))) raisons.push('Date de facture non lue');
  else if (String(a.date_facture) > x.aujourdhui) raisons.push('Date de facture dans le futur');
  if (a.montant_ttc == null || n(a.montant_ttc) === 0) raisons.push('Montant TTC non lu');
  if (a.montant_ht == null || a.montant_tva == null) raisons.push('Montant HT ou TVA non lu');
  else if (a.montant_ttc != null && Math.abs(r2(n(a.montant_ht) + n(a.montant_tva) - n(a.montant_ttc))) > 0.02) raisons.push('HT + TVA différent du TTC');
  if (a.montant_ht != null && n(a.montant_ht) !== 0 && a.montant_tva != null) {
    const taux = Math.abs(n(a.montant_tva) / n(a.montant_ht)) * 100;
    if (taux > 21) raisons.push(`Taux de TVA inhabituel (${r2(taux)} %)`);
  }
  if (a.lecture === 'ia' && (a.confiance == null || a.confiance < (x.seuilConfiance ?? 90))) raisons.push(`Lecture incertaine (${a.confiance ?? 0} %)`);
  // Doublons : meme fournisseur et meme numero, ou meme fournisseur, meme date et meme montant
  let doublonDe: string | null = null;
  const actives = x.existantes.filter(e => e.id !== a.id && e.statut !== 'rejetee' && e.fournisseur_cle && e.fournisseur_cle === a.fournisseur_cle);
  const num = String(a.numero || '').trim().toUpperCase();
  const memeNumero = num ? actives.find(e => String(e.numero || '').trim().toUpperCase() === num) : undefined;
  const memeMontant = actives.find(e => e.date_facture === a.date_facture && r2(n(e.montant_ttc)) === r2(n(a.montant_ttc)));
  if (memeNumero) { raisons.push(`Doublon : même numéro déjà reçu (${memeNumero.date_facture || ''})`); doublonDe = memeNumero.id || null; }
  else if (memeMontant) { raisons.push('Doublon possible : même fournisseur, même date, même montant'); doublonDe = memeMontant.id || null; }
  return { raisons, doublonDe };
}

/** Le robot valide seul seulement si rien n'est a verifier ET que le fournisseur a une regle deja validee. */
export function decisionAchat(raisons: string[], regle: RegleFournisseur | null | undefined): { statut: StatutAchat; raisons: string[] } {
  const r = [...raisons];
  if (!regle || !(n(regle.nb_validations) >= 1)) r.push('Nouveau fournisseur : choisissez le compte une fois, le robot le retiendra');
  return { statut: r.length ? 'a_verifier' : 'validee', raisons: r };
}

// ── Etat de paiement et comptabilite ─────────────────────────────────────────

type TxLien = { facture_achat_id?: string | null; statut?: string | null; type?: string | null; created_at?: string | null };
const SORTIE_PAYEE = ['viré', 'confirmé'];

/** Une facture d'achat est comptabilisee quand elle est validee (ou payee). */
export const achatComptabilise = (a: FactureAchat) => a.statut === 'validee' || a.statut === 'payee';

/** Paiements Wallet par facture d'achat (paiements executes seulement). */
export function paiementsWalletParAchat(wallet: TxLien[]): Map<string, TxLien> {
  const m = new Map<string, TxLien>();
  for (const t of wallet || []) if (t.facture_achat_id && t.type !== 'entree' && SORTIE_PAYEE.includes(String(t.statut))) m.set(String(t.facture_achat_id), t);
  return m;
}
/** Paiement en attente dans le Wallet (virement prepare, pas encore fait). */
export function paiementsPrepares(wallet: TxLien[]): Set<string> {
  return new Set((wallet || []).filter(t => t.facture_achat_id && t.statut === 'à_virer').map(t => String(t.facture_achat_id)));
}
export function achatPaye(a: FactureAchat, payes: Map<string, TxLien>) {
  return a.statut === 'payee' || (!!a.id && payes.has(String(a.id)));
}
