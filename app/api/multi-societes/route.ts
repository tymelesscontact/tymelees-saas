import { NextRequest, NextResponse } from 'next/server';
import { totalCA } from '../../lib/chiffreAffaires';
import { calculerSolde } from '../../lib/walletSolde';
import { chargesFixesMensuelles, coutEmployeurMembre } from '../../lib/coutEquipe';
import { tauxDuJour, convertir } from '../../lib/tauxChange';
import { createClient } from '@supabase/supabase-js';
import { getTenantIdFromRequest, verifierAccesModule } from '../../lib/supabaseServer';
import { quotaSocietes, PLAN_LABELS } from '../../lib/plans';

// Service role : le tenant_id est verifie et impose dans chaque requete de
// ce fichier -- la cle anonyme ne marchait pas ici car ce client n'attache
// jamais le JWT de l'utilisateur (RLS le voyait comme anon, auth.uid()
// toujours nul), ce qui bloquait silencieusement l'acces meme aux donnees
// du bon tenant.
type Societe = { id: string; nom: string; devise: string | null; statut: string | null; [k: string]: unknown };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// Verifie qu'une societe appartient bien au tenant appelant, avant toute
// lecture/ecriture liee a elle -- sans ca, un tenant pouvait agir sur les
// societes de n'importe quel autre tenant (faille corrigee).
async function companyAppartientAuTenant(companyId: string, tenantId: string): Promise<boolean> {
  const { data } = await sb.from('companies').select('id').eq('id', companyId).eq('tenant_id', tenantId).maybeSingle();
  return !!data;
}

// Limite de societes actives du forfait (archivees non comptees). Renvoie le message si atteinte.
async function limiteAtteinte(tenantId: string, plan: string): Promise<string | null> {
  const max = quotaSocietes(plan);
  if (max === null) return null;
  const { data } = await sb.from('companies').select('statut').eq('tenant_id', tenantId);
  const actives = (data || []).filter((c: { statut: string | null }) => c.statut !== 'archivée').length;
  if (actives < max) return null;
  return `Votre forfait ${PLAN_LABELS[plan] || plan} permet ${max} société${max > 1 ? 's' : ''} active${max > 1 ? 's' : ''}. Archivez-en une ou passez au forfait supérieur.`;
}

