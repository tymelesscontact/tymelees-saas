// Declarations de TVA pre-remplies et calendrier fiscal (etape 4a « Xyra, ton propre comptable »).
// Fonctions pures (ecran, serveur et tests) :
// - reglages fiscaux : regime de TVA (franchise, CA3 mensuelle ou trimestrielle, CA12 annuelle),
//   exigibilite des ventes (encaissements ou debits), impot (IS ou IR), jour limite de la CA3 ;
// - periodes a declarer, et pour chacune la declaration calculee depuis les documents (memes regles
//   que la compta : TVA collectee sur les encaissements par defaut, biens deductibles des la facture,
//   services une fois payes, immobilisations a part), chaque montant relie a ses pieces ;
// - ecriture de TVA (journal OD) quand la declaration est deposee : solde la TVA collectee et
//   deductible vers la TVA a payer ou le credit a reporter ; acompte de CA12 vers le compte d'acomptes ;
// - calendrier fiscal (France d'abord) : TVA, acomptes et solde de l'IS, CFE, liasse, assemblee, depot.
// Xyra prepare : la declaration reste a recopier sur impots.gouv (l'envoi direct viendra plus tard).

import { comptesDuPlan, reglesPays, type PlanComptable } from './pays';
import { achatComptabilise, paiementsWalletParAchat } from './achats';
import { immosParAchat, comptesImmoDuPlan, type Immobilisation } from './immobilisations';
import { refsFacturesDansWallet } from './chiffreAffaires';
import type { TxCompta, FactureCompta, NoteFraisCompta, FactureAchatCompta, BanqueCompta } from './comptabilite';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;

export type RegimeTva = 'franchise' | 'mensuel' | 'trimestriel' | 'annuel';
// depuis : jour ou les reglages ont ete confirmes. Les echeances d'avant ne sont jamais « en retard » :
// c'etait l'ancien comptable (ou rien n'etait suivi dans Xyra).
export type ParametresFiscaux = { regime_tva: RegimeTva; exigibilite: 'encaissements' | 'debits'; impot: 'is' | 'ir'; jour_limite: number; confirme: boolean; depuis?: string | null };
export const REGIMES_TVA: { id: RegimeTva; libelle: string; detail: string }[] = [
  { id: 'franchise', libelle: 'Franchise en base (pas de TVA)', detail: 'Tu ne factures pas de TVA et tu ne la récupères pas : aucune déclaration de TVA.' },
  { id: 'mensuel', libelle: 'Réel normal — CA3 chaque mois', detail: 'Une déclaration CA3 chaque mois, pour le mois précédent.' },
  { id: 'trimestriel', libelle: 'Réel normal — CA3 chaque trimestre', detail: 'Possible quand la TVA de l’année est inférieure à 4 000 € : une CA3 par trimestre.' },
  { id: 'annuel', libelle: 'Réel simplifié — CA12 une fois par an', detail: 'Une déclaration CA12 par an, avec deux acomptes (juillet et décembre).' },
];
export const PARAMETRES_DEFAUT: ParametresFiscaux = { regime_tva: 'mensuel', exigibilite: 'encaissements', impot: 'is', jour_limite: 19, confirme: false, depuis: null };

export type TypeDeclaration = 'CA3' | 'CA12' | 'acompte';
export type Ajustements = { tva_due?: number | null; tva_deductible?: number | null; credit_anterieur?: number | null; montant?: number | null; motif?: string | null };
export type DetailTva = { source: 'facture' | 'achat' | 'note'; id: string; piece: string; date: string; libelle: string; base: number; tva: number };
export type LigneTva = { code: string; libelle: string; base: number | null; taxe: number; details: DetailTva[] };
export type CalculTva = {
  type: TypeDeclaration; lignes: LigneTva[];
  ventesHT: number; collectee: number; autreDue: number; tvaBrute: number;
  deductibleBiensServices: number; deductibleImmos: number; autreDeductible: number; creditAnterieur: number; acomptes: number; totalDeductible: number;
  net: number; aPayer: number; credit: number;
  baseAcompte?: number | null; tauxAcompte?: number | null;
};
export type DeclarationTva = {
  id?: string | null; type: TypeDeclaration; periode_debut: string; periode_fin: string; statut: 'brouillon' | 'deposee';
  montants?: CalculTva | null; ajustements?: Ajustements | null;
  deposee_le?: string | null; deposee_par_email?: string | null; valide_le?: string | null; valide_par_email?: string | null;
};
export type PeriodeTva = { cle: string; type: TypeDeclaration; debut: string; fin: string; limite: string; libelle: string; aConfirmer: boolean };
export type DocsTva = { wallet: TxCompta[]; factures: FactureCompta[]; notes: NoteFraisCompta[]; achats: FactureAchatCompta[]; banque: BanqueCompta; immos: Immobilisation[] };

