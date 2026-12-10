import type { SupabaseClient } from '@supabase/supabase-js';
import { allouerObjectifs } from './walletObjectifs';

// Tenant de l'editeur (Tymeless) : c'est lui qui encaisse les abonnements Xyra.
const TENANT_EDITEUR_DEFAUT = '264153ba-2e0f-404a-9bf9-f3d129a0d56e';

type LigneFacture = { description?: string | null };
export type FactureStripe = {
  id: string;
  number?: string | null;
  amount_paid?: number | null;
  currency?: string | null;
  customer?: string | null;
  customer_email?: string | null;
  customer_name?: string | null;
  subscription?: string | null;
  parent?: { subscription_details?: { subscription?: string | null } | null } | null;
  status_transitions?: { paid_at?: number | null } | null;
  created?: number | null;
  lines?: { data?: LigneFacture[] } | null;
};

export function abonnementDeLaFacture(f: FactureStripe): string | null {
  return f.parent?.subscription_details?.subscription || f.subscription || null;
}

async function tenantEditeur(sb: SupabaseClient): Promise<string> {
  const { data } = await sb.from('tenants').select('id').eq('plan', 'owner').limit(1).maybeSingle();
  return data?.id || TENANT_EDITEUR_DEFAUT;
}

// Enregistre UN paiement d'abonnement Xyra (premier mois ou renouvellement) :
// 1. dans abonnements_paiements (historique des abonnements, rattache au client) ;
// 2. comme entree confirmee dans le Wallet de l'editeur (donc dans son CA et sa tresorerie).
// Idempotent : la reference est l'identifiant de la facture Stripe, un second appel ne fait rien.
// Les factures d'autres applications branchees sur le meme compte Stripe sont ignorees.
export async function enregistrerPaiementAbonnement(sb: SupabaseClient, f: FactureStripe): Promise<'enregistre' | 'deja' | 'ignore'> {
  const montant = Number(f.amount_paid || 0) / 100;
  const abonnementId = abonnementDeLaFacture(f);
  if (!abonnementId || montant <= 0) return 'ignore';

  // Retrouver le client Xyra : par abonnement, puis par client Stripe, puis par email.
  let tenant: { id: string; societe: string | null; email: string | null; plan: string | null; stripe_customer_id: string | null; stripe_subscription_id: string | null } | null = null;
  const colonnes = 'id,societe,email,plan,stripe_customer_id,stripe_subscription_id';
  const parAbo = await sb.from('tenants').select(colonnes).eq('stripe_subscription_id', abonnementId).limit(1).maybeSingle();
  tenant = parAbo.data;
  if (!tenant && f.customer) {
    tenant = (await sb.from('tenants').select(colonnes).eq('stripe_customer_id', f.customer).limit(1).maybeSingle()).data;
  }
  if (!tenant && f.customer_email) {
    tenant = (await sb.from('tenants').select(colonnes).ilike('email', f.customer_email).limit(1).maybeSingle()).data;
  }
  const { data: moduleLie } = await sb.from('modules_actifs').select('id,type_module').eq('stripe_subscription_id', abonnementId).limit(1).maybeSingle();

  const libelleLigne = (f.lines?.data || []).map(l => l.description || '').join(' ');
  const estXyra = /xyra/i.test(libelleLigne) || !!moduleLie || tenant?.stripe_subscription_id === abonnementId;
  if (!estXyra) return 'ignore';

  const datePaiement = new Date(((f.status_transitions?.paid_at || f.created || Date.now() / 1000) as number) * 1000);
  const societe = tenant?.societe || f.customer_name || f.customer_email || 'Client Stripe';
  const quoi = moduleLie ? `Module ${moduleLie.type_module}` : 'Abonnement Xyra';

  const { error: errAbo } = await sb.from('abonnements_paiements').insert({
    tenant_email: tenant?.email || f.customer_email || null,
    societe,
    plan: moduleLie ? `module_${moduleLie.type_module}` : (tenant?.plan || null),
    montant,
    devise: (f.currency || 'eur').toUpperCase(),
    provider: 'stripe',
    reference: f.id,
    created_at: datePaiement.toISOString(),
  });
  if (errAbo) {
    if (errAbo.code === '23505') return 'deja';
    // Sans index unique (base pas encore migree) : on verifie a la main.
    const { data: existe } = await sb.from('abonnements_paiements').select('id').eq('reference', f.id).limit(2);
    if ((existe || []).length > 0) return 'deja';
    throw new Error('abonnements_paiements: ' + errAbo.message);
  }

  // Rattache le client a son abonnement s'il ne l'etait pas encore (forfait uniquement).
  if (tenant && !moduleLie && (!tenant.stripe_subscription_id || !tenant.stripe_customer_id)) {
    await sb.from('tenants').update({
      stripe_subscription_id: tenant.stripe_subscription_id || abonnementId,
      stripe_customer_id: tenant.stripe_customer_id || f.customer || null,
    }).eq('id', tenant.id);
  }

  const editeur = await tenantEditeur(sb);
  const { data: dejaWallet } = await sb.from('wallet_transactions').select('id').eq('stripe_session_id', f.id).maybeSingle();
  if (!dejaWallet) {
    const mois = datePaiement.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });
    const { data: tx } = await sb.from('wallet_transactions').insert({
      type: 'entree',
      libelle: `${quoi} — ${societe} (${mois})`,
      montant,
      devise: (f.currency || 'eur').toUpperCase(),
      methode: 'stripe',
      statut: 'confirmé',
      ref: f.number || f.id,
      tenant_id: editeur,
      stripe_session_id: f.id,
      created_at: datePaiement.toISOString(),
    }).select().single();
    if (tx) {
      try { await allouerObjectifs(sb, editeur, tx.id, montant); }
      catch (e) { console.error('Objectifs (abonnement) error:', e); }
    }
  }
  return 'enregistre';
}
