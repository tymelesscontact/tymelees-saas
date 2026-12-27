import { NextResponse } from 'next/server';
import { tout, duDossier, synchroniser, verrouillerPeriode, cloturesDuDossier, chargesDuDossier, achatsDuDossier, banqueDuDossier, ouvertureDuDossier, type Sb, type Dossier } from './comptaEnregistree';
import { comptesDuPlan, reglesPays } from './pays';
import { debutCompta } from './ouverture';
import { parametresFiscaux } from './tva';
import { identiteDossier, parametresDuDossier, documentsTva } from './tvaServeur';
import { suivreFacturesAttendues, type SuiviCharge } from './facturesAttendues';
import {
  TYPES_INVENTAIRE, NATURES_STOCK, MAX_LIGNES_INVENTAIRE, MAX_LIGNES_FISCALES, calculerImpot, acompteIsSuivant, repartitionResultat,
  suggestionsInventaire, lignesInventaire, estCompteResultat, comptesCloture, anneeTerminee,
  type ClotureCompta, type LigneInventaire, type ImpotCloture, type MontantsCloture,
} from './cloture';
import type { ControleCloture } from './revision';

// Cloture de l'exercice (etape 4b) cote serveur : lecture et actions communes a l'entreprise
// (app/api/cloture) et a son cabinet (app/api/cabinet). Table clotures_exercice (RLS sans politique).
// Le resultat et l'impot se calculent sur la compta enregistree (ecritures en base), la reference legale.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
const err = (message: string, statut = 400, extra: Ligne = {}) => NextResponse.json({ error: message, ...extra }, { status: statut });
const court = (v: unknown, max: number) => (v == null ? '' : String(v).replace(/[<>\u0000-\u001f]/g, ' ').trim().slice(0, max));
const r2 = (v: number) => Math.round(v * 100) / 100;
const n = (v: unknown) => { const x = Number(String(v ?? '').replace(',', '.').replace(/\s/g, '')); return isFinite(x) ? x : NaN; };
const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const tableAbsente = (e: unknown) => { const x = e as { code?: string; message?: string }; return x?.code === '42P01' || x?.code === 'PGRST205' || /clotures_exercice/.test(String(x?.message || '')); };
export const BASE_A_JOUR_CLOTURE = 'La base de données doit être mise à jour (script SQL « clôture de l’exercice ») avant d’enregistrer.';

type EcritureLegere = { id: string; periode: string; source_type: string; corrige_id: string | null; lignes_ecriture: { compte: string; debit: number; credit: number }[] };

async function ecrituresLegeres(sb: Sb, tenantId: string, companyId: string | null): Promise<EcritureLegere[]> {
  return tout(() => duDossier(sb.from('ecritures_comptables').select('id,periode,source_type,corrige_id,lignes_ecriture(compte,debit,credit)').eq('tenant_id', tenantId), companyId).order('id'), 500) as Promise<EcritureLegere[]>;
}

/**
 * Resultat avant impot, paiements d'IS de l'annee et solde du compte d'impot, sur la compta enregistree.
 * L'ecriture d'impot elle-meme (et sa contre-passation) est ecartee : elle est recalculee.
 */
export function montantsDepuisCompta(ecritures: EcritureLegere[], annee: number, dossier: Dossier, impot: ImpotCloture | null | undefined, x: { france: boolean; regime: 'is' | 'ir' }): MontantsCloture {
  const a = String(annee), du = comptesDuPlan(dossier.plan).impotBenefices[0];
  const idsImpot = new Set(ecritures.filter(e => e.source_type === 'impot').map(e => String(e.id)));
  const ecartee = (e: EcritureLegere) => e.source_type === 'impot' || (e.source_type === 'contrepassation' && idsImpot.has(String(e.corrige_id)));
  let resultat = 0, paiements = 0, solde = 0;
  for (const e of ecritures) {
    if (ecartee(e)) continue;
    const y = String(e.periode || '').slice(0, 4);
    if (y > a) continue;
    for (const l of e.lignes_ecriture || []) {
      const d = Number(l.debit || 0), c = Number(l.credit || 0);
      if (y === a && estCompteResultat(l.compte, dossier.plan)) resultat += c - d;
      if (String(l.compte) === du) { solde += c - d; if (y === a) paiements += d; }
    }
  }
  return calculerImpot({ resultatAvantImpot: r2(resultat), impot, france: x.france, regime: x.regime, paiementsIs: r2(paiements), soldeIsAvant: r2(solde) });
}

