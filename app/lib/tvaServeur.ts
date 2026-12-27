import { NextResponse } from 'next/server';
import { tout, duDossier, achatsDuDossier, banqueDuDossier, immosDuDossier, ouvertureDuDossier, declarationsDuDossier, cloturesDuDossier, synchroniser, lireDossier, type Sb, type Dossier } from './comptaEnregistree';
import { donneesEnDevise, achatsEnDevise, banqueEnDevise } from './comptabilite';
import { tauxDuJour, convertir } from './tauxChange';
import { debutCompta } from './ouverture';
import { echeancesSociete } from './echeancesJuridiques';
import { reglesPays } from './pays';
import { impotsParAnnee } from './cloture';
import { echapHtml } from './walletValidation';
import {
  parametresFiscaux, situationTva, calculerTva, calendrierFiscal, echeancesARappeler, resumeCalendrier, REGIMES_TVA,
  type DocsTva, type PeriodeEtat, type ParametresFiscaux, type Ajustements,
} from './tva';

// Declarations de TVA et calendrier fiscal (etape 4a) cote serveur : lecture et actions communes
// a l'entreprise (app/api/tva) et a son cabinet (app/api/cabinet), rappels du matin (cron).
// Tables parametres_fiscaux, declarations_tva, echeances_fiscales (RLS sans politique : serveur seul).

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
const err = (message: string, statut = 400) => NextResponse.json({ error: message }, { status: statut });
const court = (v: unknown, max: number) => (v == null ? '' : String(v).replace(/[<>\u0000-\u001f]/g, ' ').trim().slice(0, max));
const r2 = (v: number) => Math.round(v * 100) / 100;
const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const tableAbsente = (e: unknown) => { const x = e as { code?: string; message?: string }; return x?.code === '42P01' || x?.code === 'PGRST205' || /parametres_fiscaux|declarations_tva|echeances_fiscales/.test(String(x?.message || '')); };
export const BASE_A_JOUR_TVA = 'La base de données doit être mise à jour (script SQL « TVA et calendrier fiscal ») avant d’enregistrer.';
const moisEntre = (debut: string, fin: string) => { const res: string[] = []; let [a, m] = debut.split('-').map(Number); const f = fin.slice(0, 7); for (;;) { const p = `${a}-${String(m).padStart(2, '0')}`; if (p > f) return res; res.push(p); m++; if (m > 12) { m = 1; a++; } } };

/** Pays et date de cloture du dossier (la societe, sinon le compte). */
export async function identiteDossier(sb: Sb, tenantId: string, dossier: Dossier) {
  if (dossier.companyId) {
    const { data } = await sb.from('companies').select('pays,date_cloture,nom').eq('id', dossier.companyId).eq('tenant_id', tenantId).maybeSingle();
    return { pays: data?.pays || 'FR', dateCloture: String(data?.date_cloture || '12-31'), nom: data?.nom || null };
  }
  const { data } = await sb.from('tenants').select('pays,societe').eq('id', tenantId).maybeSingle();
  return { pays: data?.pays || 'FR', dateCloture: '12-31', nom: data?.societe || null };
}