// GET — liste des sociétés + données consolidées
export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, "multi_societes");
  if (!acces.ok) return acces.reponse;
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'list';
  const companyId = searchParams.get('company_id');
  const deviseConsolidee = searchParams.get('devise') || 'EUR';

  if (action === 'list') {
    const { data: companies } = await sb.from('companies').select('*').eq('tenant_id', tenantId).order('created_at');
    return NextResponse.json({ companies: companies || [], quota: quotaSocietes(acces.plan), plan: acces.plan });
  }

  if (action === 'consolidee') {
    const { data: toutes } = await sb.from('companies').select('*').eq('tenant_id', tenantId).order('created_at');
    // Les societes archivees ne comptent plus dans le groupe (leurs donnees restent conservees)
    const companies = ((toutes || []) as Societe[]).filter(c => c.statut !== 'archivée');
    const { taux, source: sourceTaux, date: dateTaux } = await tauxDuJour();
    const { data: param } = await sb.from('tresorerie_parametres').select('seuil_alerte_critique,seuil_alerte_bas').eq('tenant_id', tenantId).maybeSingle();
    const seuilCritiqueEur = Number(param?.seuil_alerte_critique ?? 2000);
    const seuilBasEur = Number(param?.seuil_alerte_bas ?? 5000);
    const seuils = { critique: convertir(seuilCritiqueEur, 'EUR', deviseConsolidee, taux), bas: convertir(seuilBasEur, 'EUR', deviseConsolidee, taux) };
    if (!companies.length) return NextResponse.json({ consolidee: [], totaux: null, seuils, taux: { source: sourceTaux, date: dateTaux } });

    const il_y_a_12_mois = new Date(); il_y_a_12_mois.setFullYear(il_y_a_12_mois.getFullYear() - 1);
    const consolidee = await Promise.all(companies.map(async (c) => {
      const [walletRes, facturesRes, chargesRes, solde, equipeRes] = await Promise.all([
        sb.from('wallet_transactions').select('montant,type,statut,methode,libelle,ref,created_at').eq('company_id', c.id).eq('tenant_id', tenantId),
        sb.from('factures').select('montant_ttc,statut,numero,date_emission,date_echeance,created_at,type_document').eq('company_id', c.id).eq('tenant_id', tenantId),
        sb.from('charges').select('montant,frequence').eq('company_id', c.id).eq('tenant_id', tenantId),
        calculerSolde(sb, tenantId, c.id),
        sb.from('equipe').select('salaire,salaire_brut').eq('company_id', c.id).eq('tenant_id', tenantId),
      ]);
      const devise = c.devise || 'EUR';
      // CA des 12 derniers mois, regle commune ; les transferts entre societes n'en font jamais partie
      const ca = totalCA(walletRes.data || [], (facturesRes.data || []).filter((f: { type_document?: string | null }) => f.type_document !== 'avoir'), il_y_a_12_mois);
      const charges = chargesFixesMensuelles(chargesRes.data || []);
      // ── Comparaison entre societes ──
      const equipe = (equipeRes.data || []).reduce((a: number, m: { salaire?: number | null; salaire_brut?: number | null }) => a + coutEmployeurMembre(m), 0);
      const marge = ca - 12 * (charges + equipe); // sur 12 mois : CA - charges fixes - cout employeur
      const factures = (facturesRes.data || []) as { numero?: string | null; statut?: string | null; montant_ttc?: number | null; date_emission?: string | null; date_echeance?: string | null; type_document?: string | null }[];
      // Delai de paiement reel : date d'encaissement dans le Wallet (ref = numero de facture) - date de la facture
      const encaissements = new Map<string, number>();
      for (const t of (walletRes.data || []) as { type?: string; statut?: string; ref?: string | null; created_at?: string }[]) {
        if (t.type === 'entree' && t.statut === 'confirmé' && t.ref && t.created_at && !encaissements.has(t.ref)) encaissements.set(t.ref, new Date(t.created_at).getTime());
      }
      const delais: number[] = [];
      for (const f of factures) {
        const paye = f.numero ? encaissements.get(f.numero) : undefined;
        if (paye && f.date_emission) delais.push(Math.max(0, (paye - new Date(f.date_emission).getTime()) / 86400000));
      }
      const delaiPaiement = delais.length ? Math.round(delais.reduce((a, d) => a + d, 0) / delais.length) : null;
      const aujourdhui = new Date().toISOString().slice(0, 10);
      const enRetard = factures.filter(f => f.type_document !== 'avoir' && f.date_echeance && f.date_echeance < aujourdhui && !['payée', 'payee', 'annulée', 'annulee'].includes(String(f.statut)));
      const retardsMontant = enRetard.reduce((a, f) => a + Number(f.montant_ttc || 0), 0);
      const r2 = (n: number) => Math.round(n * 100) / 100;
      return {
        ...c,
        equipe_local: r2(equipe),
        marge_local: r2(marge),
        taux_marge: ca > 0 ? Math.round((marge / ca) * 1000) / 10 : null,
        delai_paiement_jours: delaiPaiement,
        nb_factures_payees_mesurees: delais.length,
        retards_nb: enRetard.length,
        retards_montant_local: r2(retardsMontant),
        equipe: convertir(equipe, devise, deviseConsolidee, taux),
        marge: convertir(marge, devise, deviseConsolidee, taux),
        retards_montant: convertir(retardsMontant, devise, deviseConsolidee, taux),
        ca_local: Math.round(ca * 100) / 100,
        charges_local: Math.round(charges * 100) / 100,
        solde_local: Math.round(solde * 100) / 100,
        ca: convertir(ca, devise, deviseConsolidee, taux),
        charges: convertir(charges, devise, deviseConsolidee, taux),
        solde: convertir(solde, devise, deviseConsolidee, taux),
        devise_consolidee: deviseConsolidee,
      };
    }));

    const totaux = {
      ca: Math.round(consolidee.reduce((a, c) => a + c.ca, 0) * 100) / 100,
      charges: Math.round(consolidee.reduce((a, c) => a + c.charges, 0) * 100) / 100,
      solde: Math.round(consolidee.reduce((a, c) => a + c.solde, 0) * 100) / 100,
      devise: deviseConsolidee,
    };

    return NextResponse.json({ consolidee, totaux, seuils, taux: { source: sourceTaux, date: dateTaux } });
  }

  if (action === 'detail' && companyId) {
    if (!(await companyAppartientAuTenant(companyId, tenantId))) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    const compter = (table: string) => sb.from(table).select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('company_id', companyId);
    const [f, cl, d, w, ch] = await Promise.all([compter('factures'), compter('clients'), compter('deals'), compter('wallet_transactions'), compter('charges')]);
    return NextResponse.json({ compteurs: { factures: f.count || 0, clients: cl.count || 0, deals: d.count || 0, transactions: w.count || 0, charges: ch.count || 0 } });
  }

  if (action === 'transfers') {
    // Pas de tenant_id sur cette table -- on ne garde que les transferts
    // dont les deux societes appartiennent au tenant appelant.
    const { data: mesCompanies } = await sb.from('companies').select('id').eq('tenant_id', tenantId);
    const ids = ((mesCompanies || []) as { id: string }[]).map(c => c.id).filter(id => UUID_RE.test(id));
    if (ids.length === 0) return NextResponse.json({ transfers: [] });
    const liste = ids.join(',');
    const { data } = await sb.from('intercompany_transfers').select('*')
      .or(`from_company_id.in.(${liste}),to_company_id.in.(${liste})`)
      .order('created_at', { ascending: false }).limit(50);
    return NextResponse.json({ transfers: data || [] });
  }

  if (action === 'access' && companyId) {
    if (!(await companyAppartientAuTenant(companyId, tenantId))) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    const { data } = await sb.from('company_access').select('*').eq('company_id', companyId);
    return NextResponse.json({ access: data || [] });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}

