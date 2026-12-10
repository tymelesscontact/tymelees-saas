const PLAN_PRIX_LOCAL: Record<string, number> = { white_label_starter: 500, white_label_business: 1000, white_label_enterprise: 2000 };

import { NextRequest, NextResponse } from 'next/server';
import { getTenantIdFromRequest } from '../../lib/supabaseServer';
import { getAnthropicKey } from '../../lib/anthropicKey';
import { createClient } from '@supabase/supabase-js';
import { envoyerWhatsApp } from '../../lib/whatsapp';
import { alerterPlateforme } from '../../lib/rappels';

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

async function askClaude(prompt: string, tenantId: string | null = null) {
  const cleAnthropic = await getAnthropicKey(tenantId);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': cleAnthropic, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 400, messages: [{ role: 'user', content: prompt }] }),
  });
  const data = await res.json();
  return data.content?.[0]?.text || '';
}


const PLAN_PRICES: Record<string, number> = {
  starter: 59, business: 129, business_pro: 129, enterprise: 249,
  multi_societes: 499, multi_pro: 799, holding: 1200,
};

// Ce tableau de bord expose TOUS les clients de Xyra avec leurs revenus.
// Il est reserve a l'editeur : aucun client, meme Enterprise, n'y a acces.
async function estOwner(req: NextRequest): Promise<boolean> {
  const token = req.cookies.get('sb-access-token')?.value;
  if (!token) return false;
  const ownerEmail = process.env.OWNER_EMAIL;
  if (!ownerEmail) return false;
  try {
    const { data } = await sb.auth.getUser(token);
    return data?.user?.email?.toLowerCase() === ownerEmail.toLowerCase();
  } catch {
    return false;
  }
}

// Abonnes qui paient Xyra dans Stripe mais qu'aucun compte Xyra ne represente (ex. abonnement
// cree a la main dans Stripe) : sans cette liste ils sont invisibles dans le tableau de bord.
// Best-effort : si Stripe ne repond pas, le tableau de bord s'affiche quand meme.
type TenantResume = { stripe_subscription_id?: string | null; stripe_customer_id?: string | null; email?: string | null };
type AbonneSansCompte = { abonnement: string; client: string; email: string; produit: string; montant: number; statut: string; depuis: string };

// Personnes qui ont un compte de connexion mais aucune entreprise (inscription jamais terminee,
// ou entreprise supprimee) : sans cette liste, elles sont invisibles dans l'espace owner.
type InscritSansEntreprise = { email: string; inscrit: string; derniere_connexion: string | null };
async function inscritsSansEntrepriseListe(tenants: TenantResume[]): Promise<InscritSansEntreprise[]> {
  try {
    const { data: membres } = await sb.from('tenant_membres').select('user_id');
    const avecEntreprise = new Set<string>((membres || []).map((m: { user_id: string }) => m.user_id));
    const emailsTenants = new Set(tenants.map(t => (t.email || '').toLowerCase()).filter(Boolean));
    const resultat: InscritSansEntreprise[] = [];
    for (let page = 1; page <= 10; page++) {
      const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
      if (error || !data?.users?.length) break;
      for (const u of data.users) {
        const email = (u.email || '').toLowerCase();
        if (!email || avecEntreprise.has(u.id) || emailsTenants.has(email)) continue;
        resultat.push({ email, inscrit: u.created_at, derniere_connexion: u.last_sign_in_at || null });
      }
      if (data.users.length < 200) break;
    }
    return resultat.sort((a, b) => b.inscrit.localeCompare(a.inscrit));
  } catch (e) {
    console.error('Inscrits sans entreprise:', e);
    return [];
  }
}

