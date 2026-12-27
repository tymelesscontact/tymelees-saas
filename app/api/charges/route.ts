import { NextRequest, NextResponse } from 'next/server';
import { getTenantIdFromRequest, verifierAccesModule } from '../../lib/supabaseServer';
import { createClient } from '@supabase/supabase-js';
import { lireDossier, achatsDuDossier, banqueDuDossier, ouvertureDuDossier, chargesDuDossier } from '../../lib/comptaEnregistree';
import { debutCompta, avantDebut } from '../../lib/ouverture';
import { suivreFacturesAttendues, resumeAttendues, chargesSuggerees, cleFournisseurCharge, FREQUENCES } from '../../lib/facturesAttendues';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// Charges fixes (loyer, assurance, abonnements...). Etape 3e : avec leur fournisseur et leur jour
// d'echeance, chacune devient une facture attendue que le robot coche a son arrivee
// (app/lib/facturesAttendues.ts). GET ?suivi=1 : suivi des factures attendues et charges reperees.

const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const texte = (v: unknown, max: number) => (v == null ? null : String(v).replace(/[<>\u0000-\u001f]/g, ' ').trim().slice(0, max) || null);
const colonneAbsente = (e: { code?: string; message?: string } | null) => !!e && (e.code === 'PGRST204' || e.code === '42703' || /fournisseur|jour_echeance|premiere_echeance|charges_suggestions_ecartees/.test(String(e.message || '')));
const BASE_A_JOUR = "La base de données doit être mise à jour (script SQL « factures attendues ») pour suivre le fournisseur et l'échéance des charges.";

const CHAMPS_SUIVI = ['fournisseur', 'jour_echeance', 'premiere_echeance'];
const sansSuivi = (maj: Record<string, unknown>) => CHAMPS_SUIVI.every(k => maj[k] == null);
const sansChampsSuivi = (maj: Record<string, unknown>) => Object.fromEntries(Object.entries(maj).filter(([k]) => !CHAMPS_SUIVI.includes(k)));

/** Champs de suivi (etape 3e), controles ; seulement ceux envoyes. */
function champsSuivi(body: Record<string, unknown>): { maj: Record<string, unknown> } | { erreur: string } {
  const maj: Record<string, unknown> = {};
  if ('fournisseur' in body) maj.fournisseur = texte(body.fournisseur, 120);
  if ('jour_echeance' in body) {
    const brut = String(body.jour_echeance ?? '').trim();
    if (!brut) maj.jour_echeance = null;
    else { const j = Number(brut); if (!Number.isInteger(j) || j < 1 || j > 31) return { erreur: "Jour d'échéance invalide (1 à 31)" }; maj.jour_echeance = j; }
  }
  if ('premiere_echeance' in body) {
    const d = String(body.premiere_echeance ?? '').trim();
    if (!d) maj.premiere_echeance = null;
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(new Date(`${d}T12:00:00`).getTime())) return { erreur: 'Date de première échéance invalide' };
    else maj.premiere_echeance = d;
  }
  return { maj };
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const companyId = searchParams.get('company_id');
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ charges: [] });

  if (searchParams.get('suivi') === '1') {
    // Suivi des factures attendues : lit les factures d'achat et la banque, donc reserve au module Comptabilite
    const acces = await verifierAccesModule(req, 'compta');
    if (!acces.ok) return acces.reponse;
    const dossier = await lireDossier(sb, acces.tenantId, companyId);
    if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    try {
      const [charges, achats, banque, ouverture] = await Promise.all([
        chargesDuDossier(sb, acces.tenantId, dossier.companyId), achatsDuDossier(sb, acces.tenantId, dossier.companyId),
        banqueDuDossier(sb, acces.tenantId, dossier.companyId), ouvertureDuDossier(sb, acces.tenantId, dossier.companyId),
      ]);
      const jour = aujourdhui();
      const debut = debutCompta(ouverture);
      let q = sb.from('charges_suggestions_ecartees').select('cle').eq('tenant_id', acces.tenantId);
      q = dossier.companyId ? q.eq('company_id', dossier.companyId) : q.is('company_id', null);
      const { data: ec, error: errEc } = await q;
      const ecartees = new Set<string>((errEc ? [] : ec || []).map((e: { cle: string }) => String(e.cle)));
      const suivi = suivreFacturesAttendues(charges, achats, banque.lignes || [], jour, debut);
      const suggestions = chargesSuggerees(charges, achats.filter(a => !avantDebut(a.date_facture || a.created_at, debut)), banque.lignes || [], jour, ecartees);
      const base_a_jour = !charges.length || 'fournisseur' in charges[0];
      return NextResponse.json({ suivi, resume: resumeAttendues(suivi), suggestions, base_a_jour, aujourdhui: jour });
    } catch (e) {
      console.error('charges suivi', (e as Error)?.message);
      return NextResponse.json({ error: 'Suivi indisponible pour le moment' }, { status: 500 });
    }
  }

  let query = sb.from('charges').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false });
  if (companyId && UUID_RE.test(companyId)) query = query.or(`company_id.eq.${companyId},company_id.is.null`);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: 'Lecture impossible' }, { status: 500 });
  return NextResponse.json({ charges: data });
}

