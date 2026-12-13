import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { calculerSolde } from '../../../lib/walletSolde';
import { totalCA, deviseTx } from '../../../lib/chiffreAffaires';
import { deviseFacture } from '../../../lib/pays';
import { conversionPourDevises } from '../../../lib/tauxChange';
import { hasAccess, normaliserPlan } from '../../../lib/plans';
import { declencherWebhooks } from '../../../lib/webhooksSortants';

// API publique Xyra v1 : authentification par cle API (Authorization: Bearer ty_live_...).
// La route est ouverte dans proxy.ts ; toute la securite est ici :
// cle active obligatoire, donnees limitees au tenant (et a la societe) de la cle,
// ecriture seulement avec la permission "write", limite d'appels par mois.

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLE_RE = /^ty_(live|test)_[0-9a-f]{48}$/;
const LIMITE_LISTE = 100;
const ETAPES_DEAL = ['Identification', 'Qualification', 'Proposition', 'Négociation', 'Closing', 'Gagné', 'Perdu'];

type Cle = { id: string; tenant_id: string; company_id: string | null; permissions: string[] | null; limite_mois: number | null; appels_total: number | null };
type Ctx = { params: Promise<{ chemin: string[] }> };

const CHAMPS_CLIENT = 'id,nom,email,tel,ville,pays,metier,statut,ca,score,vip,notes,created_at';
const CHAMPS_FACTURE = 'id,numero,type_document,client_nom,client_email,description,montant_ht,taux_tva,montant_tva,montant_ttc,statut,date_emission,date_echeance,devis_id,created_at';
const CHAMPS_DEAL = 'id,nom,valeur,probabilite,etape,client_nom,client_email,client_tel,deadline,source,description,created_at';

function erreur(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function texte(v: unknown, max = 300): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}

async function authentifier(req: NextRequest): Promise<{ cle?: Cle; reponse?: NextResponse }> {
  const entete = req.headers.get('authorization') || '';
  const valeur = entete.startsWith('Bearer ') ? entete.slice(7).trim() : '';
  if (!CLE_RE.test(valeur)) return { reponse: erreur('Clé API manquante ou invalide (en-tête Authorization: Bearer ty_live_...)', 401) };
  const { data } = await sb.from('api_keys')
    .select('id,tenant_id,company_id,permissions,limite_mois,appels_total')
    .eq('key_value', valeur).eq('statut', 'active').maybeSingle();
  if (!data?.tenant_id) return { reponse: erreur('Clé API inconnue ou révoquée', 401) };
  const cle = data as Cle;
  // Meme regle que l'interface : compte actif et module API inclus dans le forfait
  const { data: tenant } = await sb.from('tenants').select('plan,statut,trial_ends_at').eq('id', cle.tenant_id).maybeSingle();
  if (!tenant) return { reponse: erreur('Compte introuvable', 401) };
  let plan = normaliserPlan(tenant.plan);
  if (plan !== 'owner') {
    if (tenant.statut === 'suspendu') return { reponse: erreur('Compte suspendu', 403) };
    if (tenant.statut === 'essai') {
      if (tenant.trial_ends_at && new Date(tenant.trial_ends_at).getTime() < Date.now()) return { reponse: erreur('Essai terminé', 402) };
      plan = 'enterprise';
    }
  }
  const { data: modules } = await sb.from('modules_actifs').select('type_module').eq('tenant_id', cle.tenant_id).eq('statut', 'actif');
  const modulesActifs = (modules || []).map((m: { type_module: string | null }) => m.type_module).filter(Boolean) as string[];
  if (!hasAccess(plan, 'api', modulesActifs)) return { reponse: erreur("Le module API n'est pas inclus dans votre forfait", 403) };
  // Limite mensuelle calculee sur le journal du mois (pas de remise a zero a gerer)
  const debutMois = new Date(); debutMois.setUTCDate(1); debutMois.setUTCHours(0, 0, 0, 0);
  const { count } = await sb.from('api_logs').select('id', { count: 'exact', head: true })
    .eq('api_key_id', cle.id).gte('created_at', debutMois.toISOString());
  const limite = cle.limite_mois || 10000;
  if ((count || 0) >= limite) return { reponse: erreur(`Limite de ${limite} appels ce mois atteinte`, 429) };
  await sb.from('api_keys').update({
    appels_total: (cle.appels_total || 0) + 1,
    appels_mois: (count || 0) + 1,
    derniere_utilisation: new Date().toISOString(),
  }).eq('id', cle.id);
  return { cle };
}