// POST — créer/modifier société, transfert, droits
export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, "multi_societes");
  if (!acces.ok) return acces.reponse;
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });

  const body = await req.json();
  const { action } = body;

  if (action === 'create_company') {
    const { nom, pays, metier, devise, couleur, siret } = body;
    if (typeof nom !== 'string' || !nom.trim()) return NextResponse.json({ error: 'Nom requis' }, { status: 400 });
    const limite = await limiteAtteinte(tenantId, acces.plan);
    if (limite) return NextResponse.json({ error: limite, code: 'quota_societes' }, { status: 403 });
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.replace('Bearer ', '');
    const { data: { user: authUser } } = await sb.auth.getUser(token);
    // Sans proprietaire, la societe serait invisible dans le selecteur : on refuse
    if (!authUser?.id) return NextResponse.json({ error: 'Session expirée : rechargez la page puis réessayez' }, { status: 401 });
    const { data, error } = await sb.from('companies').insert({ nom, pays, metier, devise: devise || 'EUR', couleur: couleur || '#C9A84C', siret: siret || null, owner_id: authUser?.id, tenant_id: tenantId }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true, company: data });
  }

  if (action === 'update_company') {
    const { id, nom, pays, metier, devise, couleur, siret } = body;
    const { error } = await sb.from('companies').update({ nom, pays, metier, devise, couleur, siret: siret || null }).eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'delete_company') {
    const { id } = body;
    if (!UUID_RE.test(String(id)) || !(await companyAppartientAuTenant(id, tenantId))) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    // Une societe qui a des donnees n'est jamais effacee : elle est archivee (masquee, tout est conserve)
    const tables = ['factures', 'wallet_transactions', 'clients', 'deals', 'charges', 'devis'];
    const comptes = await Promise.all(tables.map(t => sb.from(t).select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('company_id', id)));
    const { count: nbTransferts } = await sb.from('intercompany_transfers').select('id', { count: 'exact', head: true }).or(`from_company_id.eq.${id},to_company_id.eq.${id}`);
    const aDesDonnees = comptes.some(c => (c.count || 0) > 0) || (nbTransferts || 0) > 0;
    if (aDesDonnees) {
      const { error } = await sb.from('companies').update({ statut: 'archivée' }).eq('id', id).eq('tenant_id', tenantId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true, archivee: true });
    }
    const { error } = await sb.from('companies').delete().eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true, archivee: false });
  }

  if (action === 'restore_company') {
    const { id } = body;
    const limite = await limiteAtteinte(tenantId, acces.plan);
    if (limite) return NextResponse.json({ error: limite, code: 'quota_societes' }, { status: 403 });
    const { error } = await sb.from('companies').update({ statut: 'actif' }).eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'intercompany_transfer') {
    const { from_company_id, to_company_id, libelle } = body;
    const montant = Math.round(Number(body.montant) * 100) / 100;
    if (!UUID_RE.test(String(from_company_id)) || !UUID_RE.test(String(to_company_id))) return NextResponse.json({ error: 'Sociétés invalides' }, { status: 400 });
    if (from_company_id === to_company_id) return NextResponse.json({ error: 'Même société source et destination' }, { status: 400 });
    if (!(montant > 0)) return NextResponse.json({ error: 'Montant invalide' }, { status: 400 });
    const { data: deux } = await sb.from('companies').select('id,nom,devise,statut').eq('tenant_id', tenantId).in('id', [from_company_id, to_company_id]);
    const source = ((deux || []) as Societe[]).find(c => c.id === from_company_id);
    const cible = ((deux || []) as Societe[]).find(c => c.id === to_company_id);
    if (!source || !cible) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    if (source.statut === 'archivée' || cible.statut === 'archivée') return NextResponse.json({ error: 'Société archivée' }, { status: 400 });
    // Le montant est saisi dans la devise de la societe source ; la cible le recoit converti
    const deviseSource = source.devise || 'EUR';
    const deviseCible = cible.devise || 'EUR';
    const disponible = await calculerSolde(sb, tenantId, from_company_id);
    if (montant > disponible) {
      return NextResponse.json({ error: `Solde insuffisant chez ${source.nom} : ${disponible.toFixed(2)} ${deviseSource} disponibles` }, { status: 400 });
    }
    const { taux } = await tauxDuJour();
    const montantCible = deviseSource === deviseCible ? montant : convertir(montant, deviseSource, deviseCible, taux);
    const { data: transfert, error } = await sb.from('intercompany_transfers').insert({
      from_company_id, to_company_id, montant, devise: deviseSource,
      libelle: typeof libelle === 'string' ? libelle.slice(0, 200) : null, statut: 'effectué',
    }).select().single();
    if (error || !transfert) return NextResponse.json({ error: error?.message || 'Transfert non enregistré' }, { status: 500 });
    const ref = `INTERCO-${transfert.id}`;
    const motif = (typeof libelle === 'string' && libelle.trim()) ? ` — ${libelle.trim().slice(0, 120)}` : '';
    const { error: errTx } = await sb.from('wallet_transactions').insert([
      { type: 'transfert_sortant', libelle: `Transfert vers ${cible.nom}${motif}`, montant, devise: deviseSource, methode: 'interne', statut: 'confirmé', ref, destinataire_nom: cible.nom, tenant_id: tenantId, company_id: from_company_id },
      { type: 'transfert_entrant', libelle: `Transfert reçu de ${source.nom}${motif}`, montant: montantCible, devise: deviseCible, methode: 'interne', statut: 'confirmé', ref, destinataire_nom: cible.nom, tenant_id: tenantId, company_id: to_company_id },
    ]);
    if (errTx) {
      // Sans les deux mouvements, le transfert n'existe pas : on l'annule
      await sb.from('intercompany_transfers').delete().eq('id', transfert.id);
      return NextResponse.json({ error: errTx.message }, { status: 500 });
    }
    return NextResponse.json({ success: true, transfert, montant_recu: montantCible, devise_recue: deviseCible });
  }

  if (action === 'set_access') {
    const { company_id, user_id, role } = body;
    if (!(await companyAppartientAuTenant(company_id, tenantId))) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    const { error } = await sb.from('company_access').upsert({ company_id, user_id, role }, { onConflict: 'company_id,user_id' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'remove_access') {
    const { company_id, user_id } = body;
    if (!(await companyAppartientAuTenant(company_id, tenantId))) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    await sb.from('company_access').delete().eq('company_id', company_id).eq('user_id', user_id);
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}