const n = (v: unknown) => { const x = Number(v || 0); return isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round(v * 100) / 100;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const jourDe = (v: unknown) => String(v || '').slice(0, 10);
const dernierJour = (a: number, m: number) => new Date(a, m + 1, 0).getDate(); // m de 0 a 11
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const dateFr = (s: string) => { const [a, m, j] = s.split('-').map(Number); return `${j} ${MOIS[m - 1]} ${a}`; };
export const TOLERANCE = 0.01;

// Memes regles que la compta (app/lib/comptabilite.ts), recopiees pour eviter un import circulaire
const factureEmise = (f: FactureCompta) => f.statut !== 'brouillon' && !!f.numero;
const noteComptee = (nf: NoteFraisCompta) => nf.statut === 'validé' || nf.statut === 'remboursé';
const tvaNote = (nf: NoteFraisCompta) => n(nf.tva_deductible ?? nf.tva);

/** Reglages lus en base (ou par defaut, a confirmer), toujours valides. */
export function parametresFiscaux(row: Ligne | null | undefined): ParametresFiscaux {
  if (!row) return { ...PARAMETRES_DEFAUT };
  const regime = REGIMES_TVA.some(r => r.id === row.regime_tva) ? row.regime_tva as RegimeTva : PARAMETRES_DEFAUT.regime_tva;
  const jour = Math.round(n(row.jour_limite));
  return {
    regime_tva: regime,
    exigibilite: row.exigibilite === 'debits' ? 'debits' : 'encaissements',
    impot: row.impot === 'ir' ? 'ir' : 'is',
    jour_limite: jour >= 1 && jour <= 31 ? jour : PARAMETRES_DEFAUT.jour_limite,
    confirme: true,
    depuis: /^\d{4}-\d{2}-\d{2}/.test(String(row.created_at || '')) ? String(row.created_at).slice(0, 10) : null,
  };
}

/** Le jour j du mois m (0-11), ramene au dernier jour du mois si besoin. */
const jourDuMois = (a: number, m: number, j: number) => { const d = new Date(a, m, 1); return iso(new Date(d.getFullYear(), d.getMonth(), Math.min(j, dernierJour(d.getFullYear(), d.getMonth())))); };

/** 2e jour ouvre apres le 1er mai (date limite de la CA12 et de la liasse d'un exercice clos le 31 decembre). */
export function deuxiemeJourOuvreMai(annee: number): string {
  const d = new Date(annee, 4, 2);
  let compte = 0;
  for (;;) {
    const jour = d.getDay();
    if (jour !== 0 && jour !== 6 && !(d.getMonth() === 4 && d.getDate() === 8)) compte++;
    if (compte === 2) return iso(d);
    d.setDate(d.getDate() + 1);
  }
}

/** Fin de l'exercice qui contient la date (cloture MM-JJ, 31 decembre par defaut). */
export function finExercice(dateCloture: string | null | undefined, date: string): string {
  const [mm, jj] = String(dateCloture || '12-31').split('-').map(Number);
  const mois = mm >= 1 && mm <= 12 ? mm - 1 : 11;
  const a = Number(date.slice(0, 4));
  const fin = (annee: number) => iso(new Date(annee, mois, Math.min(jj || 31, dernierJour(annee, mois))));
  return fin(a) >= date ? fin(a) : fin(a + 1);
}
const lendemain = (s: string) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + 1); return iso(d); };
const veille = (s: string) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() - 1); return iso(d); };
const plusMois = (s: string, mois: number) => { const [a, m, j] = s.split('-').map(Number); return jourDuMois(a, m - 1 + mois, j); };
const finDeMois = (s: string) => { const [a, m] = s.split('-').map(Number); return iso(new Date(a, m - 1, dernierJour(a, m - 1))); };

/** Debut de l'exercice qui se termine a fin. */
const debutExercice = (fin: string) => lendemain(plusMoisFin(fin, -12));
// Meme jour de fin de mois, n mois plus tot (31/12 -> 31/12 de l'an d'avant, 30/06 -> 30/06)
function plusMoisFin(fin: string, mois: number) {
  const [a, m, j] = fin.split('-').map(Number);
  const d = new Date(a, m - 1 + mois, 1);
  const finMois = j >= dernierJour(a, m - 1);
  return iso(new Date(d.getFullYear(), d.getMonth(), finMois ? dernierJour(d.getFullYear(), d.getMonth()) : Math.min(j, dernierJour(d.getFullYear(), d.getMonth()))));
}

/** Date limite de la CA12 et de la liasse : 2e jour ouvre apres le 1er mai (cloture au 31/12), sinon 3 mois apres la cloture. */
export function limiteAnnuelle(finEx: string): string {
  return finEx.slice(5) === '12-31' ? deuxiemeJourOuvreMai(Number(finEx.slice(0, 4)) + 1) : finDeMois(plusMois(finEx, 3));
}

/**
 * Periodes a declarer : les 12 derniers mois (4 trimestres, 2 exercices) termines et la periode en cours,
 * jamais avant le debut de la compta dans Xyra. CA12 : avec ses deux acomptes (juillet et decembre).
 */