export async function POST(req: NextRequest) {
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const { action } = body;

  // Societe active du compte (jamais celle d'un autre compte)
  const societe = async () => {
    const id = typeof body.company_id === 'string' && UUID_RE.test(body.company_id) ? body.company_id : null;
    if (!id) return null;
    const { data: soc } = await sb.from('companies').select('id').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    return soc ? id : null;
  };

  if (action === 'creer' || action === 'modifier') {
    const { id, categorie, libelle, montant } = body;
    // Devise de la charge (code a 3 lettres, ex. EUR, XOF) ; absente = EUR
    const devise = typeof body.devise === 'string' && /^[A-Za-z]{3}$/.test(body.devise) ? body.devise.toUpperCase() : null;
    const frequence = (FREQUENCES as readonly string[]).includes(String(body.frequence)) ? String(body.frequence) : 'mensuelle';
    const m = Number(montant);
    if (!Number.isFinite(m) || m < 0 || m > 1e10) return NextResponse.json({ error: 'Montant invalide' }, { status: 400 });
    const suivi = champsSuivi(body);
    if ('erreur' in suivi) return NextResponse.json({ error: suivi.erreur }, { status: 400 });
    if (action === 'modifier' && id) {
      if (typeof id !== 'string' || !UUID_RE.test(id)) return NextResponse.json({ error: 'Charge introuvable' }, { status: 404 });
      const maj: Record<string, unknown> = { categorie, libelle, montant: m, frequence, ...(devise ? { devise } : {}), ...suivi.maj };
      // Ancienne charge sans societe : rattachee a la societe active quand on la modifie
      const { data: ex } = await sb.from('charges').select('company_id').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
      if (!ex) return NextResponse.json({ error: 'Charge introuvable' }, { status: 404 });
      if (!ex.company_id) { const soc = await societe(); if (soc) maj.company_id = soc; }
      let { error } = await sb.from('charges').update(maj).eq('id', id).eq('tenant_id', tenantId);
      // Base pas encore a jour et rien de neuf saisi : enregistre comme avant
      if (colonneAbsente(error) && sansSuivi(suivi.maj)) ({ error } = await sb.from('charges').update(sansChampsSuivi(maj)).eq('id', id).eq('tenant_id', tenantId));
      if (colonneAbsente(error)) return NextResponse.json({ error: BASE_A_JOUR }, { status: 503 });
      if (error) return NextResponse.json({ error: 'Enregistrement impossible' }, { status: 500 });
      return NextResponse.json({ success: true });
    }
    // Rattachee a la societe active (avant : jamais rattachee, comptee pour toutes les societes)
    const companyId = await societe();
    const ligne = { categorie, libelle, montant: m, frequence, devise: devise || 'EUR', company_id: companyId, tenant_id: tenantId };
    let { data, error } = await sb.from('charges').insert({ ...ligne, ...suivi.maj }).select().single();
    if (colonneAbsente(error) && sansSuivi(suivi.maj)) ({ data, error } = await sb.from('charges').insert(ligne).select().single());
    if (colonneAbsente(error)) return NextResponse.json({ error: BASE_A_JOUR }, { status: 503 });
    if (error) return NextResponse.json({ error: 'Enregistrement impossible' }, { status: 500 });
    return NextResponse.json({ success: true, charge: data });
  }

  if (action === 'ecarter_suggestion') {
    // Charge reperee par le robot qui n'en est pas une : il ne la propose plus
    const cle = cleFournisseurCharge(body.fournisseur);
    if (cle.length < 3) return NextResponse.json({ error: 'Fournisseur invalide' }, { status: 400 });
    const { error } = await sb.from('charges_suggestions_ecartees').insert({ tenant_id: tenantId, company_id: await societe(), cle: cle.slice(0, 120) });
    if (error?.code === '23505') return NextResponse.json({ success: true }); // deja ecartee
    if (colonneAbsente(error) || error?.code === '42P01' || error?.code === 'PGRST205') return NextResponse.json({ error: BASE_A_JOUR }, { status: 503 });
    if (error) return NextResponse.json({ error: 'Enregistrement impossible' }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'supprimer') {
    const { id } = body;
    const { error } = await sb.from('charges').delete().eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: 'Suppression impossible' }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}