async function journaliser(req: NextRequest, cle: Cle, endpoint: string, statut: number, debut: number) {
  try {
    await sb.from('api_logs').insert({
      tenant_id: cle.tenant_id, company_id: cle.company_id, api_key_id: cle.id,
      methode: req.method, endpoint, statut_code: statut, duree_ms: Date.now() - debut,
      ip: (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null,
    });
  } catch { /* le journal ne doit jamais faire echouer l'appel */ }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function portee(q: any, cle: Cle): any {
  let r = q.eq('tenant_id', cle.tenant_id);
  if (cle.company_id) r = r.eq('company_id', cle.company_id);
  return r;
}

/** Devise des montants renvoyes : celle de la societe si la cle y est limitee, sinon EUR (tout le compte). */
async function deviseDeLaCle(companyId: string | null | undefined): Promise<string> {
  if (!companyId) return 'EUR';
  const { data } = await sb.from('companies').select('devise').eq('id', companyId).maybeSingle();
  return String(data?.devise || 'EUR').toUpperCase();
}

async function traiterGET(chemin: string[], req: NextRequest, cle: Cle): Promise<NextResponse> {
  const [ressource, sous] = chemin;
  const limite = Math.min(Number(new URL(req.url).searchParams.get('limit')) || LIMITE_LISTE, LIMITE_LISTE);

  if (ressource === 'clients' && !sous) {
    const { data, error } = await portee(sb.from('clients').select(CHAMPS_CLIENT), cle).order('created_at', { ascending: false }).limit(limite);
    if (error) return erreur(error.message, 500);
    return NextResponse.json({ data });
  }
  if (ressource === 'clients' && sous) {
    if (!UUID_RE.test(sous)) return erreur('Identifiant client invalide', 400);
    const { data } = await portee(sb.from('clients').select(CHAMPS_CLIENT), cle).eq('id', sous).maybeSingle();
    if (!data) return erreur('Client introuvable', 404);
    return NextResponse.json({ data });
  }
  if (ressource === 'factures' && !sous) {
    const { data, error } = await portee(sb.from('factures').select(CHAMPS_FACTURE), cle).order('created_at', { ascending: false }).limit(limite);
    if (error) return erreur(error.message, 500);
    return NextResponse.json({ data });
  }
  if (ressource === 'deals' && !sous) {
    const { data, error } = await portee(sb.from('deals').select(CHAMPS_DEAL), cle).order('created_at', { ascending: false }).limit(limite);
    if (error) return erreur(error.message, 500);
    return NextResponse.json({ data });
  }
  if (ressource === 'wallet' && sous === 'solde') {
    const solde = await calculerSolde(sb, cle.tenant_id, cle.company_id);
    // Cle limitee a une societe : solde dans la devise de cette societe ; sinon tout le compte, en euros
    return NextResponse.json({ data: { solde: Math.round(solde * 100) / 100, devise: await deviseDeLaCle(cle.company_id) } });
  }
  if (ressource === 'analytique' && !sous) {
    const [{ data: wallet }, { data: factures }] = await Promise.all([
      portee(sb.from('wallet_transactions').select('type,statut,montant,methode,libelle,ref,created_at,devise'), cle).limit(5000),
      portee(sb.from('factures').select('numero,statut,montant_ttc,date_emission,created_at,type_document,tenant_snapshot'), cle).limit(5000),
    ]);
    const w = wallet || [];
    const f = (factures || []).filter((x: { type_document?: string | null }) => x.type_document !== 'avoir');
    // Meme devise que le solde : chaque encaissement converti depuis sa propre devise
    const devise = await deviseDeLaCle(cle.company_id);
    const cible = { vers: devise, conv: await conversionPourDevises([...w.map((t: { devise?: string | null }) => deviseTx(t)), ...f.map((x: { tenant_snapshot?: { devise?: string | null } | null }) => deviseFacture(x))], devise) };
    const maintenant = new Date();
    const debutMois = new Date(maintenant.getFullYear(), maintenant.getMonth(), 1);
    const debutAnnee = new Date(maintenant.getFullYear(), 0, 1);
    return NextResponse.json({
      data: {
        ca_mois: Math.round(totalCA(w, f, debutMois, maintenant, cible) * 100) / 100,
        ca_annee: Math.round(totalCA(w, f, debutAnnee, maintenant, cible) * 100) / 100,
        ca_total: Math.round(totalCA(w, f, undefined, undefined, cible) * 100) / 100,
        factures_en_attente: f.filter((x: { statut?: string | null }) => ['émise', 'en_retard'].includes(String(x.statut))).length,
        devise,
      },
    });
  }
  return erreur('Ressource inconnue', 404);
}

async function traiterPOST(chemin: string[], req: NextRequest, cle: Cle): Promise<NextResponse> {
  const [ressource, sous] = chemin;
  if (ressource === 'factures' && !sous) {
    return erreur('Création de facture non disponible par l\'API : la numérotation légale et la facturation électronique se font depuis Xyra.', 403);
  }
  if (ressource === 'wallet' && sous === 'virement') {
    return erreur('Virement non disponible par l\'API : un virement se valide toujours dans Xyra.', 403);
  }
  if (!(cle.permissions || []).includes('write')) return erreur('Cette clé est en lecture seule (permission "write" requise)', 403);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return erreur('Corps JSON invalide', 400); }

  if (ressource === 'clients' && !sous) {
    const nom = texte(body.nom, 200);
    if (!nom) return erreur('Champ "nom" requis', 400);
    const email = texte(body.email, 200);
    if (email) {
      const { data: existe } = await portee(sb.from('clients').select('id'), cle).ilike('email', email).limit(1).maybeSingle();
      if (existe) return erreur('Un client avec cet email existe déjà', 409);
    }
    const { data, error } = await sb.from('clients').insert({
      nom, email, tel: texte(body.tel, 50), ville: texte(body.ville, 100), pays: texte(body.pays, 100),
      metier: texte(body.metier, 100), notes: texte(body.notes, 2000), statut: 'actif',
      tenant_id: cle.tenant_id, company_id: cle.company_id,
    }).select(CHAMPS_CLIENT).single();
    if (error) return erreur(error.message, 500);
    await declencherWebhooks(cle.tenant_id, 'client.cree', data, cle.company_id);
    return NextResponse.json({ data }, { status: 201 });
  }
  if (ressource === 'deals' && !sous) {
    const nom = texte(body.nom, 200);
    if (!nom) return erreur('Champ "nom" requis', 400);
    const valeur = Number(body.valeur) || 0;
    const probabilite = Math.max(0, Math.min(100, Math.round(Number(body.probabilite) || 0)));
    const { data, error } = await sb.from('deals').insert({
      nom, valeur, probabilite, prob: probabilite, etape: ETAPES_DEAL.includes(String(body.etape)) ? String(body.etape) : 'Identification',
      client_nom: texte(body.client_nom, 200), client_email: texte(body.client_email, 200), client_tel: texte(body.client_tel, 50),
      source: texte(body.source, 100) || 'API', description: texte(body.description, 2000),
      tenant_id: cle.tenant_id, company_id: cle.company_id,
    }).select(CHAMPS_DEAL).single();
    if (error) return erreur(error.message, 500);
    return NextResponse.json({ data }, { status: 201 });
  }
  return erreur('Ressource inconnue', 404);
}

async function executer(req: NextRequest, ctx: Ctx, traiter: typeof traiterGET) {
  const debut = Date.now();
  const { cle, reponse } = await authentifier(req);
  if (!cle) return reponse!;
  const { chemin } = await ctx.params;
  const endpoint = '/api/v1/' + (chemin || []).join('/');
  let res: NextResponse;
  try { res = await traiter(chemin || [], req, cle); }
  catch { res = erreur('Erreur interne', 500); }
  await journaliser(req, cle, endpoint, res.status, debut);
  return res;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  return executer(req, ctx, traiterGET);
}

export async function POST(req: NextRequest, ctx: Ctx) {
  return executer(req, ctx, traiterPOST);
}