export function periodesTva(p: ParametresFiscaux, o: { aujourdhui: string; debut?: string | null; dateCloture?: string | null; pays?: string | null }): PeriodeTva[] {
  if (p.regime_tva === 'franchise') return [];
  const fr = reglesPays(o.pays).code === 'FR';
  const res: PeriodeTva[] = [];
  const debutMin = o.debut && o.debut > '1900-01-01' ? o.debut : null;
  const garde = (per: PeriodeTva) => { if (!debutMin || per.fin >= debutMin) res.push(per); };
  const [a, m] = o.aujourdhui.split('-').map(Number);
  if (p.regime_tva === 'mensuel' || p.regime_tva === 'trimestriel') {
    const pas = p.regime_tva === 'mensuel' ? 1 : 3;
    // Debut de la periode en cours (mois ou trimestre civil)
    let mDebut = pas === 1 ? m - 1 : Math.floor((m - 1) / 3) * 3;
    const nb = pas === 1 ? 13 : 5;
    const liste: PeriodeTva[] = [];
    for (let i = 0; i < nb; i++, mDebut -= pas) {
      const d = new Date(a, mDebut, 1), f = new Date(d.getFullYear(), d.getMonth() + pas, 0);
      const debut = iso(d), fin = iso(f);
      const libelle = pas === 1 ? `${MOIS[d.getMonth()]} ${d.getFullYear()}` : `${Math.floor(d.getMonth() / 3) + 1}ᵉ trimestre ${d.getFullYear()}`;
      liste.push({ cle: `CA3:${debut}`, type: 'CA3', debut, fin, limite: jourDuMois(f.getFullYear(), f.getMonth() + 1, p.jour_limite), libelle: `CA3 — ${libelle}`, aConfirmer: !fr });
    }
    liste.reverse().forEach(garde);
    return res;
  }
  // CA12 : exercice en cours et les deux precedents, acomptes de juillet et decembre de l'exercice
  const finEnCours = finExercice(o.dateCloture, o.aujourdhui);
  const fins = [plusMoisFin(finEnCours, -24), plusMoisFin(finEnCours, -12), finEnCours];
  for (const fin of fins) {
    const debut = debutExercice(fin);
    const cloture31 = fin.slice(5) === '12-31';
    // Acomptes : juillet (55 %) et decembre (40 %) de l'exercice ; exercice non civil : a confirmer
    for (let an = Number(debut.slice(0, 4)); an <= Number(fin.slice(0, 4)); an++) {
      for (const [mois, libelle] of [[6, 'juillet'], [11, 'décembre']] as const) {
        const premier = iso(new Date(an, mois, 1));
        if (premier < debut || premier > fin) continue;
        garde({ cle: `acompte:${premier}`, type: 'acompte', debut: premier, fin: finDeMois(premier), limite: jourDuMois(an, mois, p.jour_limite), libelle: `Acompte de TVA de ${libelle} ${an}`, aConfirmer: !fr || !cloture31 });
      }
    }
    garde({ cle: `CA12:${debut}`, type: 'CA12', debut, fin, limite: limiteAnnuelle(fin), libelle: `CA12 — exercice ${debut.slice(0, 4) === fin.slice(0, 4) ? fin.slice(0, 4) : `${debut.slice(0, 4)}-${fin.slice(0, 4)}`}`, aConfirmer: !fr });
  }
  return res.sort((x, y) => x.debut.localeCompare(y.debut) || (x.type === 'CA12' ? 1 : -1));
}

/** Taux d'une facture de vente : celui de la facture, sinon TVA / HT. */
function tauxDe(f: Ligne): number {
  const t = Number(f.taux_tva);
  if (f.taux_tva != null && String(f.taux_tva).trim() !== '' && isFinite(t)) return r2(t);
  const ttc = n(f.montant_ttc), tva = n(f.montant_tva), ht = f.montant_ht != null ? n(f.montant_ht) : ttc - tva;
  return ht ? Math.round((tva / ht) * 1000) / 10 : 0;
}
// Lignes de la CA3 (France) par taux ; autre taux : a reporter sur la ligne de son taux
const LIGNES_TAUX: Record<string, [string, string]> = { '20': ['08', 'Taux normal 20 %'], '10': ['9B', 'Taux réduit 10 %'], '5.5': ['09', 'Taux réduit 5,5 %'], '2.1': ['', 'Taux particulier 2,1 %'] };

/** Dates de paiement connues : mouvement de banque relie (sa date), sinon paiement du Wallet. */
function datesPaiement(docs: DocsTva) {
  const parPointage = new Map<string, string>();
  for (const l of docs.banque?.lignes || []) if (l.statut === 'pointee' && l.pointe_type && l.pointe_id && l.date_operation) parPointage.set(`${l.pointe_type}:${l.pointe_id}`, jourDe(l.date_operation));
  const refs = refsFacturesDansWallet(docs.wallet || []);
  const encaissementParFacture = new Map<string, string>();
  for (const t of docs.wallet || []) {
    if (t.type !== 'entree' || t.statut !== 'confirmé' || !t.ref || !refs.has(String(t.ref))) continue;
    encaissementParFacture.set(String(t.ref), parPointage.get(`wallet:${t.id}`) || jourDe(t.created_at));
  }
  const paiementsAchat = paiementsWalletParAchat(docs.wallet || []);
  return {
    // Facture de vente payee : encaissement Wallet, sinon mouvement de banque relie, sinon date d'emission
    vente: (f: FactureCompta) => (f.numero && encaissementParFacture.get(String(f.numero))) || parPointage.get(`facture:${f.id}`) || jourDe(f.date_emission || f.created_at),
    // Facture d'achat de services : paiement Wallet (ou sa banque), banque reliee, date de paiement saisie
    achat: (a: FactureAchatCompta): string | null => {
      const t = a.id ? paiementsAchat.get(String(a.id)) : undefined;
      if (t) return parPointage.get(`wallet:${(t as Ligne).id}`) || parPointage.get(`achat:${a.id}`) || jourDe(t.created_at);
      if (a.statut !== 'payee') return null;
      return parPointage.get(`achat:${a.id}`) || jourDe(a.date_paiement || a.date_facture || a.created_at) || null;
    },
  };
}