async function contexte(sb: Sb, tenantId: string, dossier: Dossier) {
  const [clotures, ecritures, verrous, p, identite, ouverture] = await Promise.all([
    cloturesDuDossier(sb, tenantId, dossier.companyId),
    ecrituresLegeres(sb, tenantId, dossier.companyId),
    duDossier(sb.from('periodes_comptables').select('periode').eq('tenant_id', tenantId).eq('statut', 'verrouillee'), dossier.companyId).then((r: Ligne) => new Set<string>((r.data || []).map((x: Ligne) => String(x.periode)))),
    parametresDuDossier(sb, tenantId, dossier.companyId),
    identiteDossier(sb, tenantId, dossier),
    ouvertureDuDossier(sb, tenantId, dossier.companyId),
  ]);
  const params = parametresFiscaux(p.row);
  const france = reglesPays(identite.pays).code === 'FR';
  return { clotures, ecritures, verrous, regime: params.impot, france, identite, debut: debutCompta(ouverture), jour: aujourdhui() };
}
type Ctx = Awaited<ReturnType<typeof contexte>>;

const cloture = (ctx: Ctx, annee: number) => ctx.clotures.find(c => Number(c.annee) === annee) || null;
const anneesAvecEcritures = (ctx: Ctx) => [...new Set(ctx.ecritures.filter(e => (e.lignes_ecriture || []).length).map(e => Number(String(e.periode).slice(0, 4))))].filter(a => a >= 2000).sort();

/** Mois de janvier a novembre avec des ecritures et pas verrouilles (a verrouiller avant la cloture). */
function moisOuverts(ctx: Ctx, annee: number) {
  return [...new Set(ctx.ecritures.map(e => String(e.periode)))].filter(p => p.startsWith(`${annee}-`) && p < `${annee}-12` && !ctx.verrous.has(p)).sort();
}

/** Recalcule le resultat et l'impot sur la compta ; les garde dans la cloture s'ils ont change (pas apres la cloture). */
async function rafraichir(sb: Sb, tenantId: string, dossier: Dossier, annee: number): Promise<{ montants: MontantsCloture; change: boolean }> {
  const ctx = await contexte(sb, tenantId, dossier);
  const c = cloture(ctx, annee);
  const montants = montantsDepuisCompta(ctx.ecritures, annee, dossier, c?.impot, { france: ctx.france, regime: ctx.regime });
  if (!c?.id || c.cloturee_le || !c.impot) return { montants, change: false };
  const avant = c.montants || {};
  const change = (['impot', 'resultatNet', 'resultatAvantImpot', 'soldeIs'] as const).some(k => Math.abs(Number(avant[k] ?? NaN) - montants[k]) >= 0.005 || avant[k] == null);
  if (change) {
    const { error } = await sb.from('clotures_exercice').update({ montants, updated_at: new Date().toISOString() }).eq('id', c.id).eq('tenant_id', tenantId);
    if (error) throw error;
  }
  return { montants, change };
}

