import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, getTenantIdFromRequest } from '../../../lib/supabaseServer';
import { ouvrirSession } from '../../../lib/enableBanking';
import { synchroniserConnexion } from '../../../lib/banqueSynchro';

// Retour du site de la banque apres l'accord de l'entreprise (Enable Banking renvoie ?code=...&state=...).
// L'etat (aleatoire, a usage unique, 1 heure) relie le retour a la demande faite depuis Xyra, et la
// personne connectee doit etre du meme compte : un lien intercepte ne peut pas brancher un autre compte.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function prevenir(sb: any, tenantId: string, titre: string, message: string) {
  try { await sb.from('notifications').insert({ type: 'info', icon: '🏦', urgence: 'normale', titre, message, lu: false, tenant_id: tenantId }); }
  catch (e) { console.error('banque retour notification', (e as Error)?.message); }
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const vers = (resultat: string) => NextResponse.redirect(new URL(`/mon-espace?banque=${resultat}`, url.origin));
  const etat = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  if (!UUID_RE.test(etat)) return vers('erreur');
  const sb = getAdminClient();
  const { data: cx } = await sb.from('banque_connexions').select('*').eq('etat', etat).maybeSingle();
  if (!cx || cx.statut !== 'en_attente') return vers('erreur');
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId || tenantId !== cx.tenant_id) return vers('reconnecter');
  const maintenant = new Date().toISOString();
  if (Date.now() - new Date(cx.created_at).getTime() > 3600000) {
    await sb.from('banque_connexions').update({ statut: 'erreur', derniere_erreur: 'Demande expirée', updated_at: maintenant }).eq('id', cx.id);
    return vers('expire');
  }
  if (!code) {
    // Refus ou annulation sur le site de la banque
    await sb.from('banque_connexions').update({ statut: 'erreur', derniere_erreur: String(url.searchParams.get('error_description') || url.searchParams.get('error') || 'Accord refusé').slice(0, 300), updated_at: maintenant }).eq('id', cx.id);
    return vers('refuse');
  }
  try {
    const session = await ouvrirSession(code);
    if (!session.sessionId) throw new Error('Session absente');
    // Un seul passage : l'etat n'est plus utilisable ensuite
    const { data: prise } = await sb.from('banque_connexions').update({ statut: 'active', session_id: session.sessionId, valide_jusqu: session.validJusqu || cx.valide_jusqu, updated_at: maintenant }).eq('id', cx.id).eq('statut', 'en_attente').select('*').maybeSingle();
    if (!prise) return vers('erreur');
    for (const c of session.comptes) {
      const { data: existant } = c.iban ? await sb.from('wallet_ibans').select('id,company_id').eq('tenant_id', tenantId).eq('iban', c.iban).limit(1).maybeSingle() : { data: null };
      const valeurs = { connexion_id: cx.id, compte_externe_uid: c.uid, actif: true, updated_at: maintenant };
      if (existant) await sb.from('wallet_ibans').update(valeurs).eq('id', existant.id).eq('tenant_id', tenantId);
      else await sb.from('wallet_ibans').insert({ ...valeurs, tenant_id: tenantId, company_id: cx.company_id, iban: c.iban || `${cx.banque_pays}-${c.uid.slice(0, 8)}`, banque: cx.banque_nom, pays: cx.banque_pays, libelle: c.nom, devise: c.devise, pour: 'Compte bancaire connecté' });
    }
    const r = await synchroniserConnexion(sb, prise);
    await prevenir(sb, tenantId, `Banque connectée : ${cx.banque_nom}`, r.erreur
      ? `${session.comptes.length} compte(s) relié(s). Lecture des mouvements : ${r.erreur}`
      : `${session.comptes.length} compte(s) relié(s), ${r.nouveaux} mouvement(s) lu(s), ${r.auto} pointé(s) par le robot. À voir dans Comptabilité › Banque.`);
    return vers('ok');
  } catch (e) {
    console.error('banque retour', (e as Error)?.message);
    await prevenir(sb, tenantId, `Connexion à ${cx.banque_nom} non aboutie`, 'La banque n’a pas confirmé l’accord. Réessayez depuis Comptabilité › Banque.');
    await sb.from('banque_connexions').update({ statut: 'erreur', derniere_erreur: String((e as Error)?.message || 'Erreur').slice(0, 300), updated_at: maintenant }).eq('id', cx.id);
    return vers('erreur');
  }
}