/** Declaration calculee depuis les documents, sur la periode [debut, fin] (jamais avant le debut de la compta). */
export function calculerTva(docs: DocsTva, per: { type: TypeDeclaration; debut: string; fin: string }, p: ParametresFiscaux, o: { pays?: string | null; debutCompta?: string | null; creditAnterieur?: number; acomptes?: number; ajustements?: Ajustements | null; baseAcompte?: number | null } = {}): CalculTva {
  const aj = o.ajustements || {};
  if (per.type === 'acompte') {
    // Acompte de CA12 : 55 % (juillet) puis 40 % (decembre) de la TVA due l'annee d'avant, avant TVA sur immobilisations
    const taux = per.debut.slice(5, 7) === '07' ? 55 : 40; // juillet 55 %, decembre 40 %
    const base = o.baseAcompte ?? null;
    const calcule = base != null && base >= 1000 ? r2(base * taux / 100) : 0;
    const montant = aj.montant != null && isFinite(Number(aj.montant)) ? r2(Math.max(0, Number(aj.montant))) : calcule;
    return { type: 'acompte', lignes: [{ code: '', libelle: `Acompte (${taux} % de la TVA due l’an dernier)`, base, taxe: montant, details: [] }], ventesHT: 0, collectee: 0, autreDue: 0, tvaBrute: montant, deductibleBiensServices: 0, deductibleImmos: 0, autreDeductible: 0, creditAnterieur: 0, acomptes: 0, totalDeductible: 0, net: montant, aPayer: montant, credit: 0, baseAcompte: base, tauxAcompte: taux };
  }
  const fr = reglesPays(o.pays).code === 'FR';
  const debut = o.debutCompta && o.debutCompta > per.debut ? o.debutCompta : per.debut;
  const dans = (d: string | null | undefined) => !!d && d >= debut && d <= per.fin;
  const dates = datesPaiement(docs);

  // TVA collectee : par taux. Encaissements : facture payee, a la date du paiement ; debits : a l'emission.
  const parTaux = new Map<string, LigneTva>();
  const sansTva: LigneTva = { code: fr ? '04-07' : '', libelle: 'Opérations sans TVA (exonérées, export…)', base: 0, taxe: 0, details: [] };
  let ventesHT = 0;
  for (const f of docs.factures || []) {
    if (!factureEmise(f)) continue;
    if (p.exigibilite === 'encaissements' && f.statut !== 'payée') continue;
    const date = p.exigibilite === 'encaissements' ? dates.vente(f) : jourDe(f.date_emission || f.created_at);
    if (!dans(date)) continue;
    const ttc = n(f.montant_ttc), tva = r2(n(f.montant_tva)), ht = r2(f.montant_ht != null ? n(f.montant_ht) : ttc - tva);
    const detail: DetailTva = { source: 'facture', id: String(f.id || ''), piece: String(f.numero || ''), date, libelle: `${ttc < 0 ? 'Avoir' : 'Facture'} ${f.numero || ''} ${f.client_nom || ''}`.replace(/\s+/g, ' ').trim(), base: ht, tva };
    if (!tva) { sansTva.base = r2((sansTva.base || 0) + ht); sansTva.details.push(detail); continue; }
    ventesHT = r2(ventesHT + ht);
    const taux = tauxDe(f as Ligne), k = String(taux);
    const [code, libelle] = LIGNES_TAUX[k] || ['', `Taux ${String(taux).replace('.', ',')} %`];
    const l = parTaux.get(k) || { code: fr ? code : '', libelle, base: 0, taxe: 0, details: [] };
    l.base = r2((l.base || 0) + ht); l.taxe = r2(l.taxe + tva); l.details.push(detail);
    parTaux.set(k, l);
  }
  const collecte = [...parTaux.entries()].sort((x, y) => Number(y[0]) - Number(x[0])).map(([, l]) => l);
  const collectee = r2(collecte.reduce((s, l) => s + l.taxe, 0));

  // TVA deductible : immobilisations (ligne 19), autres biens et services (ligne 20)
  const biens = immosParAchat(docs.immos || []);
  const immos: LigneTva = { code: fr ? '19' : '', libelle: 'Biens constituant des immobilisations', base: null, taxe: 0, details: [] };
  const abs: LigneTva = { code: fr ? '20' : '', libelle: 'Autres biens et services', base: null, taxe: 0, details: [] };
  for (const a of docs.achats || []) {
    if (!achatComptabilise(a)) continue;
    const tva = r2(n(a.montant_tva));
    if (!tva) continue;
    const bien = a.id ? biens.get(String(a.id)) : undefined;
    // Biens et immobilisations : des la facture ; services : une fois payes
    const date = bien || a.nature === 'biens' ? jourDe(a.date_facture || a.created_at) : dates.achat(a);
    if (!dans(date)) continue;
    const ttc = n(a.montant_ttc), ht = r2(a.montant_ht != null ? n(a.montant_ht) : ttc - tva);
    const l = bien ? immos : abs;
    l.taxe = r2(l.taxe + tva);
    l.details.push({ source: 'achat', id: String(a.id || ''), piece: String(a.numero || ''), date: date as string, libelle: `${ttc < 0 ? 'Avoir' : 'Facture'} ${a.numero || ''} ${a.fournisseur_nom || ''}`.replace(/\s+/g, ' ').trim(), base: ht, tva });
  }
  for (const nf of docs.notes || []) {
    if (!noteComptee(nf)) continue;
    const tva = r2(tvaNote(nf)), date = jourDe(nf.date || nf.created_at);
    if (!tva || !dans(date)) continue;
    abs.taxe = r2(abs.taxe + tva);
    abs.details.push({ source: 'note', id: String((nf as Ligne).id || ''), piece: `NDF-${date}`, date, libelle: `Note de frais ${nf.marchand || nf.categorie || ''}`.trim(), base: r2(n(nf.montant) - tva), tva });
  }

  const autreDue = r2(n(aj.tva_due)), autreDeductible = r2(n(aj.tva_deductible));
  const creditAnterieur = r2(aj.credit_anterieur != null && isFinite(Number(aj.credit_anterieur)) ? Math.max(0, Number(aj.credit_anterieur)) : Math.max(0, o.creditAnterieur || 0));
  const acomptes = per.type === 'CA12' ? r2(Math.max(0, o.acomptes || 0)) : 0;
  const tvaBrute = r2(collectee + autreDue);
  const totalDeductible = r2(immos.taxe + abs.taxe + autreDeductible + creditAnterieur);
  const net = r2(tvaBrute - totalDeductible);
  const reste = r2(net - acomptes);
  const lignes: LigneTva[] = [
    { code: fr ? '01' : '', libelle: 'Ventes, prestations de services (montant HT)', base: ventesHT, taxe: 0, details: [] },
    ...collecte,
  ];
  if (sansTva.details.length) lignes.push(sansTva);
  if (autreDue) lignes.push({ code: fr ? '15' : '', libelle: `Autre TVA due (saisie à la main${aj.motif ? ` : ${aj.motif}` : ''})`, base: null, taxe: autreDue, details: [] });
  lignes.push({ code: fr ? '16' : '', libelle: 'Total de la TVA brute due', base: null, taxe: tvaBrute, details: [] });
  lignes.push(immos, abs);
  if (autreDeductible) lignes.push({ code: fr ? '21' : '', libelle: `Autre TVA à déduire (saisie à la main${aj.motif ? ` : ${aj.motif}` : ''})`, base: null, taxe: autreDeductible, details: [] });
  if (creditAnterieur) lignes.push({ code: fr ? '22' : '', libelle: 'Report du crédit de la déclaration précédente', base: null, taxe: creditAnterieur, details: [] });
  lignes.push({ code: fr ? '23' : '', libelle: 'Total de la TVA déductible', base: null, taxe: totalDeductible, details: [] });
  if (acomptes) lignes.push({ code: '', libelle: 'Acomptes déjà versés', base: null, taxe: acomptes, details: [] });
  if (reste >= 0) lignes.push({ code: fr ? (per.type === 'CA3' ? '28' : '') : '', libelle: per.type === 'CA12' && acomptes ? 'Solde de TVA à payer' : 'TVA nette due', base: null, taxe: reste, details: [] });
  else lignes.push({ code: fr ? (per.type === 'CA3' ? '27' : '') : '', libelle: 'Crédit de TVA à reporter', base: null, taxe: -reste, details: [] });
  return {
    type: per.type, lignes, ventesHT, collectee, autreDue, tvaBrute,
    deductibleBiensServices: abs.taxe, deductibleImmos: immos.taxe, autreDeductible, creditAnterieur, acomptes, totalDeductible,
    net, aPayer: Math.max(0, reste), credit: Math.max(0, -reste),
  };
}