/** Propositions du robot pour l'inventaire de l'annee. */
async function propositions(sb: Sb, tenantId: string, dossier: Dossier, ctx: Ctx, annee: number) {
  const c = cloture(ctx, annee);
  const [docs, charges, achats, banque] = await Promise.all([
    documentsTva(sb, tenantId, dossier),
    chargesDuDossier(sb, tenantId, dossier.companyId),
    achatsDuDossier(sb, tenantId, dossier.companyId),
    banqueDuDossier(sb, tenantId, dossier.companyId),
  ]);
  const attendues = suivreFacturesAttendues(charges, achats, banque.lignes || [], ctx.jour, ctx.debut);
  const stock = await duDossier(sb.from('stock').select('qte,quantite,prixu').eq('tenant_id', tenantId), dossier.companyId).then((r: Ligne) => (r.error ? [] : r.data || [])).catch(() => []);
  return suggestionsInventaire({ annee, attendues, factures: docs.factures, stock, france: ctx.france, ignorees: c?.ignorees, deja: c?.inventaire });
}

/**
 * Etat de cloture des deux derniers exercices, pour le robot. attendues / factures : deja charges
 * par l'analyse du dossier (app/lib/cabinet.ts) ; le stock n'y est pas compte.
 */
export async function etatsCloture(sb: Sb, tenantId: string, dossier: Dossier, x: { attendues: SuiviCharge[]; factures: Ligne[] }): Promise<ControleCloture[] | null> {
  const { error } = await sb.from('clotures_exercice').select('id').limit(1);
  if (error) return null;
  const ctx = await contexte(sb, tenantId, dossier);
  const an = Number(ctx.jour.slice(0, 4));
  const debutAn = ctx.debut ? Number(ctx.debut.slice(0, 4)) : 0;
  return anneesAvecEcritures(ctx).filter(a => a >= an - 2 && a < an && a >= debutAn).map(a => {
    const c = cloture(ctx, a);
    return {
      annee: a, termine: anneeTerminee(a, ctx.jour), cloturee: !!c?.cloturee_le,
      impotRequis: ctx.regime === 'is', impotSaisi: !!c?.impot,
      suggestions: c?.cloturee_le ? 0 : suggestionsInventaire({ annee: a, attendues: x.attendues, factures: x.factures, france: ctx.france, ignorees: c?.ignorees, deja: c?.inventaire }).length,
      resultatNet: c?.montants?.resultatNet ?? null, affectee: !!c?.affectation?.date,
    };
  });
}

async function baseAJour(sb: Sb) {
  const { error } = await sb.from('clotures_exercice').select('id').limit(1);
  return !(error && tableAbsente(error));
}