async function abonnesStripeSansCompte(tenants: TenantResume[]): Promise<AbonneSansCompte[]> {
  try {
    if (!process.env.STRIPE_SECRET_KEY) return [];
    const { default: Stripe } = await import('stripe');
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2026-05-27.dahlia' });
    const abos = await stripe.subscriptions.list({ status: 'all', limit: 100, expand: ['data.customer'] });
    const { data: modules } = await sb.from('modules_actifs').select('stripe_subscription_id').not('stripe_subscription_id', 'is', null);
    const subsConnus = new Set<string>([
      ...tenants.map(x => x.stripe_subscription_id || '').filter(Boolean),
      ...((modules || []) as { stripe_subscription_id: string | null }[]).map(m => m.stripe_subscription_id || '').filter(Boolean),
    ]);
    const clientsConnus = new Set(tenants.map(x => x.stripe_customer_id || '').filter(Boolean));
    const emailsConnus = new Set(tenants.map(x => String(x.email || '').toLowerCase()).filter(Boolean));
    const nomsProduits = new Map<string, string>();
    const resultat: AbonneSansCompte[] = [];
    for (const a of abos.data) {
      if (!['active', 'past_due', 'trialing', 'unpaid'].includes(a.status)) continue;
      const client = typeof a.customer === 'object' && a.customer && !('deleted' in a.customer && a.customer.deleted)
        ? (a.customer as { id: string; name?: string | null; email?: string | null })
        : null;
      const email = String(client?.email || '').toLowerCase();
      if (subsConnus.has(a.id) || (client && clientsConnus.has(client.id)) || (email && emailsConnus.has(email))) continue;
      const item = a.items.data[0];
      const produitBrut = item?.price?.product;
      const produitId = typeof produitBrut === 'string' ? produitBrut : produitBrut?.id;
      if (produitId && !nomsProduits.has(produitId)) {
        try { nomsProduits.set(produitId, (await stripe.products.retrieve(produitId)).name || ''); }
        catch { nomsProduits.set(produitId, ''); }
      }
      const produit = produitId ? nomsProduits.get(produitId) || '' : '';
      if (!/xyra/i.test(produit)) continue;
      resultat.push({
        abonnement: a.id,
        client: client?.name || '',
        email: client?.email || '',
        produit,
        montant: Number(item?.price?.unit_amount || 0) / 100 * Number(item?.quantity || 1),
        statut: a.status,
        depuis: new Date(a.start_date * 1000).toISOString(),
      });
    }
    return resultat;
  } catch (e) {
    console.error('Abonnes Stripe sans compte:', e);
    return [];
  }
}