/** La declaration deposee ne correspond plus aux documents (piece ajoutee, modifiee ou supprimee depuis). */
export function ecartDeclaration(depose: CalculTva | null | undefined, recalcul: CalculTva): number {
  if (!depose) return 0;
  if (depose.type === 'acompte') return 0;
  const a = r2(n(depose.collectee) - recalcul.collectee);
  const b = r2(n(depose.deductibleBiensServices) + n(depose.deductibleImmos) - recalcul.deductibleBiensServices - recalcul.deductibleImmos);
  return Math.abs(a) >= TOLERANCE || Math.abs(b) >= TOLERANCE ? r2(a - b) || TOLERANCE : 0;
}

export type StatutPeriode = 'en_cours' | 'a_deposer' | 'en_retard' | 'deposee' | 'validee' | 'avant_suivi';
export type PeriodeEtat = PeriodeTva & { statut: StatutPeriode; jours: number; declaration: DeclarationTva | null; calcul: CalculTva; recalcul: CalculTva; ecart: number };

const joursEntre = (a: string, b: string) => Math.round((new Date(`${a}T12:00:00`).getTime() - new Date(`${b}T12:00:00`).getTime()) / 86400000);

/**
 * Situation de chaque periode : declaration deposee (montants figes) ou calculee maintenant,
 * credit reporte d'une declaration a l'autre, acomptes deduits de la CA12, ecart si les documents ont bouge.
 */
