import crypto from 'crypto';
import { getAdminClient } from './supabaseServer';
import { verifierUrlExterne } from './urlExterne';

// Webhooks sortants (page API) : quand un evenement se produit dans Xyra, on previent
// les adresses que l'entreprise a enregistrees pour cet evenement.
// Signature : en-tete X-Xyra-Signature = HMAC-SHA256(corps JSON, secret du webhook).
// Ne fait jamais echouer l'action d'origine : toute erreur est avalee et journalisee.

export type EvenementWebhook =
  | 'paiement.recu' | 'client.cree' | 'deal.gagne' | 'facture.payee'
  | 'avis.recu' | 'membre.inscrit' | 'essai.expire' | 'abonnement.annule';

type Webhook = { id: string; url: string; secret: string | null; evenements: string[] | null; company_id: string | null };

export async function declencherWebhooks(
  tenantId: string | null | undefined,
  evenement: EvenementWebhook,
  donnees: unknown,
  companyId?: string | null,
): Promise<void> {
  if (!tenantId) return;
  try {
    const sb = getAdminClient();
    const { data } = await sb.from('api_webhooks')
      .select('id,url,secret,evenements,company_id')
      .eq('tenant_id', tenantId).eq('statut', 'actif');
    const cibles = ((data || []) as Webhook[]).filter(w =>
      (w.evenements || []).includes(evenement) &&
      // Un webhook rattache a une societe ne recoit que les evenements de cette societe
      (!w.company_id || !companyId || w.company_id === companyId));
    if (cibles.length === 0) return;

    const corps = JSON.stringify({ event: evenement, created_at: new Date().toISOString(), data: donnees });
    await Promise.allSettled(cibles.map(async w => {
      const debut = Date.now();
      let statut = 0;
      try {
        const urlOk = await verifierUrlExterne(w.url);
        if (!urlOk.ok) { statut = 400; return; }
        const signature = crypto.createHmac('sha256', w.secret || '').update(corps).digest('hex');
        const res = await fetch(w.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Xyra-Event': evenement, 'X-Xyra-Signature': signature },
          body: corps,
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
        statut = res.status;
        if (res.ok) await sb.from('api_webhooks').update({ derniere_livraison: new Date().toISOString() }).eq('id', w.id);
      } catch {
        statut = 599;
      } finally {
        try {
          await sb.from('api_logs').insert({
            tenant_id: tenantId, company_id: companyId || w.company_id || null,
            methode: 'WEBHOOK', endpoint: `${evenement} → ${w.url}`.slice(0, 300),
            statut_code: statut, duree_ms: Date.now() - debut,
          });
        } catch { /* journal non bloquant */ }
      }
    }));
  } catch (e) {
    console.error('Webhooks sortants error:', e);
  }
}