export async function GET(req: NextRequest) {
  if (!(await estOwner(req))) {
    return NextResponse.json({ error: 'non_autorise' }, { status: 403 });
  }
  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'dashboard';

  if (action === 'dashboard') {
    const { data: tenants } = await sb.from('tenants').select('*').order('created_at', { ascending: false });
    const t = tenants || [];
    // MRR : seulement les clients qui paient (actifs), jamais les essais ni le compte editeur.
    const mrr = t.filter((x: { statut?: string; plan?: string }) => x.statut === 'actif' && x.plan !== 'owner')
      .reduce((a, x: any) => a + Number(x.plan_price || 0), 0);
    const actifs = t.filter((x: any) => x.statut === 'actif').length;
    const essais = t.filter((x: any) => x.statut === 'essai').length;
    const churnes = t.filter((x: any) => x.statut === 'suspendu' || x.statut === 'annulé').length;
    const inactifs = t.filter((x: any) => {
      if (!x.last_login) return false;
      const days = (Date.now() - new Date(x.last_login).getTime()) / (1000 * 60 * 60 * 24);
      return days > 14;
    }).length;
    const commissions = mrr * 0.05;
    const abonnesSansCompte = await abonnesStripeSansCompte(t);
    const inscritsSansEntreprise = await inscritsSansEntrepriseListe(t);
    return NextResponse.json({ tenants: t, mrr, actifs, essais, churnes, inactifs, commissions, arr: mrr * 12, abonnesSansCompte, inscritsSansEntreprise });
  }

  if (action === 'health_scores') {
    const { data: tenants } = await sb.from('tenants').select('id,societe,plan,statut,created_at,last_login,plan_price').order('created_at', { ascending: false });
    const scores = (tenants || []).map((t: any) => {
      let score = 50;
      if (t.plan === 'enterprise') score += 20;
      else if (t.plan === 'business_pro' || t.plan === 'business') score += 10;
      if (t.statut === 'actif') score += 15;
      if (t.last_login) {
        const days = (Date.now() - new Date(t.last_login).getTime()) / (1000 * 60 * 60 * 24);
        if (days < 3) score += 15;
        else if (days < 7) score += 8;
        else if (days > 14) score -= 15;
        else if (days > 30) score -= 25;
      }
      return { ...t, health_score: Math.max(0, Math.min(100, score)) };
    });
    return NextResponse.json({ scores });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}

export async function POST(req: NextRequest) {
  const tenantIdClaude = await getTenantIdFromRequest(req);
  const corps = await req.clone().json().catch(() => ({}));
  if (corps.action !== 'demande_revendeur' && !(await estOwner(req))) {
    return NextResponse.json({ error: 'non_autorise' }, { status: 403 });
  }
  const body = await req.json();
  const { action } = body;

  if (action === 'scoring_churn') {
    const { tenants } = body;
    try {
      const aRisque = (tenants || []).filter((t: any) => t.statut === 'essai' || t.health_score < 40)
        .map((t: any) => `${t.societe} (${t.plan}, score:${t.health_score || '?'})`).join(', ');
      const prompt = `Tu es expert en rétention SaaS. Analyse ces clients à risque de churn et donne 3 actions prioritaires (3 phrases max, français) : ${aRisque || 'Aucun client à risque identifié'}. Sois précis et actionnable.`;
      const analyse = await askClaude(prompt, tenantIdClaude);
      return NextResponse.json({ success: true, analyse });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  if (action === 'generer_upsell') {
    const { societe, plan, metier, taille } = body;
    try {
      const planSuperieur = plan === 'starter' ? 'Business Pro (129€)' : plan === 'business' || plan === 'business_pro' ? 'Enterprise (249€)' : 'Multi-Sociétés (499€)';
      const prompt = `Rédige un email d'upsell court et percutant (5-6 lignes, français, professionnel) pour ${societe} (${metier}, ${taille} employés) actuellement sur le plan ${plan}. Propose-leur le ${planSuperieur} en mettant en avant 2 bénéfices concrets pour leur secteur. Commence par "Bonjour,"`;
      const email = await askClaude(prompt, tenantIdClaude);
      return NextResponse.json({ success: true, email });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  if (action === 'alerte_inactifs') {
    const { inactifs } = body;
    if (!inactifs?.length) return NextResponse.json({ success: true, message: 'Aucun inactif' });
    const noms = inactifs.map((t: any) => t.societe).join(', ');
    await alerterPlateforme('Clients inactifs', `Xyra Alerte inactifs : ${inactifs.length} client(s) sans connexion depuis 14j : ${noms}. Contactez-les pour eviter le churn.`);
    return NextResponse.json({ success: true });
  }

  if (action === 'rapport_mensuel') {
    const { mrr, actifs, essais, churnes, commissions } = body;
    try {
      const prompt = `Génère un rapport mensuel SaaS WhatsApp (5 lignes max, français, emojis) :
MRR : ${mrr}€ | Clients actifs : ${actifs} | En essai : ${essais} | Churns : ${churnes} | Commissions Xyra : ${commissions}€
Commence par "Rapport SaaS Xyra —" et donne 1 insight et 1 priorité.`;
      const message = await askClaude(prompt, tenantIdClaude);
      await alerterPlateforme('Rapport mensuel plateforme', message);
      return NextResponse.json({ success: true });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  if (action === 'provisioner_tenant') {
    const { societe, email, plan, pays, metier } = body;
    const prix = PLAN_PRICES[plan] || 59;
    const { data, error } = await sb.from('tenants').insert({
      societe, email, plan, pays, metier,
      plan_price: prix, statut: 'essai',
      trial_ends_at: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
    }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    {
      await alerterPlateforme('Nouveau client', `Xyra Nouveau client : ${societe} (${metier}, ${pays}) - Plan ${plan} a ${prix}EUR/mois. Essai 14j demarre.`);
    }
    return NextResponse.json({ success: true, tenant: data });
  }

  if (action === 'demande_revendeur') {
    const { plan_revendeur, nom, email, societe, tel, message } = body;
    const ownerTel = process.env.OWNER_WHATSAPP;
    const ownerEmail = process.env.OWNER_EMAIL || 'xyra.solution@gmail.com';

    // WhatsApp
    if (ownerTel) {
      await envoyerWhatsApp(ownerTel, `Xyra NOUVELLE DEMANDE REVENDEUR : ${societe} (${nom}) - Plan ${plan_revendeur}. Email : ${email}. Tel : ${tel||'non renseigne'}. Message : "${(message||'').slice(0,100)}". Repondez rapidement !`);
    }

    // Email via Resend
    try {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Xyra <noreply@xyraio.fr>',
          to: [ownerEmail],
          subject: `🚀 Nouvelle demande revendeur — ${plan_revendeur} — ${societe}`,
          html: `
            <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
              <h2 style="color:#C9A84C">🚀 Nouvelle demande revendeur Xyra</h2>
              <table style="width:100%;border-collapse:collapse">
                <tr><td style="padding:8px 0;color:#666;width:140px">Plan demandé</td><td style="padding:8px 0;font-weight:bold">${plan_revendeur}</td></tr>
                <tr><td style="padding:8px 0;color:#666">Société</td><td style="padding:8px 0;font-weight:bold">${societe}</td></tr>
                <tr><td style="padding:8px 0;color:#666">Contact</td><td style="padding:8px 0">${nom}</td></tr>
                <tr><td style="padding:8px 0;color:#666">Email</td><td style="padding:8px 0"><a href="mailto:${email}">${email}</a></td></tr>
                <tr><td style="padding:8px 0;color:#666">Téléphone</td><td style="padding:8px 0">${tel || '—'}</td></tr>
                <tr><td style="padding:8px 0;color:#666">Message</td><td style="padding:8px 0">${message || '—'}</td></tr>
              </table>
              <div style="margin-top:24px;padding:16px;background:#f9f9f9;border-radius:8px;color:#666;font-size:13px">
                Répondez rapidement — les demandes de revendeurs traitées sous 24h ont un taux de conversion de 3x supérieur.
              </div>
            </div>
          `
        })
      });
    } catch (e) { console.error('Resend error:', e); }

    // Sauvegarder la demande en base
    try { await sb.from('revendeur_demandes').insert({ plan_revendeur, nom, email, societe, tel, message, statut: 'nouveau' }); } catch(e) {}

    return NextResponse.json({ success: true });
  }

  if (action === 'revendeurs') {
    const { data: revs } = await sb.from('revendeurs').select('*').order('created_at', { ascending: false });
    const { data: tousTenants } = await sb.from('tenants').select('id,revendeur_id,statut,created_at');

    const debutMois = new Date(); debutMois.setDate(1); debutMois.setHours(0, 0, 0, 0);

    const detail = (revs || []).map((r: any) => {
      const siens = (tousTenants || []).filter((t: any) => t.revendeur_id === r.id);
      const actifs = siens.filter((t: any) => t.statut === 'actif');
      const essais = siens.filter((t: any) => t.statut === 'essai');
      const nouveaux = siens.filter((t: any) => new Date(t.created_at) >= debutMois);
      const forfait = PLAN_PRIX_LOCAL[r.plan] || 500;
      const aFacturer = forfait + actifs.length * 10;
      return {
        id: r.id, societe: r.societe, marque_nom: r.marque_nom, plan: r.plan,
        pays: r.pays, statut: r.statut, date_debut: r.date_debut,
        total_clients: siens.length, actifs: actifs.length, essais: essais.length,
        nouveaux_ce_mois: nouveaux.length, forfait, a_facturer: aFacturer,
      };
    });

    return NextResponse.json({
      success: true,
      revendeurs: detail,
      total_clients_revendus: (tousTenants || []).filter((t: any) => t.revendeur_id).length,
      total_a_facturer: detail.reduce((a: number, r: any) => a + r.a_facturer, 0),
    });
  }

  if (action === 'commission_deal') {
    const { deal_id, valeur, societe } = body;
    const commission = Math.round(Number(valeur) * 0.05);
    let tenantIdDeal: string | null = null;
    let companyIdDeal: string | null = null;
    if (deal_id) {
      const { data: dealTrouve } = await sb.from('deals').select('tenant_id,company_id').eq('id', deal_id).maybeSingle();
      tenantIdDeal = dealTrouve?.tenant_id || null;
      companyIdDeal = dealTrouve?.company_id || null;
    }
    await sb.from('wallet_transactions').insert({
      type: 'commission_platform', montant: commission, statut: 'confirmé',
      libelle: `Commission Xyra 5% — Deal ${societe}`, created_at: new Date().toISOString(),
      tenant_id: tenantIdDeal, company_id: companyIdDeal,
    });
    return NextResponse.json({ success: true, commission });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}