export function situationTva(x: { docs: DocsTva; params: ParametresFiscaux; declarations: DeclarationTva[]; aujourdhui: string; debut?: string | null; dateCloture?: string | null; pays?: string | null }): PeriodeEtat[] {
  const periodes = periodesTva(x.params, { aujourdhui: x.aujourdhui, debut: x.debut, dateCloture: x.dateCloture, pays: x.pays });
  const decl = new Map(x.declarations.map(d => [`${d.type}:${jourDe(d.periode_debut)}`, d]));
  const deposees = x.declarations.filter(d => d.statut === 'deposee' && d.montants).sort((a, b) => jourDe(a.periode_debut).localeCompare(jourDe(b.periode_debut)));
  const res: PeriodeEtat[] = [];
  // Credit de la derniere declaration deposee avant la premiere periode affichee
  const premiere = periodes.find(p => p.type !== 'acompte');
  let credit = premiere ? n([...deposees].filter(d => d.type !== 'acompte' && jourDe(d.periode_debut) < premiere.debut).pop()?.montants?.credit) : 0;
  // TVA due de la CA12 precedente (base des acomptes) : avant deduction de la TVA sur immobilisations
  const baseAcompteAvant = (debutEx: string) => {
    const prec = [...deposees].filter(d => d.type === 'CA12' && jourDe(d.periode_debut) < debutEx).pop();
    return prec?.montants ? r2(n(prec.montants.net) + n(prec.montants.deductibleImmos)) : null;
  };
  for (const per of periodes) {
    const d = decl.get(per.cle) || null;
    let acomptes = 0, baseAcompte: number | null = null;
    if (per.type === 'CA12') acomptes = deposees.filter(a => a.type === 'acompte' && jourDe(a.periode_debut) >= per.debut && jourDe(a.periode_debut) <= per.fin).reduce((s, a) => s + n(a.montants?.aPayer), 0);
    if (per.type === 'acompte') {
      const ex = periodes.find(q => q.type === 'CA12' && per.debut >= q.debut && per.debut <= q.fin);
      baseAcompte = baseAcompteAvant(ex ? ex.debut : per.debut);
    }
    const recalcul = calculerTva(x.docs, per, x.params, { pays: x.pays, debutCompta: x.debut, creditAnterieur: credit, acomptes, ajustements: d?.ajustements, baseAcompte });
    const deposee = d?.statut === 'deposee' && d.montants ? d.montants : null;
    const calcul = deposee || recalcul;
    if (per.type !== 'acompte') credit = n(calcul.credit);
    const suivi = x.params.depuis || x.aujourdhui;
    const statut: StatutPeriode = deposee ? (d?.valide_le ? 'validee' : 'deposee') : per.fin >= x.aujourdhui ? 'en_cours' : per.limite < suivi ? 'avant_suivi' : per.limite < x.aujourdhui ? 'en_retard' : 'a_deposer';
    res.push({ ...per, statut, jours: joursEntre(per.limite, x.aujourdhui), declaration: d, calcul, recalcul, ecart: deposee ? ecartDeclaration(deposee, recalcul) : 0 });
  }
  return res;
}

/** Comptes de l'ecriture de TVA dans le plan du pays. */
function comptesTva(plan: PlanComptable) {
  const K = comptesDuPlan(plan), I = comptesImmoDuPlan(plan);
  return {
    collectee: K.tvaCollectee, deductible: K.tvaDeductible, immo: I.tvaImmo, attente: K.attente,
    aDecaisser: K.tvaADecaisser, credit: K.creditTva,
    // Acomptes de la CA12 : compte francais ; ailleurs, compte d'attente (le cabinet le classe)
    acomptes: (plan === 'PCG' || plan === 'LIBRE' ? ['445810', 'Acomptes regime simplifie d imposition'] : K.attente) as [string, string],
  };
}

export type EcritureTva = { journal: 'OD'; libJournal: string; date: Date; piece: string; libelle: string; lignes: { compte: string; libCompte: string; debit: number; credit: number }[]; source: { type: string; id: string } };

/**
 * Ecritures des declarations deposees (journal OD, a la fin de la periode) :
 * TVA collectee et deductible soldees vers la TVA a payer ou le credit a reporter.
 * Lignes saisies a la main : compte d'attente (le cabinet les justifie et les classe).
 */
export function ecrituresTva(declarations: DeclarationTva[], plan: PlanComptable = 'PCG'): EcritureTva[] {
  const C = comptesTva(plan);
  const res: EcritureTva[] = [];
  for (const d of declarations || []) {
    const m = d.montants;
    if (d.statut !== 'deposee' || !m || !d.id) continue;
    const fin = jourDe(d.periode_fin), date = new Date(`${fin}T12:00:00`);
    if (isNaN(date.getTime())) continue;
    const lignes: EcritureTva['lignes'] = [];
    const ajoute = ([compte, libCompte]: [string, string], montant: number, sens: 'D' | 'C') => {
      const v = r2(montant);
      if (!v) return;
      const debit = (sens === 'D') === (v > 0);
      lignes.push({ compte, libCompte, debit: debit ? Math.abs(v) : 0, credit: debit ? 0 : Math.abs(v) });
    };
    const mois = jourDe(d.periode_debut).slice(0, 7).replace('-', '');
    if (d.type === 'acompte') {
      ajoute(C.acomptes, n(m.aPayer), 'D');
      ajoute(C.aDecaisser, n(m.aPayer), 'C');
      if (lignes.length) res.push({ journal: 'OD', libJournal: 'Operations diverses', date, piece: `ACPT-TVA-${mois}`, libelle: `Acompte de TVA ${jourDe(d.periode_debut).slice(0, 7)}`, lignes, source: { type: 'declaration_tva', id: String(d.id) } });
      continue;
    }
    ajoute(C.collectee, n(m.collectee), 'D');
    ajoute(C.attente, n(m.autreDue), 'D');
    ajoute(C.deductible, n(m.deductibleBiensServices), 'C');
    ajoute(C.immo, n(m.deductibleImmos), 'C');
    ajoute(C.attente, n(m.autreDeductible), 'C');
    ajoute(C.credit, n(m.creditAnterieur), 'C');
    ajoute(C.acomptes, n(m.acomptes), 'C');
    ajoute(C.aDecaisser, n(m.aPayer), 'C');
    ajoute(C.credit, n(m.credit), 'D');
    if (lignes.length < 2) continue;
    const piece = d.type === 'CA12' ? `TVA-CA12-${fin.slice(0, 4)}` : `TVA-${mois}`;
    res.push({ journal: 'OD', libJournal: 'Operations diverses', date, piece, libelle: `Declaration de TVA ${d.type} ${jourDe(d.periode_debut)} au ${fin}`, lignes, source: { type: 'declaration_tva', id: String(d.id) } });
  }
  return res;
}