/** Lecture : exercices, inventaire, propositions du robot, calcul de l'impot, affectation. */
export async function lireCloture(sb: Sb, tenantId: string, dossier: Dossier, anneeDemandee: unknown) {
  try {
    const base = await baseAJour(sb);
    await synchroniser(sb, tenantId, dossier);
    let ctx = await contexte(sb, tenantId, dossier);
    const an = Number(ctx.jour.slice(0, 4));
    const debutAn = ctx.debut ? Number(ctx.debut.slice(0, 4)) : 0;
    const liste = [...new Set([...anneesAvecEcritures(ctx), an - 1, an])].filter(a => a <= an && a >= Math.max(2000, debutAn) && a >= an - 6).sort();
    const parDefaut = liste.find(a => anneeTerminee(a, ctx.jour) && !cloture(ctx, a)?.cloturee_le && anneesAvecEcritures(ctx).includes(a)) ?? (liste.includes(an - 1) && !cloture(ctx, an - 1)?.cloturee_le ? an - 1 : an);
    const demandee = Number(anneeDemandee);
    const annee = liste.includes(demandee) ? demandee : parDefaut;
    // Calcul a jour (et ecriture d'impot a jour) avant d'afficher
    if (base) {
      const r = await rafraichir(sb, tenantId, dossier, annee);
      if (r.change) { await synchroniser(sb, tenantId, dossier); ctx = await contexte(sb, tenantId, dossier); }
    }
    const c = cloture(ctx, annee);
    const calcul = c?.cloturee_le && c.montants?.impot != null ? { ...montantsDepuisCompta(ctx.ecritures, annee, dossier, c.impot, { france: ctx.france, regime: ctx.regime }), ...c.montants } as MontantsCloture
      : montantsDepuisCompta(ctx.ecritures, annee, dossier, c?.impot, { france: ctx.france, regime: ctx.regime });
    const suggestions = c?.cloturee_le ? [] : await propositions(sb, tenantId, dossier, ctx, annee).catch(e => { console.error('cloture propositions', e?.message); return []; });
    const K = comptesCloture(dossier.plan);
    const resultatNet = Number(c?.montants?.resultatNet ?? calcul.resultatNet);
    return NextResponse.json({
      base_a_jour: base, devise: dossier.devise, plan: dossier.plan, france: ctx.france, regime: ctx.regime, aujourdhui: ctx.jour,
      annee, annees: liste.map(a => ({ annee: a, termine: anneeTerminee(a, ctx.jour), cloturee: !!cloture(ctx, a)?.cloturee_le })),
      exercice: {
        annee, termine: anneeTerminee(annee, ctx.jour), cloturee_le: c?.cloturee_le || null, cloturee_par_email: c?.cloturee_par_email || null,
        decembreVerrouille: ctx.verrous.has(`${annee}-12`), moisOuverts: moisOuverts(ctx, annee),
      },
      inventaire: (c?.inventaire || []).map(l => ({ ...l, ecriture: lignesInventaire(l, dossier.plan) })),
      suggestions, types: TYPES_INVENTAIRE, natures: NATURES_STOCK,
      impot: c?.impot || null, calcul, acompteSuivant: acompteIsSuivant(calcul.impot),
      affectation: c?.affectation || null, repartition: repartitionResultat(resultatNet, c?.affectation), resultatNet,
      reserveLegaleProposee: resultatNet > 0 ? r2(resultatNet * 0.05) : 0,
      comptes: { impot: K.impot, impotDu: K.impotDu, benefice: K.benefice, perte: K.perte },
    });
  } catch (e) {
    console.error('cloture GET', e);
    return err('Lecture impossible pour le moment', 500);
  }
}

function lireLignesInventaire(brutes: unknown): { lignes: LigneInventaire[] } | { erreur: string } {
  if (!Array.isArray(brutes)) return { erreur: 'Lignes invalides' };
  if (brutes.length > MAX_LIGNES_INVENTAIRE) return { erreur: `${MAX_LIGNES_INVENTAIRE} lignes au plus` };
  const lignes: LigneInventaire[] = [];
  const ids = new Set<string>();
  for (const [i, b] of brutes.entries()) {
    const l = (b || {}) as Ligne;
    const type = TYPES_INVENTAIRE.find(t => t.id === l.type);
    if (!type) return { erreur: `Ligne ${i + 1} : type inconnu` };
    const montant = n(l.montant), tva = l.tva == null || String(l.tva).trim() === '' ? 0 : n(l.tva);
    if (!(montant > 0 && montant <= 1e10)) return { erreur: `Ligne ${i + 1} : montant invalide (positif, hors taxes)` };
    if (!(tva >= 0 && tva <= montant)) return { erreur: `Ligne ${i + 1} : TVA invalide` };
    const compte = court(l.compte, 8).replace(/\s/g, '');
    if (compte && type.compte === 'charge' && !/^6\d{2,7}$/.test(compte)) return { erreur: `Ligne ${i + 1} : le compte doit être un compte de charges (classe 6)` };
    if (compte && type.compte === 'produit' && !/^7\d{2,7}$/.test(compte)) return { erreur: `Ligne ${i + 1} : le compte doit être un compte de produits (classe 7)` };
    let id = court(l.id, 40).replace(/[^A-Za-z0-9_-]/g, '');
    if (!id || ids.has(id)) id = `l${Date.now().toString(36)}${i}`;
    ids.add(id);
    lignes.push({
      id, type: type.id, libelle: court(l.libelle, 120) || type.libelle, compte: type.compte && compte ? compte : null,
      nature: type.id === 'stock' && NATURES_STOCK.some(x => x.id === l.nature) ? l.nature : type.id === 'stock' ? 'marchandises' : null,
      montant: r2(montant), tva: type.tva ? r2(tva) : 0, tiers: court(l.tiers, 80) || null, source: court(l.source, 120) || null,
    });
  }
  return { lignes };
}