/** Documents du dossier dans sa devise, comme la compta enregistree. */
export async function documentsTva(sb: Sb, tenantId: string, dossier: Dossier): Promise<DocsTva> {
  const { companyId, devise } = dossier;
  const [wallet, factures, notes, achats, banque, immos] = await Promise.all([
    tout(() => duDossier(sb.from('wallet_transactions').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    tout(() => duDossier(sb.from('factures').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    tout(() => duDossier(sb.from('notes_frais').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    achatsDuDossier(sb, tenantId, companyId),
    banqueDuDossier(sb, tenantId, companyId),
    immosDuDossier(sb, tenantId, companyId),
  ]);
  const { taux } = await tauxDuJour();
  const cible = { vers: devise, conv: (m: number, de: string, vers: string) => convertir(m, de, vers, taux) };
  const cd = donneesEnDevise(wallet, factures, notes, cible);
  return { wallet: cd.wallet, factures: cd.factures, notes: cd.notes, achats: achatsEnDevise(achats, cible), banque: banqueEnDevise(banque, cible), immos };
}

export async function parametresDuDossier(sb: Sb, tenantId: string, companyId: string | null) {
  const { data, error } = await duDossier(sb.from('parametres_fiscaux').select('*').eq('tenant_id', tenantId), companyId).maybeSingle();
  if (error) { if (tableAbsente(error)) return { row: null, baseAJour: false }; throw error; }
  return { row: data || null, baseAJour: true };
}

async function faitsDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<Ligne[]> {
  const { data, error } = await duDossier(sb.from('echeances_fiscales').select('*').eq('tenant_id', tenantId), companyId);
  if (error) { if (tableAbsente(error)) return []; throw error; }
  return data || [];
}

async function obligationsJuridiques(sb: Sb, tenantId: string, companyId: string | null): Promise<Ligne[]> {
  if (!companyId) return [];
  const { data } = await sb.from('company_obligations').select('type,exercice,fait_le').eq('tenant_id', tenantId).eq('company_id', companyId);
  return data || [];
}

/** Tout ce qu'il faut pour la TVA et le calendrier d'un dossier (docs deja charges : passes en option). */
export async function contexteTva(sb: Sb, tenantId: string, dossier: Dossier, docs?: DocsTva) {
  const [p, declarations, faits, ouverture, identite, oblig, periodes, documents, clotures] = await Promise.all([
    parametresDuDossier(sb, tenantId, dossier.companyId),
    declarationsDuDossier(sb, tenantId, dossier.companyId),
    faitsDuDossier(sb, tenantId, dossier.companyId),
    ouvertureDuDossier(sb, tenantId, dossier.companyId),
    identiteDossier(sb, tenantId, dossier),
    obligationsJuridiques(sb, tenantId, dossier.companyId),
    duDossier(sb.from('periodes_comptables').select('periode').eq('tenant_id', tenantId).eq('statut', 'verrouillee'), dossier.companyId).then((r: Ligne) => (r.data || []).map((x: Ligne) => String(x.periode))),
    docs ? Promise.resolve(docs) : documentsTva(sb, tenantId, dossier),
    cloturesDuDossier(sb, tenantId, dossier.companyId),
  ]);
  const params = parametresFiscaux(p.row);
  const jour = aujourdhui();
  const debut = debutCompta(ouverture);
  const situation = situationTva({ docs: documents, params, declarations, aujourdhui: jour, debut, dateCloture: identite.dateCloture, pays: identite.pays });
  const juridiques = echeancesSociete({ pays: identite.pays, date_cloture: identite.dateCloture }, oblig.map(o => ({ type: String(o.type), exercice: Number(o.exercice), fait_le: o.fait_le || null })));
  const faitsParCle = Object.fromEntries(faits.filter(f => f.fait_le).map(f => [String(f.cle), String(f.fait_le)]));
  const calendrier = calendrierFiscal({ params, periodes: situation, aujourdhui: jour, pays: identite.pays, dateCloture: identite.dateCloture, faits: faitsParCle, debut, juridiques, impots: impotsParAnnee(clotures) });
  return { params, baseAJour: p.baseAJour, declarations, situation, calendrier, faits, docs: documents, debut, identite, verrous: new Set(periodes as string[]), jour };
}

/** Controles du robot sur la TVA (pour app/lib/revision.ts) : periodes et mois verrouilles. */
export type ControleTva = { confirme: boolean; regime: string; periodes: PeriodeEtat[]; verrous: Set<string> };
export function controleTva(ctx: Awaited<ReturnType<typeof contexteTva>>): ControleTva {
  return { confirme: ctx.params.confirme, regime: ctx.params.regime_tva, periodes: ctx.situation, verrous: ctx.verrous };
}

const vuePeriode = (p: PeriodeEtat, verrous: Set<string>) => ({
  cle: p.cle, type: p.type, debut: p.debut, fin: p.fin, limite: p.limite, libelle: p.libelle, aConfirmer: p.aConfirmer,
  statut: p.statut, jours: p.jours, calcul: p.calcul, ecart: p.ecart,
  // Ce qui changerait si on redeposait maintenant (documents ajoutes ou modifies depuis le depot)
  recalcul: p.ecart ? { collectee: p.recalcul.collectee, totalDeductible: p.recalcul.totalDeductible, aPayer: p.recalcul.aPayer, credit: p.recalcul.credit } : null,
  moisOuverts: p.type === 'acompte' ? [] : moisEntre(p.debut, p.fin).filter(m => !verrous.has(m) && m < aujourdhui().slice(0, 7)),
  ajustements: p.declaration?.ajustements || {},
  deposee_le: p.declaration?.deposee_le || null, deposee_par_email: p.declaration?.deposee_par_email || null,
  valide_le: p.declaration?.valide_le || null, valide_par_email: p.declaration?.valide_par_email || null,
});

/** Lecture : reglages, periodes avec leur declaration, calendrier. */
export async function lireTva(sb: Sb, tenantId: string, dossier: Dossier) {
  try {
    const ctx = await contexteTva(sb, tenantId, dossier);
    const fr = reglesPays(ctx.identite.pays).code === 'FR';
    return NextResponse.json({
      base_a_jour: ctx.baseAJour, devise: dossier.devise, plan: dossier.plan, pays: ctx.identite.pays, france: fr,
      date_cloture: ctx.identite.dateCloture, debut_compta: ctx.debut, aujourdhui: ctx.jour,
      parametres: ctx.params, regimes: REGIMES_TVA,
      periodes: ctx.situation.map(p => vuePeriode(p, ctx.verrous)).reverse(),
      calendrier: ctx.calendrier, resume: resumeCalendrier(ctx.calendrier),
    });
  } catch (e) {
    console.error('tva GET', e);
    return err('Lecture impossible pour le moment', 500);
  }
}

function lireMontant(v: unknown, { min = -1e9, max = 1e9 } = {}): number | null | 'invalide' {
  if (v == null || String(v).trim() === '') return null;
  const x = Number(String(v).replace(',', '.').replace(/\s/g, ''));
  if (!isFinite(x) || x < min || x > max) return 'invalide';
  return r2(x);
}

async function declarationExistante(sb: Sb, tenantId: string, companyId: string | null, type: string, debut: string) {
  const { data, error } = await duDossier(sb.from('declarations_tva').select('*').eq('tenant_id', tenantId).eq('type', type).eq('periode_debut', debut), companyId).maybeSingle();
  if (error) throw error;
  return data as Ligne | null;
}

/**
 * Actions :
 * - parametres : regime de TVA, exigibilite, impot, jour limite ;
 * - ajustements : lignes saisies a la main (autre TVA due ou deductible, credit anterieur, montant d'acompte) ;
 * - deposer : la declaration est figee telle que calculee et son ecriture passee (journal OD) ;
 * - annuler_depot : tant que le cabinet ne l'a pas validee ;
 * - valider / annuler_validation : cabinet seulement ;
 * - echeance : marquer une echeance du calendrier faite (ou pas concernee), ou la rouvrir.
 */
export async function actionTva(sb: Sb, tenantId: string, dossier: Dossier, body: Ligne, opts: { cabinet?: { email: string } | null; email?: string | null } = {}) {
  try {
    const action = String(body.action || '');
    const { companyId } = dossier;
    const maintenant = new Date().toISOString();

    if (action === 'parametres') {
      const regime = String(body.regime_tva || '');
      if (!REGIMES_TVA.some(r => r.id === regime)) return err('Régime de TVA inconnu');
      const exig = body.exigibilite === 'debits' ? 'debits' : body.exigibilite === 'encaissements' ? 'encaissements' : null;
      if (!exig) return err('Choisissez quand la TVA des ventes est due : à l’encaissement ou à la facture');
      const impot = body.impot === 'ir' ? 'ir' : body.impot === 'is' ? 'is' : null;
      if (!impot) return err('Choisissez l’impôt : sur les sociétés ou sur le revenu');
      const jour = Math.round(Number(body.jour_limite));
      if (!(jour >= 1 && jour <= 31)) return err('Jour limite invalide (1 à 31)');
      const maj = { regime_tva: regime, exigibilite: exig, impot, jour_limite: jour, updated_at: maintenant };
      const { row, baseAJour } = await parametresDuDossier(sb, tenantId, companyId);
      if (!baseAJour) return err(BASE_A_JOUR_TVA, 503);
      if (row?.id) {
        const { error } = await sb.from('parametres_fiscaux').update(maj).eq('id', row.id).eq('tenant_id', tenantId);
        if (error) throw error;
      } else {
        const { error } = await sb.from('parametres_fiscaux').insert({ ...maj, tenant_id: tenantId, company_id: companyId });
        if (error) { if (error.code === '23505') return err('Réglages déjà enregistrés : rechargez la page', 409); throw error; }
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'echeance') {
      const cle = court(body.cle, 60);
      if (!/^(IS-ACOMPTE|IS-SOLDE|LIASSE|CFE|AG|DEPOT):[0-9-]{4,10}$/.test(cle)) return err('Échéance inconnue');
      const fait = body.fait !== false;
      const { data: ex, error: e1 } = await duDossier(sb.from('echeances_fiscales').select('id').eq('tenant_id', tenantId).eq('cle', cle), companyId).maybeSingle();
      if (e1) { if (tableAbsente(e1)) return err(BASE_A_JOUR_TVA, 503); throw e1; }
      const valeur = { fait_le: fait ? aujourdhui() : null };
      if (ex?.id) {
        const { error } = await sb.from('echeances_fiscales').update(valeur).eq('id', ex.id).eq('tenant_id', tenantId);
        if (error) throw error;
      } else if (fait) {
        const { error } = await sb.from('echeances_fiscales').insert({ ...valeur, tenant_id: tenantId, company_id: companyId, cle });
        if (error && error.code !== '23505') throw error;
      }
      return NextResponse.json({ success: true });
    }

    // Actions sur une declaration : la periode doit etre une des periodes a declarer du dossier
    const ctx = await contexteTva(sb, tenantId, dossier);
    if (!ctx.baseAJour) return err(BASE_A_JOUR_TVA, 503);
    const per = ctx.situation.find(p => p.cle === String(body.periode || ''));
    if (!per) return err('Période de déclaration inconnue', 404);
    const ex = await declarationExistante(sb, tenantId, companyId, per.type, per.debut);
    const deposee = ex?.statut === 'deposee';

    if (action === 'ajustements') {
      if (deposee) return err('Déclaration déjà déposée : annulez le dépôt pour la modifier', 409);
      const champs: Ajustements = {};
      for (const k of ['tva_due', 'tva_deductible'] as const) {
        const v = lireMontant(body[k]);
        if (v === 'invalide') return err('Montant invalide');
        if (v) champs[k] = v;
      }
      for (const k of ['credit_anterieur', 'montant'] as const) {
        const v = lireMontant(body[k], { min: 0 });
        if (v === 'invalide') return err('Montant invalide (positif)');
        if (v !== null) champs[k] = v;
      }
      const motif = court(body.motif, 200);
      if ((champs.tva_due || champs.tva_deductible) && !motif) return err('Indiquez la raison de la ligne saisie à la main (ex. : achat intracommunautaire, régularisation)');
      if (motif) champs.motif = motif;
      if (ex?.id) {
        const { error } = await sb.from('declarations_tva').update({ ajustements: champs, updated_at: maintenant }).eq('id', ex.id).eq('tenant_id', tenantId);
        if (error) throw error;
      } else {
        const { error } = await sb.from('declarations_tva').insert({ tenant_id: tenantId, company_id: companyId, type: per.type, periode_debut: per.debut, periode_fin: per.fin, statut: 'brouillon', ajustements: champs });
        if (error) { if (error.code === '23505') return err('Déclaration modifiée en même temps : rechargez la page', 409); throw error; }
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'deposer') {
      if (deposee) return err('Déclaration déjà déposée', 409);
      const jour = aujourdhui();
      if (per.type === 'acompte' ? per.debut > jour : per.fin >= jour) return err(`La période n’est pas terminée : déclaration possible à partir du ${per.type === 'acompte' ? per.debut : per.fin}`, 409);
      // Montants figes tels que calcules maintenant (avec les lignes saisies a la main)
      const montants = per.recalcul;
      const valeur = { statut: 'deposee', montants, deposee_le: maintenant, deposee_par_email: (opts.cabinet?.email || opts.email || null), valide_le: null, valide_par_email: null, updated_at: maintenant };
      if (ex?.id) {
        const { error } = await sb.from('declarations_tva').update(valeur).eq('id', ex.id).eq('tenant_id', tenantId).eq('statut', 'brouillon');
        if (error) throw error;
      } else {
        const { error } = await sb.from('declarations_tva').insert({ ...valeur, tenant_id: tenantId, company_id: companyId, type: per.type, periode_debut: per.debut, periode_fin: per.fin, ajustements: {} });
        if (error) { if (error.code === '23505') return err('Déclaration déposée en même temps : rechargez la page', 409); throw error; }
      }
      await synchroniser(sb, tenantId, dossier);
      const ouverts = per.type === 'acompte' ? [] : moisEntre(per.debut, per.fin).filter(m => !ctx.verrous.has(m));
      return NextResponse.json({ success: true, a_payer: montants.aPayer, credit: montants.credit, mois_ouverts: ouverts });
    }

    if (action === 'annuler_depot') {
      if (!deposee || !ex?.id) return err('Déclaration pas encore déposée', 409);
      if (ex.valide_le) return err('Déclaration validée par le cabinet : il doit d’abord annuler sa validation', 409);
      const { error } = await sb.from('declarations_tva').update({ statut: 'brouillon', montants: null, deposee_le: null, deposee_par_email: null, updated_at: maintenant }).eq('id', ex.id).eq('tenant_id', tenantId);
      if (error) throw error;
      await synchroniser(sb, tenantId, dossier);
      return NextResponse.json({ success: true });
    }

    if (action === 'valider' || action === 'annuler_validation') {
      if (!opts.cabinet) return err('Seul votre cabinet valide les déclarations', 403);
      if (!deposee || !ex?.id) return err('Déclaration pas encore déposée', 409);
      if (action === 'valider' && per.ecart) return err('Les documents ont changé depuis le dépôt : faites corriger la déclaration avant de la valider', 409);
      const { error } = await sb.from('declarations_tva').update(action === 'valider'
        ? { valide_le: maintenant, valide_par_email: opts.cabinet.email }
        : { valide_le: null, valide_par_email: null }).eq('id', ex.id).eq('tenant_id', tenantId);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }
    return err('Action inconnue');
  } catch (e) {
    if (tableAbsente(e)) return err(BASE_A_JOUR_TVA, 503);
    console.error('tva POST', e);
    return err('Enregistrement impossible pour le moment', 500);
  }
}

/**
 * Rappels du matin (cron quotidien) : pour chaque dossier dont les reglages fiscaux sont confirmes,
 * echeances a 7 jours ou moins, pas faites : notification dans la cloche et un email recapitulatif,
 * une seule fois par echeance (echeances_fiscales.rappel_le).
 */
export async function rappelsFiscaux(sb: Sb, max = 200) {
  const bilan = { dossiers: 0, rappels: 0, emails: 0, erreurs: 0 };
  const { data: lignes, error } = await sb.from('parametres_fiscaux').select('tenant_id,company_id').limit(max);
  if (error) { if (tableAbsente(error)) return bilan; throw error; }
  for (const l of lignes || []) {
    try {
      const tenantId = String(l.tenant_id);
      const dossier = await lireDossier(sb, tenantId, l.company_id);
      if (!dossier) continue;
      bilan.dossiers++;
      const ctx = await contexteTva(sb, tenantId, dossier);
      const deja = new Set(ctx.faits.filter(f => f.rappel_le).map(f => String(f.cle)));
      const aRappeler = echeancesARappeler(ctx.calendrier).filter(e => !deja.has(e.cle));
      if (!aRappeler.length) continue;
      const lignesTxt = aRappeler.map(e => `• ${e.libelle} : ${e.jours < 0 ? `en retard depuis ${-e.jours} jour(s)` : e.jours === 0 ? 'aujourd’hui' : `dans ${e.jours} jour(s)`} (le ${e.limite.split('-').reverse().join('/')})${e.montant ? ` — ${e.montant.toFixed(2).replace('.', ',')} ${dossier.devise}` : ''}`);
      const societe = ctx.identite.nom || 'votre société';
      const titre = aRappeler.length === 1 ? `Échéance fiscale : ${aRappeler[0].libelle}` : `${aRappeler.length} échéances fiscales à venir`;
      await sb.from('notifications').insert({ type: 'info', icon: '📅', urgence: aRappeler.some(e => e.jours <= 2) ? 'haute' : 'normale', titre, message: lignesTxt.join('\n'), lu: false, tenant_id: tenantId });
      const { data: t } = await sb.from('tenants').select('email').eq('id', tenantId).maybeSingle();
      if (t?.email) {
        try {
          const { Resend } = await import('resend');
          const resend = new Resend(process.env.RESEND_API_KEY);
          const { error: e2 } = await resend.emails.send({
            from: 'Xyra <notifications@xyraio.fr>', to: t.email, subject: `${titre} — ${String(societe).replace(/[\r\n]+/g, ' ')}`,
            html: `<div style="font-family:sans-serif;padding:24px;line-height:1.6"><p>Bonjour,</p><p>Prochaines échéances fiscales de <strong>${echapHtml(societe)}</strong> :</p><p style="white-space:pre-line">${echapHtml(lignesTxt.join('\n'))}</p><p>Xyra a préparé les montants : ouvrez <strong>Comptabilité › TVA</strong> ou <strong>Calendrier fiscal</strong> pour les vérifier, puis déclarez sur impots.gouv et marquez l’échéance faite.</p></div>`,
          });
          if (!e2) bilan.emails++;
        } catch { /* la notification est deja dans la cloche */ }
      }
      for (const e of aRappeler) {
        const { data: ex } = await duDossier(sb.from('echeances_fiscales').select('id').eq('tenant_id', tenantId).eq('cle', e.cle), dossier.companyId).maybeSingle();
        if (ex?.id) await sb.from('echeances_fiscales').update({ rappel_le: new Date().toISOString() }).eq('id', ex.id);
        else await sb.from('echeances_fiscales').insert({ tenant_id: tenantId, company_id: dossier.companyId, cle: e.cle, rappel_le: new Date().toISOString() });
        bilan.rappels++;
      }
    } catch (e) {
      bilan.erreurs++;
      console.error('rappels fiscaux', (e as Error)?.message);
    }
  }
  return bilan;
}

export type { ParametresFiscaux };
export { calculerTva };
