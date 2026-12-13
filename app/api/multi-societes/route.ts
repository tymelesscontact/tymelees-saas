import { NextRequest, NextResponse } from 'next/server';
import { totalCA, deviseTx } from '../../lib/chiffreAffaires';
import { calculerSolde } from '../../lib/walletSolde';
import { chargesFixesMensuelles, coutEmployeurMembre } from '../../lib/coutEquipe';
import { tauxDuJour, convertir } from '../../lib/tauxChange';
import { createClient } from '@supabase/supabase-js';
import { getTenantIdFromRequest, verifierAccesModule, droitsSocietesDeLaRequete } from '../../lib/supabaseServer';
import { ROLES_SOCIETE, type RoleSociete } from '../../lib/accesSocietes';
import { quotaSocietes, PLAN_LABELS } from '../../lib/plans';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { reglesPays, snapshotSociete, aIdentiteLegale, deviseFacture } from '../../lib/pays';
import { echeancesSociete } from '../../lib/echeancesJuridiques';
import { analyseLea } from '../../lib/leaCFO';
import { montantValide } from '../../lib/walletValidation';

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

// Factures entre societes du groupe : serie a part FI-AAAA-NNNN (numero suivant de l'annee, unique par tenant)
async function numeroIntragroupe(tenantId: string): Promise<string> {
  const annee = new Date().getFullYear();
  const { data } = await sb.from('factures').select('numero').eq('tenant_id', tenantId).like('numero', `FI-${annee}-%`);
  let max = 0;
  for (const r of (data || []) as { numero: string }[]) { const n = parseInt(String(r.numero).split('-')[2] || '0', 10); if (n > max) max = n; }
  return `FI-${annee}-${String(max + 1).padStart(4, '0')}`;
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
    // Membre limite a certaines societes : il ne voit que les siennes (avec son role)
    const droits = await droitsSocietesDeLaRequete(req);
    if (droits?.restreint) {
      const miennes = ((companies || []) as Societe[]).filter(c => droits.roles.has(c.id)).map(c => ({ ...c, role_acces: droits.roles.get(c.id) }));
      return NextResponse.json({ companies: miennes, restreint: true, quota: quotaSocietes(acces.plan), plan: acces.plan });
    }
    return NextResponse.json({ companies: companies || [], restreint: false, quota: quotaSocietes(acces.plan), plan: acces.plan });
  }

  // Membres du compte et leurs droits par societe (proprietaire / admin seulement)
  if (action === 'membres') {
    if (!(await estAutoriseGererEquipe(req, tenantId))) return NextResponse.json({ error: 'reserve_au_proprietaire_ou_admin' }, { status: 403 });
    const { data: membres } = await sb.from('tenant_membres').select('user_id,role').eq('tenant_id', tenantId);
    const { data: proprio } = await sb.from('tenants').select('user_id').eq('id', tenantId).maybeSingle();
    const { data: societes } = await sb.from('companies').select('id').eq('tenant_id', tenantId);
    const idsSocietes = ((societes || []) as { id: string }[]).map(c => c.id);
    const userIds = [...new Set(((membres || []) as { user_id: string }[]).map(m => m.user_id).filter(Boolean))];
    const [{ data: fiches }, { data: acces }] = await Promise.all([
      userIds.length ? sb.from('equipe').select('user_id,prenom,nom,email,role').eq('tenant_id', tenantId).in('user_id', userIds) : Promise.resolve({ data: [] }),
      userIds.length && idsSocietes.length ? sb.from('company_access').select('user_id,company_id,role').in('company_id', idsSocietes).in('user_id', userIds) : Promise.resolve({ data: [] }),
    ]);
    const liste = await Promise.all(((membres || []) as { user_id: string; role: string }[]).filter(m => m.user_id).map(async m => {
      const f = ((fiches || []) as { user_id: string; prenom?: string; nom?: string; email?: string; role?: string }[]).find(x => x.user_id === m.user_id);
      let email = f?.email || null;
      if (!email) { try { const { data } = await sb.auth.admin.getUserById(m.user_id); email = data?.user?.email || null; } catch { /* sans email */ } }
      const roles: Record<string, string> = {};
      for (const a of (acces || []) as { user_id: string; company_id: string; role: string }[]) if (a.user_id === m.user_id) roles[a.company_id] = a.role;
      return {
        user_id: m.user_id, email,
        nom: f ? [f.prenom, f.nom].filter(Boolean).join(' ') : null,
        poste: f?.role || null,
        proprietaire: m.role === 'owner' || proprio?.user_id === m.user_id,
        roles,
      };
    }));
    return NextResponse.json({ membres: liste });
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
        sb.from('wallet_transactions').select('montant,type,statut,methode,libelle,ref,created_at,devise').eq('company_id', c.id).eq('tenant_id', tenantId),
        sb.from('factures').select('montant_ttc,statut,numero,date_emission,date_echeance,created_at,type_document,tenant_snapshot').eq('company_id', c.id).eq('tenant_id', tenantId),
        sb.from('charges').select('montant,frequence,devise').eq('company_id', c.id).eq('tenant_id', tenantId),
        calculerSolde(sb, tenantId, c.id),
        sb.from('equipe').select('salaire,salaire_brut').eq('company_id', c.id).eq('tenant_id', tenantId),
      ]);
      const devise = c.devise || 'EUR';
      // Une societe peut avoir des lignes dans une autre devise (ex. factures en euros avant un passage
      // en francs CFA) : chaque montant est ramene dans la devise de la societe avant d'etre additionne.
      const local = (m: number, d: string) => (d === String(devise).toUpperCase() ? m : convertir(m, d, devise, taux));
      // CA des 12 derniers mois, regle commune ; les transferts entre societes n'en font jamais partie
      const ca = totalCA(walletRes.data || [], (facturesRes.data || []).filter((f: { type_document?: string | null }) => f.type_document !== 'avoir'), il_y_a_12_mois, undefined, { vers: String(devise).toUpperCase(), conv: (m, d) => local(m, d) });
      const charges = chargesFixesMensuelles(chargesRes.data || [], { vers: String(devise).toUpperCase(), conv: (m, d) => local(m, d) }); // dans la devise de la societe
      // ── Comparaison entre societes ──
      const equipe = (equipeRes.data || []).reduce((a: number, m: { salaire?: number | null; salaire_brut?: number | null }) => a + coutEmployeurMembre(m), 0);
      // Factures intragroupe reglees sur 12 mois : CA propre de la societe qui facture, achat de celle qui paie.
      // Elles s'annulent au niveau du groupe (jamais dans le CA consolide).
      let caIntragroupe = 0; let achatsIntragroupe = 0;
      for (const t of (walletRes.data || []) as { type?: string; statut?: string; ref?: string | null; created_at?: string; montant?: number | string; devise?: string | null }[]) {
        if (t.statut !== 'confirmé' || !String(t.ref || '').startsWith('FI-') || !t.created_at || new Date(t.created_at) < il_y_a_12_mois) continue;
        if (t.type === 'transfert_entrant') caIntragroupe += local(Number(t.montant || 0), deviseTx(t));
        if (t.type === 'transfert_sortant') achatsIntragroupe += local(Number(t.montant || 0), deviseTx(t));
      }
      const caSociete = ca + caIntragroupe;
      const marge = caSociete - 12 * (charges + equipe) - achatsIntragroupe; // sur 12 mois : CA - charges fixes - cout employeur - achats au groupe
      const factures = (facturesRes.data || []) as { numero?: string | null; statut?: string | null; montant_ttc?: number | null; date_emission?: string | null; date_echeance?: string | null; type_document?: string | null; tenant_snapshot?: { devise?: string | null } | null }[];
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
      const retardsMontant = enRetard.reduce((a, f) => a + local(Number(f.montant_ttc || 0), deviseFacture(f)), 0);
      // A encaisser dans les 30 jours : factures emises non payees, echeance entre aujourd'hui et J+30 (les retards ne sont pas comptes)
      const dans30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
      const aEncaisser30 = factures.filter(f => f.type_document !== 'avoir' && f.date_echeance && f.date_echeance >= aujourdhui && f.date_echeance <= dans30
        && !['payée', 'payee', 'annulée', 'annulee', 'brouillon'].includes(String(f.statut)) && !String(f.numero || '').startsWith('FI-'))
        .reduce((a, f) => a + local(Number(f.montant_ttc || 0), deviseFacture(f)), 0);
      const r2 = (n: number) => Math.round(n * 100) / 100;
      return {
        ...c,
        equipe_local: r2(equipe),
        marge_local: r2(marge),
        taux_marge: caSociete > 0 ? Math.round((marge / caSociete) * 1000) / 10 : null,
        delai_paiement_jours: delaiPaiement,
        nb_factures_payees_mesurees: delais.length,
        retards_nb: enRetard.length,
        retards_montant_local: r2(retardsMontant),
        a_encaisser_30j_local: r2(aEncaisser30),
        equipe: convertir(equipe, devise, deviseConsolidee, taux),
        marge: convertir(marge, devise, deviseConsolidee, taux),
        retards_montant: convertir(retardsMontant, devise, deviseConsolidee, taux),
        ca_local: Math.round(caSociete * 100) / 100,
        ca_intragroupe_local: r2(caIntragroupe),
        achats_intragroupe_local: r2(achatsIntragroupe),
        ca_intragroupe: convertir(caIntragroupe, devise, deviseConsolidee, taux),
        achats_intragroupe: convertir(achatsIntragroupe, devise, deviseConsolidee, taux),
        charges_local: Math.round(charges * 100) / 100,
        solde_local: Math.round(solde * 100) / 100,
        ca: convertir(caSociete, devise, deviseConsolidee, taux),
        charges: convertir(charges, devise, deviseConsolidee, taux),
        solde: convertir(solde, devise, deviseConsolidee, taux),
        devise_consolidee: deviseConsolidee,
      };
    }));

    const totaux = {
      // CA du groupe = ventes a l'exterieur seulement (les factures entre societes du groupe s'annulent)
      ca: Math.round(consolidee.reduce((a, c) => a + c.ca - c.ca_intragroupe, 0) * 100) / 100,
      ca_intragroupe: Math.round(consolidee.reduce((a, c) => a + c.ca_intragroupe, 0) * 100) / 100,
      charges: Math.round(consolidee.reduce((a, c) => a + c.charges, 0) * 100) / 100,
      solde: Math.round(consolidee.reduce((a, c) => a + c.solde, 0) * 100) / 100,
      devise: deviseConsolidee,
    };

    // Lea : prevision a 30 jours et propositions d'avances entre societes (a valider d'un clic)
    const lea = analyseLea(consolidee.map(c => ({ id: c.id, nom: c.nom, devise: c.devise, solde_local: c.solde_local, charges_local: c.charges_local, equipe_local: c.equipe_local, a_encaisser_30j_local: c.a_encaisser_30j_local })),
      { critique: seuilCritiqueEur, bas: seuilBasEur }, taux);

    return NextResponse.json({ consolidee, totaux, seuils, lea, taux: { source: sourceTaux, date: dateTaux } });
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

  // Comptes courants : avances entre societes du groupe, ce qui a ete rembourse et ce qu'il reste du
  if (action === 'comptes_courants') {
    const { data: mesSoc } = await sb.from('companies').select('id,nom,devise').eq('tenant_id', tenantId);
    const soc = (mesSoc || []) as { id: string; nom: string; devise: string | null }[];
    const ids = soc.map(c => c.id).filter(id => UUID_RE.test(id));
    if (ids.length === 0) return NextResponse.json({ avances: [] });
    const { data: tr } = await sb.from('intercompany_transfers').select('*')
      .in('from_company_id', ids).in('to_company_id', ids).in('nature', ['compte_courant', 'remboursement'])
      .order('created_at', { ascending: false }).limit(500);
    const lignes = (tr || []) as { id: string; from_company_id: string; to_company_id: string; montant: number; devise: string; nature: string; echeance: string | null; rembourse_le: string | null; transfert_origine_id: string | null; libelle: string | null; created_at: string }[];
    const rembIds = lignes.filter(t => t.nature === 'remboursement').map(t => `INTERCO-${t.id}`);
    // Montant recu par le preteur (dans sa devise) pour chaque remboursement
    const recu = new Map<string, number>();
    if (rembIds.length) {
      const { data: tx } = await sb.from('wallet_transactions').select('ref,montant').eq('tenant_id', tenantId).eq('type', 'transfert_entrant').in('ref', rembIds);
      for (const t of (tx || []) as { ref: string; montant: number }[]) recu.set(t.ref, Number(t.montant) || 0);
    }
    const nom = (id: string) => soc.find(c => c.id === id)?.nom || '?';
    const aujourdhui = new Date().toISOString().slice(0, 10);
    const avances = lignes.filter(t => t.nature === 'compte_courant').map(t => {
      const rembourse = Math.round(lignes.filter(r => r.nature === 'remboursement' && r.transfert_origine_id === t.id)
        .reduce((a, r) => a + (recu.get(`INTERCO-${r.id}`) || 0), 0) * 100) / 100;
      const reste = Math.max(0, Math.round((Number(t.montant) - rembourse) * 100) / 100);
      return { ...t, preteur: nom(t.from_company_id), emprunteur: nom(t.to_company_id), rembourse, reste,
        en_retard: !t.rembourse_le && !!t.echeance && t.echeance < aujourdhui };
    });
    return NextResponse.json({ avances });
  }

  // Echeances juridiques (assemblee generale, depot des comptes) de chaque societe active
  if (action === 'echeances') {
    const { data: mesSoc } = await sb.from('companies').select('*').eq('tenant_id', tenantId).order('created_at');
    const soc = ((mesSoc || []) as Societe[]).filter(c => c.statut !== 'archivée');
    const { data: faits } = await sb.from('company_obligations').select('company_id,type,exercice,fait_le').eq('tenant_id', tenantId);
    const f = (faits || []) as { company_id: string; type: string; exercice: number; fait_le: string | null }[];
    return NextResponse.json({ societes: soc.map(c => ({
      id: c.id, nom: c.nom, pays: c.pays, date_cloture: c.date_cloture || '12-31',
      echeances: echeancesSociete({ pays: String(c.pays || ''), date_cloture: String(c.date_cloture || '12-31') }, f.filter(x => x.company_id === c.id)),
    })) });
  }

  if (action === 'intragroupe') {
    const { data: factures } = await sb.from('factures').select('id,numero,client_nom,description,montant_ht,montant_ttc,statut,date_emission,created_at,company_id')
      .eq('tenant_id', tenantId).like('numero', 'FI-%').order('created_at', { ascending: false }).limit(100);
    const numeros = ((factures || []) as { numero: string }[]).map(f => f.numero);
    const { data: dettes } = numeros.length ? await sb.from('wallet_transactions').select('ref,company_id,montant,devise,statut')
      .eq('tenant_id', tenantId).eq('type', 'transfert_sortant').in('ref', numeros) : { data: [] };
    const parRef = new Map(((dettes || []) as { ref: string; company_id: string; montant: number; devise: string; statut: string }[]).map(d => [d.ref, d]));
    return NextResponse.json({ factures: ((factures || []) as { numero: string; company_id: string | null }[]).map(f => {
      const d = parRef.get(f.numero);
      return { ...f, emettrice_id: f.company_id, payeuse_id: d?.company_id || null, montant_payeuse: d ? Number(d.montant) : null, devise_payeuse: d?.devise || null };
    }) });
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
    // Jeton de l'en-tete, sinon celui du cookie de session (bouton "Ajouter une societe" de Mon espace)
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.replace('Bearer ', '').trim() || req.cookies.get('sb-access-token')?.value || '';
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

  // Identite legale d'une societe (mentions de ses factures et export comptable)
  if (action === 'update_identite') {
    const { id } = body;
    if (!UUID_RE.test(String(id)) || !(await companyAppartientAuTenant(id, tenantId))) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    const CHAMPS = ['adresse', 'code_postal', 'ville', 'forme_juridique', 'immatriculation', 'numero_tva', 'capital_social', 'rcs_ville', 'email', 'telephone', 'iban'] as const;
    const maj: Record<string, string | number | null> = {};
    for (const c of CHAMPS) {
      if (!(c in body)) continue;
      const v = typeof body[c] === 'string' ? body[c].trim().slice(0, 200) : '';
      maj[c] = v || null;
    }
    if (typeof body.date_cloture === 'string') {
      if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(body.date_cloture)) return NextResponse.json({ error: 'Date de clôture invalide (MM-JJ)' }, { status: 400 });
      maj.date_cloture = body.date_cloture;
    }
    if (maj.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(maj.email))) return NextResponse.json({ error: 'Email invalide' }, { status: 400 });
    // Organigramme : societe mere (du meme compte, jamais elle-meme ni une de ses filiales) et part detenue
    const majGroupe: Record<string, string | number | null> = {};
    if ('parent_id' in body) {
      const parent = body.parent_id ? String(body.parent_id) : null;
      if (parent) {
        if (!UUID_RE.test(parent) || parent === id || !(await companyAppartientAuTenant(parent, tenantId))) return NextResponse.json({ error: 'Société mère invalide' }, { status: 400 });
        const { data: toutes } = await sb.from('companies').select('id,parent_id').eq('tenant_id', tenantId);
        const parents = new Map(((toutes || []) as { id: string; parent_id: string | null }[]).map(c => [c.id, c.parent_id]));
        for (let p: string | null | undefined = parent, n = 0; p && n < 50; p = parents.get(p), n++) {
          if (p === id) return NextResponse.json({ error: 'Cette société ne peut pas être la mère de sa propre société mère' }, { status: 400 });
        }
      }
      majGroupe.parent_id = parent;
    }
    if ('pourcentage_detenu' in body) {
      const v = body.pourcentage_detenu === '' || body.pourcentage_detenu == null ? null : Number(body.pourcentage_detenu);
      if (v !== null && (!Number.isFinite(v) || v <= 0 || v > 100)) return NextResponse.json({ error: 'Part détenue entre 0 et 100 %' }, { status: 400 });
      majGroupe.pourcentage_detenu = v;
    }
    Object.assign(maj, majGroupe);
    if (!Object.keys(maj).length) return NextResponse.json({ error: 'Rien à enregistrer' }, { status: 400 });
    const { error } = await sb.from('companies').update(maj).eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  // Echeance juridique faite (ou annulee) pour un exercice
  if (action === 'obligation') {
    const { company_id: cid, type } = body;
    const exercice = Number(body.exercice);
    if (!UUID_RE.test(String(cid)) || !(await companyAppartientAuTenant(cid, tenantId))) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    if (!['ag', 'depot'].includes(String(type)) || !Number.isInteger(exercice) || exercice < 2000 || exercice > 2100) return NextResponse.json({ error: 'Échéance invalide' }, { status: 400 });
    if (body.fait === false) {
      await sb.from('company_obligations').delete().eq('company_id', cid).eq('type', type).eq('exercice', exercice).eq('tenant_id', tenantId);
      return NextResponse.json({ success: true });
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.fait_le || '')) ? String(body.fait_le) : new Date().toISOString().slice(0, 10);
    const { error } = await sb.from('company_obligations').upsert({ tenant_id: tenantId, company_id: cid, type, exercice, fait_le: date }, { onConflict: 'company_id,type,exercice' });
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
    // Nature : simple transfert de tresorerie, avance en compte courant (a rembourser) ou remboursement d'une avance
    const nature = ['tresorerie', 'compte_courant', 'remboursement'].includes(String(body.nature)) ? String(body.nature) : 'tresorerie';
    const echeance = nature === 'compte_courant' && /^\d{4}-\d{2}-\d{2}$/.test(String(body.echeance || '')) ? String(body.echeance) : null;
    let origine: { id: string; montant: number } | null = null;
    if (nature === 'remboursement') {
      const oid = String(body.transfert_origine_id || '');
      if (!UUID_RE.test(oid)) return NextResponse.json({ error: 'Avance à rembourser introuvable' }, { status: 400 });
      const { data: o } = await sb.from('intercompany_transfers').select('id,from_company_id,to_company_id,montant,nature,rembourse_le').eq('id', oid).maybeSingle();
      const av = o as { id: string; from_company_id: string; to_company_id: string; montant: number; nature: string; rembourse_le: string | null } | null;
      // On rembourse celui qui a prete : sens inverse de l'avance
      if (!av || av.nature !== 'compte_courant' || av.from_company_id !== to_company_id || av.to_company_id !== from_company_id) return NextResponse.json({ error: 'Avance à rembourser introuvable' }, { status: 400 });
      if (av.rembourse_le) return NextResponse.json({ error: 'Cette avance est déjà remboursée' }, { status: 409 });
      const { data: deja } = await sb.from('intercompany_transfers').select('id').eq('transfert_origine_id', av.id).eq('nature', 'remboursement');
      const refs = ((deja || []) as { id: string }[]).map(r => `INTERCO-${r.id}`);
      let dejaRecu = 0;
      if (refs.length) {
        const { data: tx } = await sb.from('wallet_transactions').select('montant').eq('tenant_id', tenantId).eq('type', 'transfert_entrant').in('ref', refs);
        dejaRecu = ((tx || []) as { montant: number }[]).reduce((a, t) => a + (Number(t.montant) || 0), 0);
      }
      const reste = Math.round((Number(av.montant) - dejaRecu) * 100) / 100;
      if (montantCible > reste + 0.01) return NextResponse.json({ error: `Il ne reste que ${reste.toFixed(2)} ${deviseCible} à rembourser` }, { status: 400 });
      origine = { id: av.id, montant: reste };
    }
    const { data: transfert, error } = await sb.from('intercompany_transfers').insert({
      from_company_id, to_company_id, montant, devise: deviseSource,
      libelle: typeof libelle === 'string' ? libelle.slice(0, 200) : null, statut: 'effectué',
      nature, echeance, transfert_origine_id: origine?.id || null,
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
    // Avance soldee : date de remboursement posee
    if (origine && montantCible >= origine.montant - 0.01) {
      await sb.from('intercompany_transfers').update({ rembourse_le: new Date().toISOString().slice(0, 10) }).eq('id', origine.id);
    }
    return NextResponse.json({ success: true, transfert, montant_recu: montantCible, devise_recue: deviseCible });
  }

  // ── FACTURE INTRAGROUPE : une societe du groupe facture une autre ──
  if (action === 'facture_intragroupe' || action === 'payer_intragroupe') {
    if (!(await estAutoriseGererEquipe(req, tenantId))) return NextResponse.json({ error: 'reserve_au_proprietaire_ou_admin' }, { status: 403 });
  }

  if (action === 'facture_intragroupe') {
    const { emettrice_id, payeuse_id } = body;
    if (!UUID_RE.test(String(emettrice_id)) || !UUID_RE.test(String(payeuse_id))) return NextResponse.json({ error: 'Sociétés invalides' }, { status: 400 });
    if (emettrice_id === payeuse_id) return NextResponse.json({ error: 'Une société ne peut pas se facturer elle-même' }, { status: 400 });
    const montantHT = montantValide(body.montant_ht);
    if (montantHT === null) return NextResponse.json({ error: 'Montant HT invalide' }, { status: 400 });
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '';
    if (!description) return NextResponse.json({ error: "Objet de la facture requis (ex. : refacturation des loyers)" }, { status: 400 });
    const { data: deux } = await sb.from('companies').select('*').eq('tenant_id', tenantId).in('id', [emettrice_id, payeuse_id]);
    const emettrice = ((deux || []) as Societe[]).find(c => c.id === emettrice_id);
    const payeuse = ((deux || []) as Societe[]).find(c => c.id === payeuse_id);
    if (!emettrice || !payeuse) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    if (emettrice.statut === 'archivée' || payeuse.statut === 'archivée') return NextResponse.json({ error: 'Société archivée' }, { status: 400 });
    const reglesE = reglesPays(String(emettrice.pays || ""));
    const tauxTVA = Number(body.taux_tva ?? reglesE.tauxDefaut);
    if (!Number.isFinite(tauxTVA) || tauxTVA < 0 || tauxTVA > 100) return NextResponse.json({ error: 'Taux de TVA invalide' }, { status: 400 });
    const montantTVA = Math.round(montantHT * tauxTVA) / 100;
    const montantTTC = Math.round((montantHT + montantTVA) * 100) / 100;
    const deviseE = emettrice.devise || 'EUR';
    const deviseP = payeuse.devise || 'EUR';
    // En-tete de la facture : l'entreprise du compte, au nom et au SIRET de la societe qui facture
    const { data: t } = await sb.from('tenants').select('societe,logo_url,adresse,ville,code_postal,pays,telephone_entreprise,email,site_web,couleur_primaire,tva_intracommunautaire,forme_juridique,capital_social,rcs_ville').eq('id', tenantId).maybeSingle();
    // Societe avec sa propre identite legale : la sienne ; sinon l'entreprise du compte, au nom et au SIRET de la societe
    const siretE = typeof emettrice.siret === 'string' && emettrice.siret ? emettrice.siret : null;
    const snapshot = aIdentiteLegale(emettrice as Record<string, unknown>)
      ? snapshotSociete(emettrice as Record<string, unknown>, t, reglesE)
      : { ...(t || {}), societe: emettrice.nom, siret: siretE, siren: siretE ? siretE.replace(/\s/g, '').slice(0, 9) : null, devise: deviseE, pays_code: reglesE.code };
    const siretP = typeof payeuse.siret === 'string' && payeuse.siret ? payeuse.siret.replace(/\s/g, '') : null;
    const echeance = new Date(); echeance.setDate(echeance.getDate() + 30);
    const ligne: Record<string, unknown> = {
      numero: await numeroIntragroupe(tenantId), tenant_id: tenantId, type_document: 'facture', tenant_snapshot: snapshot,
      client_nom: payeuse.nom, siren: siretP ? siretP.slice(0, 9) : null, type_client: 'intragroupe', description,
      montant_ht: montantHT, taux_tva: tauxTVA, montant_tva: montantTVA, montant_ttc: montantTTC,
      statut: 'émise', statut_dgfip: 'non_applicable', date_echeance: echeance.toISOString().split('T')[0], company_id: emettrice_id,
    };
    let facture: { id: string; numero: string } | null = null; let errF: { code?: string; message: string } | null = null;
    for (let essai = 0; essai < 3; essai++) {
      ({ data: facture, error: errF } = await sb.from('factures').insert(ligne).select('id,numero').single());
      if (!errF || errF.code !== '23505') break;
      ligne.numero = await numeroIntragroupe(tenantId);
    }
    if (errF || !facture) return NextResponse.json({ error: errF?.message || 'Facture non créée' }, { status: 500 });
    // Cote societe qui paie : la somme a payer, visible dans son Wallet (pas encore deduite du solde)
    const { taux } = await tauxDuJour();
    const montantP = deviseE === deviseP ? montantTTC : convertir(montantTTC, deviseE, deviseP, taux);
    const { error: errD } = await sb.from('wallet_transactions').insert({
      type: 'transfert_sortant', libelle: `Facture ${facture.numero} de ${emettrice.nom} (groupe) — ${description.slice(0, 120)}`,
      montant: montantP, devise: deviseP, methode: 'interne', statut: 'en_attente', ref: facture.numero,
      destinataire_nom: emettrice.nom, tenant_id: tenantId, company_id: payeuse_id,
    });
    if (errD) {
      // Sans la dette chez la societe payeuse, la facture n'aurait pas de contrepartie : on la retire
      await sb.from('factures').delete().eq('id', facture.id).eq('tenant_id', tenantId);
      return NextResponse.json({ error: errD.message }, { status: 500 });
    }
    // La societe qui facture devient un fournisseur de celle qui paie (si elle ne l'est pas deja)
    try {
      const { data: dejaF } = await sb.from('fournisseurs').select('id').eq('tenant_id', tenantId).eq('nom', emettrice.nom).or(`company_id.eq.${payeuse_id},company_id.is.null`).limit(1).maybeSingle();
      if (!dejaF) await sb.from('fournisseurs').insert({ tenant_id: tenantId, nom: emettrice.nom, categorie: 'Société du groupe', company_id: payeuse_id });
    } catch { /* non bloquant */ }
    return NextResponse.json({ success: true, facture, montant_payeuse: montantP, devise_payeuse: deviseP });
  }

  if (action === 'payer_intragroupe') {
    const { facture_id } = body;
    if (!UUID_RE.test(String(facture_id))) return NextResponse.json({ error: 'Facture invalide' }, { status: 400 });
    const { data: f } = await sb.from('factures').select('id,numero,statut,montant_ttc,company_id,client_nom').eq('id', facture_id).eq('tenant_id', tenantId).maybeSingle();
    if (!f || !String(f.numero).startsWith('FI-')) return NextResponse.json({ error: 'Facture intragroupe introuvable' }, { status: 404 });
    if (f.statut === 'payée') return NextResponse.json({ error: 'Facture déjà réglée' }, { status: 409 });
    if (f.statut === 'annulée') return NextResponse.json({ error: 'Facture annulée par un avoir' }, { status: 409 });
    const { data: dette } = await sb.from('wallet_transactions').select('id,company_id').eq('tenant_id', tenantId).eq('ref', f.numero).eq('type', 'transfert_sortant').eq('statut', 'en_attente').maybeSingle();
    if (!dette) return NextResponse.json({ error: 'Rien à payer pour cette facture' }, { status: 409 });
    const { data: deux } = await sb.from('companies').select('id,nom,devise,statut').eq('tenant_id', tenantId).in('id', [f.company_id, dette.company_id]);
    const emettrice = ((deux || []) as Societe[]).find(c => c.id === f.company_id);
    const payeuse = ((deux || []) as Societe[]).find(c => c.id === dette.company_id);
    if (!emettrice || !payeuse) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
    const deviseE = emettrice.devise || 'EUR';
    const deviseP = payeuse.devise || 'EUR';
    const montantE = Number(f.montant_ttc);
    const { taux } = await tauxDuJour();
    const montantP = deviseE === deviseP ? montantE : convertir(montantE, deviseE, deviseP, taux); // taux du jour du paiement
    const disponible = await calculerSolde(sb, tenantId, payeuse.id);
    if (montantP > disponible) return NextResponse.json({ error: `Solde insuffisant chez ${payeuse.nom} : ${disponible.toFixed(2)} ${deviseP} disponibles pour ${montantP.toFixed(2)} ${deviseP}` }, { status: 400 });
    // Le passage en_attente -> confirme ne reussit qu'une fois : deux clics ne paient jamais deux fois
    const { data: prise } = await sb.from('wallet_transactions').update({ statut: 'confirmé', montant: montantP, devise: deviseP, libelle: `Paiement facture ${f.numero} à ${emettrice.nom} (groupe)`, created_at: new Date().toISOString() })
      .eq('id', dette.id).eq('statut', 'en_attente').select('id');
    if (!prise || prise.length === 0) return NextResponse.json({ error: 'Facture déjà en cours de règlement' }, { status: 409 });
    const { error: errE } = await sb.from('wallet_transactions').insert({
      type: 'transfert_entrant', libelle: `Facture ${f.numero} réglée par ${payeuse.nom} (groupe)`, montant: montantE, devise: deviseE,
      methode: 'interne', statut: 'confirmé', ref: f.numero, destinataire_nom: emettrice.nom, tenant_id: tenantId, company_id: emettrice.id,
    });
    if (errE) {
      await sb.from('wallet_transactions').update({ statut: 'en_attente' }).eq('id', dette.id);
      return NextResponse.json({ error: errE.message }, { status: 500 });
    }
    await sb.from('factures').update({ statut: 'payée' }).eq('id', f.id).eq('tenant_id', tenantId);
    try {
      await sb.from('intercompany_transfers').insert({ from_company_id: payeuse.id, to_company_id: emettrice.id, montant: montantP, devise: deviseP, libelle: `Paiement facture ${f.numero}`, statut: 'effectué' });
    } catch { /* historique seulement */ }
    return NextResponse.json({ success: true, montant_paye: montantP, devise_payee: deviseP });
  }

  // Droits par societe : seul le proprietaire (ou un admin) les attribue -- avant, n'importe quel
  // membre pouvait s'en donner (faille corrigee)
  if (['set_access', 'remove_access', 'droits_membre'].includes(action)) {
    if (!(await estAutoriseGererEquipe(req, tenantId))) return NextResponse.json({ error: 'reserve_au_proprietaire_ou_admin' }, { status: 403 });
    const { data: membre } = await sb.from('tenant_membres').select('role').eq('tenant_id', tenantId).eq('user_id', String(body.user_id || '')).maybeSingle();
    if (!membre) return NextResponse.json({ error: "Cette personne n'est pas membre du compte" }, { status: 404 });
    const { data: proprio } = await sb.from('tenants').select('user_id').eq('id', tenantId).maybeSingle();
    if (membre.role === 'owner' || proprio?.user_id === body.user_id) return NextResponse.json({ error: 'Le propriétaire du compte a toujours accès à tout le groupe' }, { status: 400 });
  }

  // Remplace tous les droits d'un membre : dirigeant (tout le groupe) ou une liste societe -> gerant/lecture
  if (action === 'droits_membre') {
    const { user_id } = body;
    const { data: societes } = await sb.from('companies').select('id').eq('tenant_id', tenantId);
    const ids = ((societes || []) as { id: string }[]).map(c => c.id);
    let lignes: { company_id: string; user_id: string; role: RoleSociete }[] = [];
    if (body.dirigeant === true) {
      lignes = ids.map(id => ({ company_id: id, user_id, role: 'dirigeant' as RoleSociete }));
    } else {
      const roles = (body.roles && typeof body.roles === 'object') ? body.roles as Record<string, string> : {};
      for (const [cid, r] of Object.entries(roles)) {
        if (!ids.includes(cid)) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
        if (r === 'gerant' || r === 'lecture') lignes.push({ company_id: cid, user_id, role: r });
        else if (r && r !== 'aucun') return NextResponse.json({ error: 'Rôle invalide' }, { status: 400 });
      }
      // Sans aucune societe, le membre retrouverait l'acces a tout : on refuse
      if (!lignes.length) return NextResponse.json({ error: 'Choisissez au moins une société pour un accès limité (ou « Dirigeant » pour tout le groupe)' }, { status: 400 });
    }
    if (ids.length) {
      const { error: errDel } = await sb.from('company_access').delete().eq('user_id', user_id).in('company_id', ids);
      if (errDel) return NextResponse.json({ error: errDel.message }, { status: 500 });
    }
    if (lignes.length) {
      const { error } = await sb.from('company_access').insert(lignes);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  }

  if (action === 'set_access') {
    const { company_id, user_id, role } = body;
    if (!ROLES_SOCIETE.includes(role)) return NextResponse.json({ error: 'Rôle invalide' }, { status: 400 });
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