// ── Calendrier fiscal ──────────────────────────────────────────────────────

export type CategorieEcheance = 'tva' | 'is' | 'cfe' | 'liasse' | 'juridique';
export type StatutEcheance = 'fait' | 'en_retard' | 'bientot' | 'a_venir' | 'en_cours';
export type EcheanceFiscale = { cle: string; categorie: CategorieEcheance; libelle: string; limite: string; statut: StatutEcheance; jours: number; montant: number | null; detail: string; aConfirmer: boolean; periode?: string };
export const JOURS_RAPPEL = 7;

/**
 * Echeances des 3 derniers mois (toujours, si elles ne sont pas faites) et des 12 prochains mois.
 * faits : cle -> date (table echeances_fiscales) ; juridiques : assemblee et depot (app/lib/echeancesJuridiques.ts).
 */
export function calendrierFiscal(x: {
  params: ParametresFiscaux; periodes: PeriodeEtat[]; aujourdhui: string; pays?: string | null; dateCloture?: string | null;
  faits?: Record<string, string | null>; debut?: string | null; juridiques?: { type: string; libelle: string; limite: string; exercice: number; fait_le: string | null; aConfirmer: boolean; base: string }[];
  impots?: Record<string, { impot: number; soldeIs: number }>; // impot calcule a la cloture (etape 4b), par exercice
}): EcheanceFiscale[] {
  const fr = reglesPays(x.pays).code === 'FR';
  const faits = x.faits || {};
  const res: EcheanceFiscale[] = [];
  const statut = (limite: string, fait: boolean): StatutEcheance => {
    if (fait) return 'fait';
    const j = joursEntre(limite, x.aujourdhui);
    return j < 0 ? 'en_retard' : j <= 30 ? 'bientot' : 'a_venir';
  };
  const ajoute = (e: Omit<EcheanceFiscale, 'statut' | 'jours'> & { fait?: boolean; statut?: StatutEcheance }) => {
    const fait = e.fait ?? !!faits[e.cle];
    res.push({ cle: e.cle, categorie: e.categorie, libelle: e.libelle, limite: e.limite, montant: e.montant, detail: e.detail, aConfirmer: e.aConfirmer, periode: e.periode, statut: e.statut || statut(e.limite, fait), jours: joursEntre(e.limite, x.aujourdhui) });
  };

  const suivi = x.params.depuis || x.aujourdhui;
  for (const p of x.periodes) {
    if (p.statut === 'avant_suivi') continue;
    const fait = p.statut === 'deposee' || p.statut === 'validee';
    ajoute({
      cle: p.cle, categorie: 'tva', libelle: p.libelle, limite: p.limite, montant: p.calcul.aPayer || null, periode: p.cle, aConfirmer: p.aConfirmer, fait,
      statut: !fait && p.statut === 'en_cours' ? 'en_cours' : undefined,
      detail: p.type === 'acompte'
        ? (p.calcul.baseAcompte == null ? 'Montant à saisir : Xyra n’a pas la CA12 de l’an dernier.' : p.calcul.aPayer ? `${p.calcul.tauxAcompte} % de la TVA due l’an dernier.` : 'Pas d’acompte : la TVA de l’an dernier est inférieure à 1 000 €.')
        : p.statut === 'en_cours' ? `Période en cours, jusqu’au ${dateFr(p.fin)}.` : p.calcul.credit ? `Crédit de TVA de ${p.calcul.credit.toFixed(2).replace('.', ',')} à reporter.` : '',
    });
  }

  if (fr) {
    const finEnCours = finExercice(x.dateCloture, x.aujourdhui);
    const finPrec = plusMoisFin(finEnCours, -12);
    // Impot sur les societes : acomptes le 15 des 3e, 6e, 9e et 12e mois ; solde le 15 du 4e mois apres la cloture
    if (x.params.impot === 'is') {
      for (const fin of [finPrec, finEnCours, plusMoisFin(finEnCours, 12)]) {
        const deb = debutExercice(fin);
        // Impot de l'exercice precedent calcule a la cloture : acompte = le quart, rien sous 3 000 €
        const prec = x.impots?.[String(Number(fin.slice(0, 4)) - 1)];
        const acompte = prec ? (prec.impot > 3000 ? Math.round(prec.impot * 25) / 100 : 0) : null;
        for (const k of [3, 6, 9, 12]) {
          const [a, m] = deb.split('-').map(Number);
          const limite = jourDuMois(a, m - 1 + k - 1, 15);
          ajoute({ cle: `IS-ACOMPTE:${limite}`, categorie: 'is', libelle: `Acompte d’impôt sur les sociétés n°${k / 3}`, limite, montant: acompte || null, aConfirmer: false, detail: acompte === null ? 'Seulement si l’impôt de l’an dernier dépasse 3 000 €. Relevé 2571 sur impots.gouv.' : acompte ? 'Le quart de l’impôt de l’an dernier (calculé à la clôture). Relevé 2571 sur impots.gouv.' : 'Pas d’acompte : l’impôt de l’an dernier ne dépasse pas 3 000 € (calculé à la clôture).' });
        }
        // Cloture au 31 decembre : le 15 mai ; sinon le 15 du 4e mois apres la cloture
        const solde = fin.slice(5) === '12-31' ? `${Number(fin.slice(0, 4)) + 1}-05-15` : jourDuMois(Number(fin.slice(0, 4)), Number(fin.slice(5, 7)) - 1 + 4, 15);
        const imp = x.impots?.[fin.slice(0, 4)];
        ajoute({ cle: `IS-SOLDE:${fin.slice(0, 4)}`, categorie: 'is', libelle: `Solde de l’impôt sur les sociétés (exercice ${fin.slice(0, 4)})`, limite: solde, montant: imp && imp.soldeIs > 0 ? Math.round(imp.soldeIs * 100) / 100 : null, aConfirmer: false, detail: imp ? (imp.soldeIs > 0 ? 'Impôt calculé à la clôture, moins les acomptes payés. Relevé de solde 2572.' : 'Rien à payer : les acomptes couvrent l’impôt calculé à la clôture (excédent remboursable). Relevé de solde 2572.') : 'Relevé de solde 2572.' });
      }
    }
    // Liasse fiscale (2065 + 2033 ou 2050 ; IR : 2031 ou 2035) de l'exercice clos
    for (const fin of [finPrec, finEnCours]) {
      ajoute({ cle: `LIASSE:${fin.slice(0, 4)}`, categorie: 'liasse', libelle: `Liasse fiscale — exercice ${fin.slice(0, 4)}`, limite: limiteAnnuelle(fin), montant: null, aConfirmer: false, detail: `${x.params.impot === 'is' ? 'Déclaration 2065 avec les tableaux 2033 ou 2050' : 'Déclaration 2031 ou 2035'}. En ligne, un délai de 15 jours en plus est accordé en général.` });
    }
    // CFE : 15 decembre (avis a consulter dans l'espace professionnel)
    const an = Number(x.aujourdhui.slice(0, 4));
    for (const a of [an - 1, an, an + 1]) ajoute({ cle: `CFE:${a}`, categorie: 'cfe', libelle: `Cotisation foncière des entreprises (CFE) ${a}`, limite: `${a}-12-15`, montant: null, aConfirmer: false, detail: 'Avis à consulter dans ton espace professionnel impots.gouv (pas d’envoi papier).' });
  }
  for (const j of x.juridiques || []) {
    const cle = `${j.type === 'ag' ? 'AG' : 'DEPOT'}:${j.exercice}`;
    ajoute({ cle, categorie: 'juridique', libelle: `${j.libelle} — exercice ${j.exercice}`, limite: j.limite, montant: null, aConfirmer: j.aConfirmer, detail: j.base, fait: !!j.fait_le || !!faits[cle] });
  }

  const min = veille(plusMois(x.aujourdhui, -3)), max = plusMois(x.aujourdhui, 12);
  return res
    .filter(e => e.limite <= max && (e.limite >= min || e.statut === 'en_retard'))
    // Rien avant le debut de la compta dans Xyra, ni avant le suivi fiscal (l'ancien comptable s'en occupait)
    .filter(e => !x.debut || e.limite >= x.debut)
    .filter(e => e.statut === 'fait' || e.limite >= suivi)
    // Une echeance tres ancienne jamais faite (avant la compta dans Xyra) n'encombre pas le calendrier
    .filter(e => !(e.statut === 'en_retard' && e.limite < plusMois(x.aujourdhui, -15)))
    .sort((a, b) => a.limite.localeCompare(b.limite) || a.libelle.localeCompare(b.libelle));
}

/** Echeances a rappeler : pas faites, dans les JOURS_RAPPEL prochains jours (ou en retard depuis peu). */
export function echeancesARappeler(cal: EcheanceFiscale[]): EcheanceFiscale[] {
  return cal.filter(e => (e.statut === 'bientot' || e.statut === 'en_retard') && e.jours <= JOURS_RAPPEL && e.jours >= -3);
}

export function resumeCalendrier(cal: EcheanceFiscale[]) {
  return {
    enRetard: cal.filter(e => e.statut === 'en_retard').length,
    bientot: cal.filter(e => e.statut === 'bientot').length,
    prochaine: cal.find(e => e.statut !== 'fait' && e.statut !== 'en_cours' && e.jours >= 0) || null,
  };
}
