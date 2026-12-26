import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { lireDossier, type Sb } from '../../lib/comptaEnregistree';
import { enregistrerFacture, lireAdresseAchats, typeFichier, contenuPieceJointeResend, TYPES_ACHAT_OK } from '../../lib/achatsDepot';

// Reception d'email entrant (Resend "Inbound") pour le module Chat.
// Objectif : quand un client repond par email a un message envoye depuis
// une conversation Xyra, la reponse doit reapparaitre dans le Chat du
// Dashboard -- jusqu'ici seul WhatsApp avait ce chemin retour.
//
// Fonctionnement : chaque email sortant du Chat porte un Reply-To du type
// conv-<conversation_id>@reply.xyraio.fr (voir app/lib/rappels.ts). Resend
// route tout ce sous-domaine vers ce webhook des qu'un email y arrive.
//
// Securite : ce endpoint est anonyme par nature (n'importe qui peut nous
// envoyer un email). La seule garantie que l'appel vient vraiment de
// Resend est la signature Svix (svix-id/svix-timestamp/svix-signature +
// secret whsec_...) -- sans signature valide, on rejette, on ne traite
// jamais le corps de la requete.

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// Retire la citation automatique que les clients mail ajoutent sous une
// reponse ("Le ... a ecrit :", "On ... wrote:", lignes commencant par ">"),
// pour ne garder que le texte reellement tape par la personne. Heuristique
// simple, pas parfaite pour tous les clients mail, mais couvre les cas
// courants (Gmail FR/EN, Outlook, Apple Mail).
function nettoyerReponseEmail(texte: string): string {
  const lignes = texte.split(/\r?\n/);
  const motifsEntete = [
    /^Le\s.+\s(a\s)?(écrit|ecrit)\s*:?\s*$/i,
    /^On\s.+\swrote:?\s*$/i,
    /^-{2,}\s*Message d'origine\s*-{2,}/i,
    /^-{2,}\s*Original Message\s*-{2,}/i,
  ];
  for (let i = 0; i < lignes.length; i++) {
    if (motifsEntete.some(m => m.test(lignes[i].trim()))) {
      return lignes.slice(0, i).join('\n').trim();
    }
  }
  let fin = lignes.length;
  while (fin > 0 && lignes[fin - 1].trim().startsWith('>')) fin--;
  return lignes.slice(0, fin).join('\n').trim();
}

function verifierSignatureSvix(id: string, timestamp: string, corps: string, entete: string, secret: string): boolean {
  if (!secret.startsWith('whsec_')) return false;
  const cleSecrete = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const contenuSigne = `${id}.${timestamp}.${corps}`;
  const attendu = crypto.createHmac('sha256', cleSecrete).update(contenuSigne).digest('base64');
  const attenduBuf = Buffer.from(attendu, 'base64');
  // svix-signature peut contenir plusieurs signatures espacees (rotation de cle) : "v1,xxx v1,yyy"
  const signatures = entete.split(' ').map(s => s.split(',')[1]).filter(Boolean);
  return signatures.some(sig => {
    try {
      const sigBuf = Buffer.from(sig, 'base64');
      return sigBuf.length === attenduBuf.length && crypto.timingSafeEqual(sigBuf, attenduBuf);
    } catch { return false; }
  });
}

function extraireNomEmail(from: string): { nom: string; email: string } {
  // Formats courants Resend : "Jean Dupont <jean@mail.com>" ou juste "jean@mail.com"
  const m = /^(.*)<(.+)>$/.exec(from || '');
  if (m) return { nom: m[1].trim().replace(/^"|"$/g, '') || m[2].trim(), email: m[2].trim() };
  return { nom: (from || '').trim(), email: (from || '').trim() };
}