function lireImpot(b: Ligne): { impot: ImpotCloture } | { erreur: string } {
  const liste = (v: unknown, nom: string): { libelle: string; montant: number }[] | string => {
    if (v == null) return [];
    if (!Array.isArray(v)) return `${nom} invalides`;
    if (v.length > MAX_LIGNES_FISCALES) return `${MAX_LIGNES_FISCALES} ${nom} au plus`;
    const res: { libelle: string; montant: number }[] = [];
    for (const x of v) {
      const m = n((x as Ligne)?.montant), lib = court((x as Ligne)?.libelle, 80);
      if (!lib && (x as Ligne)?.montant == null) continue;
      if (!(m >= 0 && m <= 1e10)) return `${nom} : montant invalide`;
      if (!lib) return `${nom} : indiquez la raison de chaque ligne`;
      res.push({ libelle: lib, montant: r2(m) });
    }
    return res;
  };
  const reintegrations = liste(b.reintegrations, 'Réintégrations'), deductions = liste(b.deductions, 'Déductions');
  if (typeof reintegrations === 'string') return { erreur: reintegrations };
  if (typeof deductions === 'string') return { erreur: deductions };
  const champ = (v: unknown) => (v == null || String(v).trim() === '' ? 0 : n(v));
  const deficits = champ(b.deficits), credits = champ(b.credits);
  if (!(deficits >= 0 && deficits <= 1e10)) return { erreur: 'Déficits antérieurs : montant invalide' };
  if (!(credits >= 0 && credits <= 1e10)) return { erreur: 'Crédits d’impôt : montant invalide' };
  const taux = b.taux == null || String(b.taux).trim() === '' ? null : n(b.taux);
  if (taux !== null && !(taux > 0 && taux <= 60)) return { erreur: 'Taux d’impôt invalide (entre 0 et 60 %)' };
  return { impot: { reintegrations, deductions, deficits: r2(deficits), credits: r2(credits), pme: b.pme === true, taux: taux === null ? null : r2(taux) } };
}

async function enregistrer(sb: Sb, tenantId: string, dossier: Dossier, c: ClotureCompta | null, annee: number, maj: Ligne) {
  const valeur = { ...maj, updated_at: new Date().toISOString() };
  if (c?.id) {
    const { error } = await sb.from('clotures_exercice').update(valeur).eq('id', c.id).eq('tenant_id', tenantId);
    if (error) throw error;
    return;
  }
  const { error } = await sb.from('clotures_exercice').insert({ ...valeur, tenant_id: tenantId, company_id: dossier.companyId, annee });
  if (error) { if (error.code === '23505') throw Object.assign(new Error('concurrent'), { concurrent: true }); throw error; }
}

/**
 * Actions : inventaire (toutes les lignes), ignorer (une proposition du robot), impot (elements du calcul),
 * cloturer (verrouille decembre et fige les montants), affectation (decision de l'assemblee).
 */
