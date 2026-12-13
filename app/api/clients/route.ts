import { NextRequest, NextResponse } from 'next/server';
import { declencherWebhooks } from '../../lib/webhooksSortants';
import { getTenantIdFromRequest, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { createClient } from '@supabase/supabase-js';
import { envoyerWhatsApp } from '../../lib/whatsapp';
import { echapHtml } from '../../lib/walletValidation';
import { urlRetourInvitation } from '../../lib/invitation';
import { coutEmployeurMembre } from '../../lib/coutEquipe';
import { rattachementValide } from '../../lib/societeGroupe';
import { sommeFactures } from '../../lib/pays';
import { conversionPourFactures } from '../../lib/tauxChange';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);


export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, "clients");
  if (!acces.ok) return acces.reponse;
  const { searchParams } = new URL(req.url);
  const companyId = searchParams.get('company_id');
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ clients: [] });

  // Rentabilite reelle par client : CA encaisse (factures payees) vs cout
  // reel engage (part du cout salarial des employes qui ont travaille pour
  // ce client ce mois-ci, repartie a parts egales entre leurs missions du
  // mois -- pas de suivi horaire fiable disponible pour une repartition plus
  // fine, donc on reste honnete sur cette approximation).
  if (searchParams.get('vue') === 'rentabilite') {
    if (!(await estAutoriseGererEquipe(req, tenantId))) return NextResponse.json({ error: 'reserve_au_proprietaire_ou_admin' }, { status: 403 });
    const moisR = searchParams.get('mois') || new Date().toISOString().slice(0, 7);
    const [{ data: clientsR }, { data: facturesR }, { data: missionsR }, { data: equipeR }] = await Promise.all([
      sb.from('clients').select('id,nom,email').eq('tenant_id', tenantId),
      sb.from('factures').select('client_email,client_nom,montant_ttc,statut,date_emission,created_at,tenant_snapshot').eq('tenant_id', tenantId).eq('statut', 'payée'),
      sb.from('missions').select('client_id,employe_id,statut,date_mission').eq('tenant_id', tenantId).eq('statut', 'termine'),
      sb.from('equipe').select('id,salaire,salaire_brut').eq('tenant_id', tenantId),
    ]);

    const nbMissionsParEmploye: Record<string, number> = {};
    for (const m of missionsR || []) {
      if (String(m.date_mission || '').slice(0, 7) !== moisR) continue;
      nbMissionsParEmploye[m.employe_id] = (nbMissionsParEmploye[m.employe_id] || 0) + 1;
    }
    const coutParEmploye: Record<string, number> = {};
    for (const e of equipeR || []) coutParEmploye[e.id] = coutEmployeurMembre(e);

    const versEurR = await conversionPourFactures(facturesR || []);
    const lignes = (clientsR || []).map((c: any) => {
      const facturesClient = (facturesR || []).filter((f: any) => ((c.email && f.client_email === c.email) || f.client_nom === c.nom) && String(f.date_emission || f.created_at || '').slice(0, 7) === moisR);
      const caEncaisse = sommeFactures(facturesClient, 'montant_ttc', 'EUR', versEurR);
      const missionsClient = (missionsR || []).filter((m: any) => m.client_id === c.id && String(m.date_mission || '').slice(0, 7) === moisR);
      const coutEngage = missionsClient.reduce((a: number, m: any) => {
        const cout = coutParEmploye[m.employe_id] || 0;
        const nb = nbMissionsParEmploye[m.employe_id] || 1;
        return a + cout / nb;
      }, 0);
      const marge = caEncaisse - coutEngage;
      return {
        client_id: c.id, nom: c.nom, nbMissions: missionsClient.length,
        caEncaisse, coutEngage: Math.round(coutEngage), marge: Math.round(marge),
        margePct: coutEngage > 0 ? Math.round((marge / coutEngage) * 1000) / 10 : null,
      };
    }).filter((l: any) => l.nbMissions > 0 || l.caEncaisse > 0);

    return NextResponse.json({ mois: moisR, lignes });
  }
  let clientsQuery = sb.from('clients').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false });
  if (companyId && UUID_RE.test(companyId)) clientsQuery = clientsQuery.or(`company_id.eq.${companyId},company_id.is.null`);
  const { data: clients, error } = await clientsQuery;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const { data: factures } = await sb.from('factures').select('client_email,client_nom,montant_ttc,statut,tenant_snapshot').eq('tenant_id', tenantId);
  const versEur = await conversionPourFactures(factures || []);
  const { data: echanges } = await sb.from('client_echanges').select('*').order('created_at', { ascending: false });

  const enriched = (clients || []).map((c: any) => {
    const facturesClient = (factures || []).filter(
      (f: any) => (c.email && f.client_email === c.email) || f.client_nom === c.nom
    );
    const ca = sommeFactures(facturesClient.filter((f: any) => f.statut === 'payée'), 'montant_ttc', 'EUR', versEur);
    const payees = facturesClient.filter((f: any) => f.statut === 'payée').length;
    const enRetard = facturesClient.filter((f: any) => f.statut === 'en_retard').length;
    const score = Math.max(0, Math.min(100, 50 + payees * 8 - enRetard * 15));
    const echangesClient = (echanges || []).filter((e: any) => e.client_id === c.id);
    return { ...c, ca, score, factures_payees: payees, factures_retard: enRetard, echanges: echangesClient };
  });

  return NextResponse.json({ clients: enriched });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, "clients");
  if (!acces.ok) return acces.reponse;
  const tenantId = await getTenantIdFromRequest(req);
  const body = await req.json();
  const { action } = body;

  if (action === 'creer') {
    if (!tenantId) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });
    const { nom, email, tel, ville, metier, pays } = body;
    if (!nom) return NextResponse.json({ error: 'Nom requis' }, { status: 400 });
    // Multi-Societes : client propre a une societe, ou partage (null = toutes les societes du groupe)
    const rattache = await rattachementValide(sb, tenantId, body.company_id);
    if (!rattache.ok) return NextResponse.json({ error: 'Société invalide' }, { status: 400 });
    const { data, error } = await sb.from('clients').insert({
      nom, email, tel, ville, metier, pays: pays || '🇫🇷', statut: 'actif', vip: false, tenant_id: tenantId, company_id: rattache.valeur,
    }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    try {
      await sb.from('notifications').insert({
        tenant_id: tenantId, type: 'client', icon: '👤', urgence: 'normale',
        titre: `Nouveau client : ${nom}`, message: ville ? `${ville}` : '',
        action_type: 'client', action_id: data.id, lu: false, traite: false,
      });
    } catch (e) { /* non bloquant */ }
    await declencherWebhooks(tenantId, 'client.cree', data, data?.company_id || null);
    return NextResponse.json({ success: true, client: data });
  }

  // Acces a l'espace client (/espace-client) : invitation par email, sur le modele des partenaires.
  // Pas de colonne dediee : le bouton peut servir a renvoyer l'acces.
  if (action === 'inviter_portail') {
    if (!tenantId) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });
    const { id } = body;
    if (!UUID_RE.test(String(id || ''))) return NextResponse.json({ error: 'Client introuvable' }, { status: 404 });
    const { data: c } = await sb.from('clients').select('id,nom,email').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (!c) return NextResponse.json({ error: 'Client introuvable' }, { status: 404 });
    const email = String(c.email || '').trim().toLowerCase();
    if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)) return NextResponse.json({ error: 'Email manquant ou invalide pour ce client' }, { status: 400 });
    const { data: t } = await sb.from('tenants').select('societe').eq('id', tenantId).maybeSingle();
    const societe = echapHtml(t?.societe || 'votre prestataire');
    const nom = echapHtml(c.nom || '');
    const origine = req.nextUrl.origin;

    let lien: string | null = null;
    let compteExistant = false;
    const { data: invite, error: errInvite } = await sb.auth.admin.generateLink({ type: 'invite', email, options: { redirectTo: urlRetourInvitation(origine) } });
    if (errInvite) {
      // Deja un compte Xyra avec cet email : on l'invite simplement a se connecter.
      if (/already|registered|exists/i.test(errInvite.message || '')) compteExistant = true;
      else return NextResponse.json({ error: "Échec de la création de l'accès" }, { status: 500 });
    } else {
      lien = (invite as any)?.properties?.action_link || null;
    }

    const corps = compteExistant
      ? `<p>Bonjour ${nom},</p><p>${societe} vous donne accès à votre espace client Xyra : devis, factures, missions et contrats.</p><p>Vous avez déjà un compte avec cette adresse : <a href="${origine}/login">connectez-vous ici</a>.</p>`
      : `<p>Bonjour ${nom},</p><p>${societe} vous donne accès à votre espace client Xyra : devis, factures, missions et contrats.</p>${lien ? `<p><a href="${lien}">Cliquez ici pour créer votre mot de passe</a>, puis connectez-vous.</p>` : ''}`;
    try {
      const { Resend } = await import('resend');
      const resend = new Resend(process.env.RESEND_API_KEY);
      const { error: errEnvoi } = await resend.emails.send({
        from: 'Xyra <notifications@xyraio.fr>', to: email,
        subject: `Votre espace client ${(t?.societe || 'Xyra').replace(/[\r\n]+/g, ' ')}`,
        html: `<div style="font-family:sans-serif;padding:24px;">${corps}</div>`,
      });
      if (errEnvoi) return NextResponse.json({ error: 'Envoi refusé : ' + errEnvoi.message }, { status: 502 });
    } catch (e: any) {
      return NextResponse.json({ error: 'Envoi impossible' }, { status: 502 });
    }
    return NextResponse.json({ success: true, compteExistant });
  }

  if (action === 'toggle_vip') {
    if (!tenantId) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });
    const { id, vip } = body;
    const { error } = await sb.from('clients').update({ vip, statut: vip ? 'VIP' : 'actif' }).eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'partage') {
    if (!tenantId) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });
    const rattache = await rattachementValide(sb, tenantId, body.company_id);
    if (!rattache.ok || !UUID_RE.test(String(body.id))) return NextResponse.json({ error: 'Société invalide' }, { status: 400 });
    const { error } = await sb.from('clients').update({ company_id: rattache.valeur }).eq('id', body.id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true, company_id: rattache.valeur });
  }

  if (action === 'modifier') {
    if (!tenantId) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });
    const { id, ...fields } = body;
    // Champs techniques jamais modifiables depuis l'ecran (rattachement entreprise/compte)
    // company_id : seulement via l'action 'partage' (verifie que la societe appartient au compte)
    for (const champ of ['action', 'id', 'tenant_id', 'user_id', 'created_at', 'company_id']) delete (fields as any)[champ];
    const { error } = await sb.from('clients').update(fields).eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'supprimer') {
    if (!tenantId) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });
    const { id } = body;
    const { error } = await sb.from('clients').delete().eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'envoyer_whatsapp') {
    const { id, message } = body;
    // Destinataire relu dans la fiche client de l'entreprise (pas de relais vers un numero quelconque).
    const { data: clientWa } = id ? await sb.from('clients').select('tel').eq('id', id).eq('tenant_id', tenantId).maybeSingle() : { data: null };
    if (!clientWa) return NextResponse.json({ error: 'Client introuvable' }, { status: 404 });
    const tel = clientWa.tel;
    if (!tel || !message) return NextResponse.json({ error: 'Téléphone et message requis' }, { status: 400 });
    try {
      const envoi = await envoyerWhatsApp(tel, message, tenantId);
      if (!envoi?.ok) return NextResponse.json({ error: "WhatsApp n'est pas connecté pour le moment — utilisez l'envoi par email" }, { status: 503 });
    } catch (e) {
      return NextResponse.json({ error: 'Échec envoi WhatsApp' }, { status: 500 });
    }
    await sb.from('client_echanges').insert({ client_id: id, type: 'WhatsApp', message, sens: 'envoyé' });
    return NextResponse.json({ success: true });
  }

  if (action === 'envoyer_email') {
    const { id, subject, message } = body;
    const { data: clientMail } = id ? await sb.from('clients').select('email').eq('id', id).eq('tenant_id', tenantId).maybeSingle() : { data: null };
    if (!clientMail) return NextResponse.json({ error: 'Client introuvable' }, { status: 404 });
    const email = clientMail.email;
    if (!email || !message) return NextResponse.json({ error: 'Email et message requis' }, { status: 400 });
    try {
      const { Resend } = await import('resend');
      const resend = new Resend(process.env.RESEND_API_KEY);
      await resend.emails.send({
        from: 'Xyra <notifications@xyraio.fr>',
        to: email,
        subject: subject || 'Message de Xyra',
        html: `<div style="font-family:sans-serif;padding:24px;white-space:pre-line;">${echapHtml(String(message))}</div>`,
      });
    } catch (e) {
      return NextResponse.json({ error: 'Échec envoi email' }, { status: 500 });
    }
    await sb.from('client_echanges').insert({ client_id: id, type: 'Email', message, sens: 'envoyé' });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}