async function traiterCandidatureEntrante(offreId: string, event: any) {
  const { data: offre } = await sb.from('offres_emploi').select('id,tenant_id,statut,titre').eq('id', offreId).maybeSingle();
  if (!offre) {
    console.error('email-entrant: offre introuvable pour candidature', offreId);
    return NextResponse.json({ success: true, ignore: true });
  }
  if (offre.statut !== 'ouverte') {
    console.error('email-entrant: offre fermee, candidature ignoree', offreId);
    return NextResponse.json({ success: true, ignore: true });
  }

  const { nom, email } = extraireNomEmail(event?.data?.from || '');
  let message = '';
  let cvChemin: string | null = null;
  const emailId = event?.data?.email_id;
  const cleReception = process.env.RESEND_API_KEY_RECEPTION;
  if (emailId && cleReception) {
    try {
      const res = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
        headers: { Authorization: `Bearer ${cleReception}` },
      });
      if (res.ok) {
        const detail = await res.json();
        message = nettoyerReponseEmail((detail.text || '').trim());
        const pieceJointe = (detail.attachments || []).find((a: any) =>
          (a.content_type || '').includes('pdf') || (a.filename || '').toLowerCase().endsWith('.pdf')
        ) || (detail.attachments || [])[0];
        const bytes = pieceJointe ? await contenuPieceJointeResend(emailId, pieceJointe, cleReception, 10 * 1024 * 1024) : null;
        if (bytes && bytes.length) {
          const extension = (pieceJointe.filename || 'cv.pdf').split('.').pop() || 'pdf';
          cvChemin = `${offre.tenant_id}/${offreId}/${Date.now()}-email.${extension}`;
          const { error: errUpload } = await sb.storage.from('candidatures-cv').upload(cvChemin, bytes, {
            contentType: pieceJointe.content_type || 'application/pdf',
          });
          if (errUpload) { console.error('email-entrant: upload CV echoue', errUpload.message); cvChemin = null; }
        }
      } else {
        console.error('email-entrant candidature: Resend a repondu', res.status, await res.text());
      }
    } catch (e: any) {
      console.error('email-entrant candidature: recuperation du corps', e.message);
    }
  }

  const { data: candidature, error } = await sb.from('candidatures').insert({
    tenant_id: offre.tenant_id, offre_id: offreId,
    nom: nom || email || 'Candidat (email)', email: email || null,
    message: message || null, cv_chemin: cvChemin, source: 'email',
  }).select().single();
  if (error) {
    console.error('email-entrant: insertion candidature', error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  try {
    await sb.from('notifications').insert({
      tenant_id: offre.tenant_id, type: 'recrutement', icon: '🧲', urgence: 'normale',
      titre: `Nouvelle candidature : ${offre.titre}`, message: `${nom || email} a postulé par email`,
      action_type: 'candidature', action_id: candidature.id, lu: false, traite: false,
    });
  } catch (e) { /* non bloquant */ }

  return NextResponse.json({ success: true, candidature });
}

// Factures fournisseurs transferees par email : f-...@reply.xyraio.fr (adresse signee, une par societe,
// voir app/lib/achatsDepot.ts). Chaque piece jointe acceptee (PDF, photo, XML) suit le meme circuit que
// le depot dans l'onglet Achats : lecture, controles, decision du robot. Le reste du mail est ignore.
const TAILLE_MAX_ACHAT = 4 * 1024 * 1024;
async function traiterFacturesEntrantes(cible: { tenantId: string; companyId: string | null }, event: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const emailId = event?.data?.email_id;
  const cleReception = process.env.RESEND_API_KEY_RECEPTION;
  const dossier = await lireDossier(sb as unknown as Sb, cible.tenantId, cible.companyId);
  if (!dossier || !emailId || !cleReception) {
    console.error('email-entrant achats: reception impossible', { dossier: !!dossier, emailId: !!emailId, cle: !!cleReception });
    return NextResponse.json({ success: true, ignore: true });
  }
  const res = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, { headers: { Authorization: `Bearer ${cleReception}` } });
  if (!res.ok) {
    console.error('email-entrant achats: lecture du mail impossible', res.status);
    return NextResponse.json({ error: 'lecture_impossible' }, { status: 502 }); // Resend re-essaiera
  }
  const detail = await res.json();
  const emetteur = String(event?.data?.from || detail?.from || '').slice(0, 200);
  const pieces = ((detail.attachments || []) as any[]).slice(0, 10); // eslint-disable-line @typescript-eslint/no-explicit-any
  const bilan = { recues: 0, validees: 0, a_verifier: 0, refusees: [] as string[] };
  for (const pj of pieces) {
    const nom = String(pj.filename || 'facture');
    const type = typeFichier(pj.content_type, nom);
    if (!TYPES_ACHAT_OK.includes(type)) continue; // texte, logos d'autres formats...
    if (Number(pj.size) > TAILLE_MAX_ACHAT) { bilan.refusees.push(`${nom} (trop lourd, 4 Mo maximum)`); continue; }
    const buffer = await contenuPieceJointeResend(emailId, pj, cleReception, TAILLE_MAX_ACHAT);
    if (!buffer || !buffer.length) { bilan.refusees.push(`${nom} (pièce jointe illisible)`); continue; }
    if (type.startsWith('image/') && buffer.length < 15000) continue; // petite image : logo ou signature, pas une facture
    const r = await enregistrerFacture(sb as unknown as Sb, cible.tenantId, dossier, { buffer, type, nom, source: 'email', emetteur });
    if (r.ok) { bilan.recues++; if (r.achat.statut === 'validee') bilan.validees++; else bilan.a_verifier++; }
    else if (r.statut !== 409) bilan.refusees.push(`${nom} (${r.erreur})`);
  }
  if (bilan.recues || bilan.refusees.length) {
    const titre = bilan.recues ? `${bilan.recues} facture${bilan.recues > 1 ? 's' : ''} fournisseur reçue${bilan.recues > 1 ? 's' : ''} par email` : 'Facture reçue par email non lue';
    const texte = [
      bilan.validees ? `${bilan.validees} comptabilisée${bilan.validees > 1 ? 's' : ''} par le robot.` : '',
      bilan.a_verifier ? `${bilan.a_verifier} à vérifier dans Comptabilité > Achats.` : '',
      bilan.refusees.length ? `Non enregistrée : ${bilan.refusees.join(', ')}.` : '',
    ].filter(Boolean).join(' ');
    try { await sb.from('notifications').insert({ type: 'info', icon: '🧾', urgence: 'normale', titre, message: texte, lu: false, tenant_id: cible.tenantId }); }
    catch (e) { console.error('email-entrant achats notification', (e as Error)?.message); }
  }
  return NextResponse.json({ success: true, achats: bilan });
}