export async function actionCloture(sb: Sb, tenantId: string, dossier: Dossier, body: Ligne, opts: { cabinet?: { email: string } | null; email?: string | null } = {}) {
  try {
    if (!(await baseAJour(sb))) return err(BASE_A_JOUR_CLOTURE, 503);
    const action = String(body.action || '');
    const jour = aujourdhui();
    const annee = Number(body.annee);
    if (!Number.isInteger(annee) || annee < 2000 || annee > Number(jour.slice(0, 4))) return err('Exercice invalide');
    let ctx = await contexte(sb, tenantId, dossier);
    const c = cloture(ctx, annee);
    if (ctx.debut && annee < Number(ctx.debut.slice(0, 4))) return err('Exercice d’avant le début de la compta dans Xyra : il a été clôturé par l’ancien comptable', 409);
    const cloturee = !!c?.cloturee_le;
    const decembreVerrouille = ctx.verrous.has(`${annee}-12`);
    const refusFige = () => cloturee ? err(`L’exercice ${annee} est clôturé : il ne peut plus changer.`, 409)
      : decembreVerrouille ? err(`Décembre ${annee} est déjà verrouillé : les écritures du 31/12 ne peuvent plus y entrer. Voyez avec votre cabinet (correction sur l’exercice suivant).`, 409) : null;

    if (action === 'inventaire') {
      const refus = refusFige(); if (refus) return refus;
      if (jour < `${annee}-12-01`) return err(`L’inventaire de ${annee} se prépare à partir de décembre`, 409);
      const ls = lireLignesInventaire(body.lignes);
      if ('erreur' in ls) return err(ls.erreur);
      await enregistrer(sb, tenantId, dossier, c, annee, { inventaire: ls.lignes });
      await synchroniser(sb, tenantId, dossier);
      if ((await rafraichir(sb, tenantId, dossier, annee)).change) await synchroniser(sb, tenantId, dossier);
      return NextResponse.json({ success: true });
    }

    if (action === 'ignorer' || action === 'retablir') {
      if (cloturee) return err(`L’exercice ${annee} est clôturé.`, 409);
      const cle = court(body.cle, 120);
      if (!/^(fnp|cca|provision|stock):[A-Za-z0-9:_-]{1,110}$/.test(cle)) return err('Proposition inconnue');
      const ignorees = new Set((c?.ignorees || []).map(String));
      if (action === 'ignorer') ignorees.add(cle); else ignorees.delete(cle);
      await enregistrer(sb, tenantId, dossier, c, annee, { ignorees: [...ignorees].slice(-300) });
      return NextResponse.json({ success: true });
    }

    if (action === 'impot') {
      const refus = refusFige(); if (refus) return refus;
      if (ctx.regime !== 'is') return err('La société est à l’impôt sur le revenu : pas d’impôt sur les sociétés à calculer (réglages fiscaux, onglet TVA).', 409);
      const li = lireImpot(body.impot || {});
      if ('erreur' in li) return err(li.erreur);
      if (!ctx.france && li.impot.taux == null && Number(body.impot?.taux) !== 0) return err('Indiquez le taux de l’impôt sur les sociétés de votre pays');
      await enregistrer(sb, tenantId, dossier, c, annee, { impot: li.impot });
      await synchroniser(sb, tenantId, dossier);
      const r = await rafraichir(sb, tenantId, dossier, annee);
      if (r.change) await synchroniser(sb, tenantId, dossier);
      return NextResponse.json({ success: true, impot: r.montants.impot, solde: r.montants.soldeIs });
    }

    if (action === 'cloturer') {
      if (cloturee) return err(`L’exercice ${annee} est déjà clôturé.`, 409);
      if (!anneeTerminee(annee, jour)) return err(`L’exercice ${annee} n’est pas terminé (fin le 31/12/${annee}).`, 409);
      if (ctx.regime === 'is' && !c?.impot) return err('Calculez et enregistrez d’abord l’impôt sur les sociétés (étape 3).', 409);
      const ouverts = moisOuverts(ctx, annee);
      if (ouverts.length) return err(`Verrouillez d’abord ${ouverts.join(', ')} (Comptabilité › Journal).`, 409, { moisAVerrouiller: ouverts });
      await synchroniser(sb, tenantId, dossier);
      await rafraichir(sb, tenantId, dossier, annee);
      // Decembre verrouille : numerotation definitive, plus rien ne change sur l'exercice
      const v = await verrouillerPeriode(sb, tenantId, dossier, `${annee}-12`, null);
      if ('erreur' in v) return err(v.erreur, v.statut, v.moisAVerrouiller ? { moisAVerrouiller: v.moisAVerrouiller } : {});
      ctx = await contexte(sb, tenantId, dossier);
      const actuelle = cloture(ctx, annee);
      const montants = montantsDepuisCompta(ctx.ecritures, annee, dossier, actuelle?.impot, { france: ctx.france, regime: ctx.regime });
      // Montants figes : ceux de l'ecriture d'impot passee (si decembre etait deja verrouille, le calcul du jour)
      const figes = actuelle?.montants?.impot != null && actuelle.impot ? { ...montants, impot: Number(actuelle.montants.impot), resultatNet: r2(montants.resultatAvantImpot - Number(actuelle.montants.impot)) } : montants;
      await enregistrer(sb, tenantId, dossier, actuelle, annee, { montants: figes, cloturee_le: new Date().toISOString(), cloturee_par_email: opts.cabinet?.email || opts.email || null });
      return NextResponse.json({ success: true, resultat: figes.resultatNet, impot: figes.impot });
    }

    if (action === 'affectation') {
      if (!cloturee || !c) return err(`Clôturez d’abord l’exercice ${annee}.`, 409);
      if (body.supprimer === true) {
        await enregistrer(sb, tenantId, dossier, c, annee, { affectation: null });
        await synchroniser(sb, tenantId, dossier);
        return NextResponse.json({ success: true });
      }
      const date = String(body.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(`${date}T12:00:00`).getTime())) return err('Date de l’assemblée invalide');
      if (date <= `${annee}-12-31`) return err(`L’assemblée a lieu après la clôture (après le 31/12/${annee})`);
      if (date > jour) return err('La date de l’assemblée ne peut pas être dans le futur');
      const champs: Ligne = { date };
      for (const k of ['reserve_legale', 'autres_reserves', 'dividendes']) {
        const v = body[k] == null || String(body[k]).trim() === '' ? 0 : n(body[k]);
        if (!(v >= 0 && v <= 1e10)) return err('Montant invalide');
        champs[k] = r2(v);
      }
      const net = Number(c.montants?.resultatNet ?? 0);
      if (net > 0 && !repartitionResultat(net, champs).valide) return err('Réserves et dividendes dépassent le bénéfice');
      if (net <= 0) { champs.reserve_legale = 0; champs.autres_reserves = 0; champs.dividendes = 0; }
      await enregistrer(sb, tenantId, dossier, c, annee, { affectation: champs });
      await synchroniser(sb, tenantId, dossier);
      // L'assemblee du calendrier fiscal est faite
      const cle = `AG:${annee}`;
      const { data: ex } = await duDossier(sb.from('echeances_fiscales').select('id,fait_le').eq('tenant_id', tenantId).eq('cle', cle), dossier.companyId).maybeSingle().then((r: Ligne) => r, () => ({ data: null }));
      if (ex?.id) { if (!ex.fait_le) await sb.from('echeances_fiscales').update({ fait_le: date }).eq('id', ex.id).eq('tenant_id', tenantId); }
      else await sb.from('echeances_fiscales').insert({ tenant_id: tenantId, company_id: dossier.companyId, cle, fait_le: date }).then(() => null, () => null);
      return NextResponse.json({ success: true });
    }
    return err('Action inconnue');
  } catch (e) {
    if ((e as { concurrent?: boolean })?.concurrent) return err('Clôture modifiée en même temps : rechargez la page', 409);
    if (tableAbsente(e)) return err(BASE_A_JOUR_CLOTURE, 503);
    console.error('cloture POST', e);
    return err('Enregistrement impossible pour le moment', 500);
  }
}
