import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { lireDossier, synchroniser, etat, verrouillerPeriode, tout, duDossier, PERIODE_RE, type Sb } from '../../lib/comptaEnregistree';
import { revueDossier, analyserDossier, EMAIL_RE } from '../../lib/cabinet';
import { demandesDuDossier, ajouterMessage, deposerFichier, lienFichier, prevenirCabinet } from '../../lib/echanges';
import { urlRetourInvitation } from '../../lib/invitation';
import { echapHtml } from '../../lib/walletValidation';

// Comptabilite enregistree : logique dans app/lib/comptaEnregistree.ts.
// GET action=etat | sante | ecritures&periode=AAAA-MM | cabinet ; POST action=synchroniser | verrouiller | inviter_cabinet | retirer_cabinet
// (verrouillage et cabinet : proprietaire/Admin). Espace du cabinet : app/api/cabinet.

// Acces du cabinet au dossier (invitation en attente ou cabinet actif)
async function accesCabinet(sb: Sb, tenantId: string, companyId: string | null) {
  const { data } = await duDossier(sb.from('cabinet_acces').select('*').eq('tenant_id', tenantId).in('statut', ['invitee', 'active']), companyId).maybeSingle();
  return data;
}

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const tenantId = acces.tenantId;
  const sb = getAdminClient();
  const { searchParams } = new URL(req.url);
  const dossier = await lireDossier(sb, tenantId, searchParams.get('company_id'));
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  const action = searchParams.get('action') || 'etat';
  try {
    if (action === 'etat') return NextResponse.json(await etat(sb, tenantId, dossier.companyId));
    if (action === 'sante') {
      // Note de sante de la compta (etape 3e) : la meme revue du robot que celle du cabinet, resumee sur 100
      const an = await analyserDossier(sb, tenantId, dossier);
      return NextResponse.json({ sante: an.sante, attendues: an.resumeAttendues, ouverture: an.ouverture ? { debut: an.ouverture.debut, equilibre: an.ouverture.equilibre, valide: an.ouverture.valide } : null });
    }
    if (action === 'ecritures') {
      const periode = searchParams.get('periode') || '';
      if (!PERIODE_RE.test(periode)) return NextResponse.json({ error: 'Periode invalide (AAAA-MM)' }, { status: 400 });
      const ecritures = await tout(() => duDossier(sb.from('ecritures_comptables').select('*, lignes_ecriture(*)').eq('tenant_id', tenantId).eq('periode', periode), dossier.companyId).order('date_ecriture'), 500);
      return NextResponse.json({ ecritures });
    }
    if (action === 'cabinet') {
      // Mon cabinet : invitation, derniere revue du cabinet, et la meme revue du robot que celle du cabinet
      const acces = await accesCabinet(sb, tenantId, dossier.companyId);
      let cabinet = null, derniereRevue = null;
      if (acces?.cabinet_id) {
        const { data: c } = await sb.from('cabinets').select('nom,mode').eq('id', acces.cabinet_id).maybeSingle();
        cabinet = c;
        const { data: v } = await sb.from('cabinet_visites').select('vu_le').eq('acces_id', acces.id).order('vu_le', { ascending: false }).limit(1).maybeSingle();
        derniereRevue = v?.vu_le || null;
      }
      const revue = await revueDossier(sb, tenantId, dossier, null, { mode: cabinet?.mode === 'equipe' ? 'equipe' : 'solo' });
      const { nouveautes: _n, ...sansNouveautes } = revue; // eslint-disable-line @typescript-eslint/no-unused-vars
      return NextResponse.json({
        acces: acces ? { statut: acces.statut, email: acces.email_invite, nom: cabinet?.nom || acces.nom_cabinet_invite || null, mode: cabinet?.mode || null, invite_le: acces.invite_le, accepte_le: acces.accepte_le, derniere_revue: derniereRevue } : null,
        peutGerer: await estAutoriseGererEquipe(req, tenantId),
        ...sansNouveautes,
      });
    }
    if (action === 'demandes_cabinet') {
      // Demandes du cabinet a l'entreprise (jamais les notes internes du cabinet)
      return NextResponse.json({ demandes: await demandesDuDossier(sb, tenantId, dossier.companyId, 'entreprise') });
    }
    if (action === 'fichier_demande') {
      const url = await lienFichier(sb, tenantId, dossier.companyId, searchParams.get('message') || '', 'entreprise');
      return url ? NextResponse.json({ url }) : NextResponse.json({ error: 'Fichier introuvable' }, { status: 404 });
    }
    return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
  } catch (e) {
    console.error('comptabilite GET', e);
    return NextResponse.json({ error: 'Lecture de la comptabilite impossible' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const tenantId = acces.tenantId;
  const sb = getAdminClient();
  // JSON, ou formulaire avec une piece jointe (reponse a une demande du cabinet)
  let body: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  let fichier: File | null = null;
  if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
    const form = await req.formData().catch(() => null);
    for (const [k, v] of form ? form.entries() : []) { if (typeof v === 'string') body[k] = v; else if (k === 'fichier' && v.size) fichier = v; }
  } else body = await req.json().catch(() => ({}));
  const dossier = await lireDossier(sb, tenantId, body.company_id || null);
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });

  try {
    if (body.action === 'synchroniser') {
      const bilan = await synchroniser(sb, tenantId, dossier);
      return NextResponse.json({ success: true, ...bilan, ...(await etat(sb, tenantId, dossier.companyId)) });
    }

    if (body.action === 'repondre_demande') {
      if (!/^[0-9a-f-]{36}$/i.test(String(body.demande_id || ''))) return NextResponse.json({ error: 'Demande introuvable' }, { status: 404 });
      const { data: d } = await duDossier(sb.from('cabinet_demandes').select('*').eq('id', body.demande_id).eq('tenant_id', tenantId).eq('visibilite', 'client'), dossier.companyId).maybeSingle();
      if (!d) return NextResponse.json({ error: 'Demande introuvable' }, { status: 404 });
      if (['resolue', 'annulee'].includes(d.statut)) return NextResponse.json({ error: 'Cette demande est déjà fermée' }, { status: 409 });
      const texte = String(body.texte || '').trim();
      if (!texte && !fichier) return NextResponse.json({ error: 'Écrivez une réponse ou joignez la pièce' }, { status: 400 });
      const { data: authUser } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
      const piece = fichier ? await deposerFichier(sb, tenantId, fichier) : null;
      await ajouterMessage(sb, d, { type: 'entreprise', id: authUser?.user?.id || null, email: authUser?.user?.email || null }, texte || null, piece);
      const { data: t } = await sb.from('tenants').select('societe').eq('id', tenantId).maybeSingle();
      await prevenirCabinet(d, String(t?.societe || 'Votre client'), texte || null, !!piece);
      const { data: apres } = await sb.from('cabinet_demandes').select('statut').eq('id', d.id).maybeSingle();
      return NextResponse.json({ success: true, statut: apres?.statut || 'repondue' });
    }

    if (body.action === 'verrouiller') {
      if (!(await estAutoriseGererEquipe(req, tenantId))) return NextResponse.json({ error: 'Reserve au proprietaire ou a un Admin' }, { status: 403 });
      const { data: authUser } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
      const r = await verrouillerPeriode(sb, tenantId, dossier, String(body.periode || ''), authUser?.user?.id || null);
      if ('erreur' in r) return NextResponse.json({ error: r.erreur, moisAVerrouiller: r.moisAVerrouiller }, { status: r.statut });
      return NextResponse.json({ success: true, ...r });
    }

    if (body.action === 'inviter_cabinet' || body.action === 'retirer_cabinet') {
      if (!(await estAutoriseGererEquipe(req, tenantId))) return NextResponse.json({ error: 'Reserve au proprietaire ou a un Admin' }, { status: 403 });
      const existant = await accesCabinet(sb, tenantId, dossier.companyId);
      if (body.action === 'retirer_cabinet') {
        if (!existant) return NextResponse.json({ error: 'Aucun cabinet sur ce dossier' }, { status: 404 });
        const { error } = await sb.from('cabinet_acces').update({ statut: 'retiree', retire_le: new Date().toISOString() }).eq('id', existant.id).eq('tenant_id', tenantId);
        if (error) throw error;
        return NextResponse.json({ success: true });
      }
      const email = String(body.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return NextResponse.json({ error: 'Email du cabinet invalide' }, { status: 400 });
      const nomCabinet = String(body.nom_cabinet || '').trim().slice(0, 120) || null;
      if (existant && existant.statut === 'active') return NextResponse.json({ error: "Un cabinet a déjà accès à ce dossier : retirez son accès avant d'en inviter un autre" }, { status: 409 });
      if (existant && existant.email_invite !== email) return NextResponse.json({ error: `Une invitation est déjà en attente pour ${existant.email_invite} : annulez-la d'abord` }, { status: 409 });
      const { data: authUser } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
      if (!existant) {
        const { error } = await sb.from('cabinet_acces').insert({ tenant_id: tenantId, company_id: dossier.companyId, email_invite: email, nom_cabinet_invite: nomCabinet, statut: 'invitee', invite_par: authUser?.user?.id || null });
        if (error) {
          if (error.code === '23505') return NextResponse.json({ error: 'Une invitation existe déjà pour ce dossier' }, { status: 409 });
          throw error;
        }
      } else {
        await sb.from('cabinet_acces').update({ invite_le: new Date().toISOString(), ...(nomCabinet ? { nom_cabinet_invite: nomCabinet } : {}) }).eq('id', existant.id);
      }

      // Email d'invitation (compte de connexion cree s'il n'existe pas encore)
      const origine = req.nextUrl.origin;
      let lien: string | null = null, compteExistant = false;
      const { data: invite, error: errInvite } = await sb.auth.admin.generateLink({ type: 'invite', email, options: { redirectTo: urlRetourInvitation(origine) } });
      if (errInvite) {
        if (/already|registered|exists/i.test(errInvite.message || '')) compteExistant = true;
        else return NextResponse.json({ error: "Échec de la création de l'accès du cabinet" }, { status: 500 });
      } else lien = (invite as { properties?: { action_link?: string } })?.properties?.action_link || null;
      const { data: t } = await sb.from('tenants').select('societe').eq('id', tenantId).maybeSingle();
      let nomDossier = t?.societe || 'Votre client';
      if (dossier.companyId) { const { data: soc } = await sb.from('companies').select('nom').eq('id', dossier.companyId).maybeSingle(); if (soc?.nom) nomDossier = soc.nom; }
      const societe = echapHtml(nomDossier);
      const etapes = compteExistant
        ? `<p>Vous avez déjà un compte Xyra avec cette adresse : <a href="${origine}/cabinet">ouvrez votre espace cabinet</a> et acceptez l'invitation.</p>`
        : `${lien ? `<p>1. <a href="${lien}">Cliquez ici pour créer votre mot de passe</a>.</p>` : ''}<p>2. Connectez-vous : vous arrivez dans votre espace cabinet (${origine}/cabinet).</p>`;
      try {
        const { Resend } = await import('resend');
        const resend = new Resend(process.env.RESEND_API_KEY);
        const { error: errEnvoi } = await resend.emails.send({
          from: 'Xyra <notifications@xyraio.fr>', to: email,
          subject: `${nomDossier.replace(/[\r\n]+/g, ' ')} vous donne accès à sa comptabilité sur Xyra`,
          html: `<div style="font-family:sans-serif;padding:24px;line-height:1.6"><p>Bonjour,</p><p><strong>${societe}</strong> vous invite à consulter sa comptabilité sur Xyra, en lecture seule : journal, balance mois par mois, grand livre, FEC avec les justificatifs, et les contrôles déjà faits par le robot Xyra.</p><p>L'espace cabinet est gratuit pour vous.</p>${etapes}</div>`,
        });
        if (errEnvoi) return NextResponse.json({ error: 'Envoi refusé : ' + errEnvoi.message }, { status: 502 });
      } catch {
        return NextResponse.json({ error: "Invitation enregistrée, mais l'email n'a pas pu partir : réessayez" }, { status: 502 });
      }
      return NextResponse.json({ success: true, compteExistant, renvoi: !!existant });
    }

    return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
  } catch (e) {
    const err = e as { statut?: number; message?: string };
    if (err?.statut === 400) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('comptabilite POST', e);
    return NextResponse.json({ error: "Enregistrement de la comptabilite impossible" }, { status: 500 });
  }
}