export async function POST(req: NextRequest) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const svixId = req.headers.get('svix-id');
  const svixTimestamp = req.headers.get('svix-timestamp');
  const svixSignature = req.headers.get('svix-signature');
  const corps = await req.text();

  if (!secret || !svixId || !svixTimestamp || !svixSignature) {
    return NextResponse.json({ error: 'signature_absente' }, { status: 401 });
  }

  // Fenetre de 5 minutes -- refuse un evenement rejoue trop vieux ou horodate dans le futur.
  const maintenant = Math.floor(Date.now() / 1000);
  const ts = parseInt(svixTimestamp, 10);
  if (!ts || Math.abs(maintenant - ts) > 300) {
    return NextResponse.json({ error: 'horodatage_invalide' }, { status: 401 });
  }

  if (!verifierSignatureSvix(svixId, svixTimestamp, corps, svixSignature, secret)) {
    return NextResponse.json({ error: 'signature_invalide' }, { status: 401 });
  }

  let event: any;
  try { event = JSON.parse(corps); } catch { return NextResponse.json({ error: 'corps_invalide' }, { status: 400 }); }

  if (event?.type !== 'email.received') {
    return NextResponse.json({ success: true, ignore: true });
  }

  const destinataires: string[] = event?.data?.to || [];

  // Candidature par email (pont vers LinkedIn/Indeed/etc.) : chaque offre a
  // une adresse dediee candidature-<offre_id>@reply.xyraio.fr, collee par
  // l'employeur comme contact "postuler par email" sur les plateformes
  // externes -- reutilise le meme domaine entrant deja configure pour le
  // Chat, pas de nouvelle configuration DNS/Resend necessaire.
  for (const dest of destinataires) {
    const cible = lireAdresseAchats(dest);
    if (cible) return traiterFacturesEntrantes(cible, event);
  }

  let offreId: string | null = null;
  for (const dest of destinataires) {
    const m = /candidature-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@reply\.xyraio\.fr/i.exec(dest);
    if (m) { offreId = m[1]; break; }
  }
  if (offreId) {
    return traiterCandidatureEntrante(offreId, event);
  }

  let conversationId: string | null = null;
  for (const dest of destinataires) {
    const m = /conv-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@reply\.xyraio\.fr/i.exec(dest);
    if (m) { conversationId = m[1]; break; }
  }
  if (!conversationId) {
    // Pas une reponse a une conversation Xyra connue -- on ignore proprement
    // (200 pour eviter que Resend ne re-essaie en boucle), on journalise juste.
    console.error('email-entrant: destinataire sans conversation reconnue', destinataires);
    return NextResponse.json({ success: true, ignore: true });
  }

  const { data: conv } = await sb.from('conversations').select('id,tenant_id,contact_nom').eq('id', conversationId).maybeSingle();
  if (!conv) {
    console.error('email-entrant: conversation introuvable', conversationId);
    return NextResponse.json({ success: true, ignore: true });
  }

  // Le webhook ne contient que les metadonnees -- le corps du mail se recupere via l'API.
  // Cle dediee (RESEND_API_KEY_RECEPTION, acces complet) : RESEND_API_KEY
  // (utilisee partout ailleurs pour l'envoi) n'a que les droits d'envoi et
  // ne peut pas lire les emails recus -- confirme par Resend (404
  // "Inbound email not found" avec une cle sending-only).
  let contenu = '';
  const emailId = event?.data?.email_id;
  const cleReception = process.env.RESEND_API_KEY_RECEPTION;
  if (emailId && cleReception) {
    try {
      const res = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
        headers: { Authorization: `Bearer ${cleReception}` },
      });
      if (res.ok) {
        const detail = await res.json();
        contenu = (detail.text || '').trim();
        if (!contenu && detail.html) {
          contenu = String(detail.html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
        contenu = nettoyerReponseEmail(contenu);
      } else {
        console.error('email-entrant: Resend a repondu', res.status, await res.text());
      }
    } catch (e: any) {
      console.error('email-entrant: recuperation du corps', e.message);
    }
  }
  if (!contenu) contenu = `(email sans contenu lisible — sujet : ${event?.data?.subject || 'sans sujet'})`;

  const { data: message, error } = await sb.from('chat_messages').insert({
    conversation_id: conv.id,
    auteur: conv.contact_nom || event?.data?.from || 'Contact',
    contenu,
    moi: false,
    type: 'texte',
    lu: false,
    email_message_id: event?.data?.message_id || null,
  }).select().single();
  if (error) {
    console.error('email-entrant: insertion message', error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await sb.from('conversations').update({ derniere_activite: new Date().toISOString() }).eq('id', conv.id);

  await sb.from('notifications').insert({
    type: 'info', icon: '📧', urgence: 'normale',
    titre: `Réponse email de ${conv.contact_nom || 'un contact'}`,
    message: contenu.slice(0, 140),
    action_type: 'chat', action_id: conv.id, lu: false,
    tenant_id: conv.tenant_id || null,
  });

  return NextResponse.json({ success: true, message });
}
