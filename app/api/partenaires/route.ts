import { NextRequest, NextResponse } from 'next/server';
import { getTenantIdFromRequest, verifierAccesModule } from '../../lib/supabaseServer';
import { createClient } from '@supabase/supabase-js';
import PDFDocument from 'pdfkit';
import { envoyerWhatsApp } from '../../lib/whatsapp';
import { urlRetourInvitation } from '../../lib/invitation';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { calculerSolde } from '../../lib/walletSolde';
import { conversionPourDevises, lignesWalletEnEur } from '../../lib/tauxChange';
import { echapHtml } from '../../lib/walletValidation';
const UUID_RE =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Client normal (lectures/écritures courantes)
const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// Client admin (clé service_role) — uniquement pour créer/inviter de vrais comptes
// de connexion partenaire. Nécessite la variable d'env SUPABASE_SERVICE_ROLE_KEY.
const sbAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);


async function sendEmail(to: string, subject: string, html: string) {
  const { Resend } = await import('resend');
  const resend = new Resend(process.env.RESEND_API_KEY);
  return resend.emails.send({ from: 'Xyra <notifications@xyraio.fr>', to, subject, html });
}

// Tente de créer un vrai compte de connexion (espace partenaire) pour cet email.
// Retourne l'id utilisateur + le lien d'activation, ou null si ça échoue (non bloquant).
async function creerAccesPortail(email: string, origine?: string): Promise<{ userId: string | null; inviteLink: string | null }> {
  try {
    const { data, error } = await sbAdmin.auth.admin.generateLink({ type: 'invite', email, options: { redirectTo: urlRetourInvitation(origine) } });
    if (error || !data?.user) return { userId: null, inviteLink: null };
    return { userId: data.user.id, inviteLink: (data as any)?.properties?.action_link || null };
  } catch (e) {
    return { userId: null, inviteLink: null };
  }
}

function genererPdfContrat(p: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(20).text('Contrat de partenariat — Apporteur d\'affaires', { align: 'center' });
    doc.moveDown(1.5);
    doc.fontSize(11).text(`Entre Tymeless (ci-après "Xyra"), représentée par Curtiss — Fondateur Tymeless,`);
    doc.text(`et ${p.nom}${p.adresse ? ', domicilié(e) ' + p.adresse : ''} (ci-après "le Partenaire"),`);
    doc.moveDown(1);
    doc.fontSize(13).text('Conditions du partenariat', { underline: true });
    doc.moveDown(0.5);
    doc.fontSize(11).text(`Rôle : ${p.role || 'Apporteur d\'affaires'}`);
    doc.text(`Taux de commission : ${p.commission}%`);
    doc.text(`Date d'entrée en vigueur : ${new Date(p.created_at).toLocaleDateString('fr')}`);
    doc.text(`Durée : indéterminée, résiliable avec préavis de 30 jours`);
    doc.moveDown(1);
    doc.fontSize(13).text('Clauses standards', { underline: true });
    doc.moveDown(0.5);
    const clauses = [
      'Commission versée sous 30 jours après encaissement effectif du client.',
      'Taux de commission fixé contractuellement ci-dessus, révisable annuellement par accord des deux parties.',
      'Un lead est valide si le prospect n\'était pas déjà connu de Xyra depuis plus de 6 mois.',
      'La commission n\'est due que si le contrat est signé ET le paiement encaissé par Xyra.',
      'Résiliation possible par l\'une ou l\'autre des parties avec un préavis écrit de 30 jours.',
    ];
    clauses.forEach((c) => doc.fontSize(10).text(`• ${c}`, { indent: 10 }));
    doc.moveDown(2);
    doc.fontSize(11).text('Fait électroniquement.');
    doc.moveDown(1.5);
    doc.text('Pour Xyra : Curtiss — Fondateur Tymeless');
    doc.moveDown(1);
    doc.text(`Pour le Partenaire : ${p.nom}`);
    doc.end();
  });
}

type TxCommission = { partenaire_id?: string | null; destinataire_nom?: string | null; statut?: string; montant?: number | string | null; devise?: string | null };

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, "partenaires");
  if (!acces.ok) return acces.reponse;
  const { searchParams } = new URL(req.url);
  const companyId = searchParams.get('company_id');
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ partenaires: [] });
  let partsQuery = sb.from('partenaires').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false });
  if (companyId && UUID_RE.test(companyId)) partsQuery = partsQuery.or(`company_id.eq.${companyId},company_id.is.null`);
  const { data: parts, error } = await partsQuery;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Ces 3 tables n'ont pas de tenant_id : on ne lit QUE les lignes des partenaires de ce compte
  // (id du partenaire, ou id de son compte portail pour les leads deposes depuis l'espace partenaire).
  const listeParts = (parts || []) as { id: string; user_id?: string | null }[];
  const idsParts = listeParts.map((p) => p.id);
  const idsLeads = [...new Set([...idsParts, ...listeParts.map((p) => p.user_id).filter((u): u is string => !!u)])];
  const vide: { data: Record<string, unknown>[] } = { data: [] };
  const { data: leads } = idsLeads.length ? await sb.from('leads_partenaires').select('*').in('partenaire_id', idsLeads).order('created_at', { ascending: false }) : vide;
  const { data: docs } = idsParts.length ? await sb.from('partner_documents').select('*').in('partenaire_id', idsParts).order('created_at', { ascending: false }) : vide;
  const { data: msgs } = idsParts.length ? await sb.from('partner_messages').select('*').in('partenaire_id', idsParts).order('created_at', { ascending: true }) : vide;
  const { data: commTxBrut } = await sb.from('wallet_transactions').select('*').eq('type', 'commission').eq('tenant_id', tenantId);
  // Commissions comparees a des montants en euros : chaque ligne ramenee en euros depuis sa devise
  const commTx = lignesWalletEnEur((commTxBrut || []) as TxCommission[], await conversionPourDevises((commTxBrut || []).map((t: { devise?: string | null }) => t.devise)));

  const enriched = (parts || []).map((p: any) => {
    // un lead peut avoir été déposé via le dashboard interne (partenaire_id = p.id)
    // ou via l'espace partenaire lui-même (partenaire_id = p.user_id) — on accepte les deux.
    const pLeads = (leads || []).filter((l: any) => l.partenaire_id === p.id || (p.user_id && l.partenaire_id === p.user_id));
    const pDocs = (docs || []).filter((d: any) => d.partenaire_id === p.id);
    const pMsgs = (msgs || []).filter((m: any) => m.partenaire_id === p.id);
    // Rattachement par ID reel (partenaire_id), pas par nom : un nom corrige plus tard (faute de
    // frappe, changement de raison sociale) ne doit jamais faire perdre le lien avec ce qui a deja
    // ete paye. Repli sur le nom uniquement pour d'anciennes lignes jamais rattachees (avant migration).
    const pTx = (commTx || []).filter((t: any) => t.partenaire_id ? t.partenaire_id === p.id : t.destinataire_nom === p.nom);

    const leadsMapped = pLeads.map((l: any) => ({
      id: l.id, nom: l.nom, statut: l.statut, ca: Number(l.ca_estime || 0),
      date: l.created_at ? new Date(l.created_at).toLocaleDateString('fr') : '',
      // L'ecran lit created_at (date du tableau, alerte « sans mise a jour depuis 7 jours ») : il manquait -> « Invalid Date »
      created_at: l.created_at || null,
    }));

    const ca = leadsMapped.filter((l: any) => l.statut === 'gagné').reduce((a: number, l: any) => a + l.ca, 0);
    const contrats = leadsMapped.filter((l: any) => l.statut === 'gagné').length;
    const commissionTheorique = Math.round(ca * (Number(p.commission) || 0) / 100);
    const commissionEnregistree = pTx.reduce((a: number, t: any) => a + Number(t.montant || 0), 0);
    const dues = Math.max(0, commissionTheorique - commissionEnregistree);
    const paye = pTx.filter((t: any) => t.statut === 'viré').reduce((a: number, t: any) => a + Number(t.montant || 0), 0);
    // Deja enregistre dans le Wallet mais pas encore vire : la somme exacte a donner au partenaire.
    const aVirer = (pTx as TxCommission[]).filter((t) => t.statut === 'à_virer').reduce((a, t) => a + Number(t.montant || 0), 0);

    return {
      ...p,
      comm: p.commission, // alias de compatibilité pour le dashboard interne
      ca, contrats, leads: leadsMapped, docs: pDocs, msgs: pMsgs, dues, aVirer, paye, commissionTheorique,
      accesPortail: !!p.user_id,
    };
  });

  return NextResponse.json({ partenaires: enriched });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, "partenaires");
  if (!acces.ok) return acces.reponse;
  const body = await req.json();
  const { action } = body;
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });

  if (action === 'creer') {
    const { nom, role, comm, email, tel, adresse, rib } = body;
    if (!nom || !email) return NextResponse.json({ error: 'Nom et email requis' }, { status: 400 });

    const { userId, inviteLink } = await creerAccesPortail(email, req.nextUrl.origin);

    const insertPayload: any = {
      nom, role: role || "Apporteur d'affaires", commission: Number(comm) || 15, email, tel, adresse, rib,
      user_id: userId, tenant_id: tenantId,
    };
    if (userId) insertPayload.id = userId; // aligne l'id du partenaire sur son compte de connexion

    const { data, error } = await sb.from('partenaires').insert(insertPayload).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    await sb.from('partner_documents').insert({ partenaire_id: data.id, nom: 'Contrat de partenariat', type: 'Contrat', statut: 'envoyé' });

    try {
      const accesHtml = inviteLink
        ? `<p>Votre espace partenaire est prêt : <a href="${inviteLink}">cliquez ici pour créer votre mot de passe et vous connecter</a>.</p>`
        : `<p>Votre accès à l'espace partenaire vous sera envoyé séparément.</p>`;
      await sendEmail(email, 'Bienvenue chez Xyra — Votre partenariat', `<div style="font-family:sans-serif;padding:24px;"><p>Bonjour ${nom},</p><p>Bienvenue dans le réseau partenaires Xyra ! Votre taux de commission est fixé à <strong>${comm || 15}%</strong>.</p>${accesHtml}</div>`);
      if (tel) await envoyerWhatsApp(tel, `Bonjour ${nom}, bienvenue chez Xyra ! Votre partenariat est actif avec un taux de commission de ${comm || 15}%. 🤝${inviteLink ? ' Vérifiez vos emails pour activer votre espace partenaire.' : ''}`, tenantId);
    } catch (e) { /* l'enregistrement réussit même si l'envoi échoue */ }

    return NextResponse.json({ success: true, partenaire: data, accesCree: !!userId });
  }

  // Pour les partenaires créés avant cette mise à jour, sans compte de connexion encore lié.
  if (action === 'inviter_portail') {
    const { id } = body;
    const { data: p, error: errP } = await sb.from('partenaires').select('*').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (errP || !p) return NextResponse.json({ error: 'Partenaire introuvable' }, { status: 404 });
    if (p.user_id) return NextResponse.json({ error: 'Ce partenaire a déjà un accès portail' }, { status: 400 });
    if (!p.email) return NextResponse.json({ error: 'Email manquant pour ce partenaire' }, { status: 400 });

    const { userId, inviteLink } = await creerAccesPortail(p.email, req.nextUrl.origin);
    if (!userId) return NextResponse.json({ error: 'Échec de la création du compte (vérifie SUPABASE_SERVICE_ROLE_KEY)' }, { status: 500 });

    await sb.from('partenaires').update({ user_id: userId }).eq('id', id).eq('tenant_id', tenantId);

    try {
      const accesHtml = inviteLink ? `<p><a href="${inviteLink}">Cliquez ici pour créer votre mot de passe et vous connecter</a>.</p>` : '';
      await sendEmail(p.email, 'Votre espace partenaire Xyra est prêt', `<div style="font-family:sans-serif;padding:24px;"><p>Bonjour ${p.nom},</p><p>Votre espace partenaire est maintenant prêt.</p>${accesHtml}</div>`);
      if (p.tel) await envoyerWhatsApp(p.tel, `Bonjour ${p.nom}, votre espace partenaire Xyra est prêt ! Vérifiez vos emails pour vous connecter. 🤝`, tenantId);
    } catch (e) { /* non bloquant */ }

    return NextResponse.json({ success: true });
  }

  if (action === 'modifier') {
    const { id, ...fields } = body;
    // Champs techniques jamais modifiables depuis l'ecran (rattachement entreprise/compte)
    for (const champ of ['action', 'id', 'tenant_id', 'user_id', 'created_at']) delete (fields as any)[champ];
    const { error } = await sb.from('partenaires').update(fields).eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'supprimer') {
    const { id } = body;
    const { error } = await sb.from('partenaires').delete().eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'ajouter_lead') {
    const { partenaire_id, nom, statut, ca } = body;
    if (!partenaire_id || !nom) return NextResponse.json({ error: 'Champs manquants' }, { status: 400 });
    const { data: p } = await sb.from('partenaires').select('nom,commission').eq('id', partenaire_id).eq('tenant_id', tenantId).maybeSingle();
    if (!p) return NextResponse.json({ error: 'Partenaire introuvable' }, { status: 404 });
    const caNum = Number(ca) || 0;
    const commission = Math.round(caNum * (Number(p?.commission) || 0) / 100);
    const { data, error } = await sb.from('leads_partenaires').insert({
      // nom_entreprise : colonne obligatoire (heritee d'un ancien schema), jamais remplie ici avant ce
      // correctif -- chaque tentative d'ajout de lead echouait silencieusement (500) depuis toujours.
      partenaire_id, nom_partenaire: p?.nom || '', nom, nom_entreprise: nom, statut: statut || 'en cours', ca_estime: caNum, commission,
    }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true, lead: data });
  }

  if (action === 'modifier_lead') {
    const { id, ...fields } = body;
    // Un lead ne change jamais de partenaire ni de proprietaire depuis l'ecran
    for (const champ of ['action', 'id', 'tenant_id', 'user_id', 'created_at', 'partenaire_id']) delete (fields as any)[champ];
    const { data: leadActuel } = await sb.from('leads_partenaires').select('partenaire_id').eq('id', id).maybeSingle();
    if (!leadActuel) return NextResponse.json({ error: 'Lead introuvable' }, { status: 404 });
    const { data: pVerif } = await sb.from('partenaires').select('id').eq('id', leadActuel.partenaire_id).eq('tenant_id', tenantId).maybeSingle();
    if (!pVerif) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { error } = await sb.from('leads_partenaires').update(fields).eq('id', id).eq('partenaire_id', leadActuel.partenaire_id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'ajouter_document') {
    const { partenaire_id, nom, type, statut } = body;
    if (!partenaire_id || !nom) return NextResponse.json({ error: 'Champs manquants' }, { status: 400 });
    const { data: pVerifDoc } = await sb.from('partenaires').select('id').eq('id', partenaire_id).eq('tenant_id', tenantId).maybeSingle();
    if (!pVerifDoc) return NextResponse.json({ error: 'Partenaire introuvable' }, { status: 404 });
    const { data, error } = await sb.from('partner_documents').insert({ partenaire_id, nom, type, statut: statut || 'valide' }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true, document: data });
  }

  if (action === 'payer_commission') {
    // Comme app/api/wallet/route.ts (action "payer") : payer une commission cree une vraie sortie
    // d'argent qui reduit tout de suite le solde affiche -- reserve au proprietaire/Admin, jamais a
    // n'importe quel salarie ayant simplement acces a l'ecran Partenaires.
    if (!(await estAutoriseGererEquipe(req, tenantId))) {
      return NextResponse.json({ error: 'Reserve au proprietaire ou a un Admin' }, { status: 403 });
    }

    const { id } = body;
    const { data: p, error: errP } = await sb.from('partenaires').select('*').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (errP || !p) return NextResponse.json({ error: 'Partenaire introuvable' }, { status: 404 });

    // Seulement les leads de CE partenaire (la table n'a pas de tenant_id).
    const { data: pLeads } = await sb.from('leads_partenaires').select('*').in('partenaire_id', [p.id, p.user_id].filter(Boolean));
    // Rattachement par ID reel : voir le meme choix dans le GET ci-dessus. Filtre fait ici en JS,
    // jamais en inserant le nom du partenaire dans un filtre PostgREST (virgule, parenthese...).
    const { data: txTenantBrut } = await sb.from('wallet_transactions').select('*').eq('type', 'commission').eq('tenant_id', tenantId);
    // Commission due en euros (le paiement cree plus bas est en EUR) : lignes ramenees en euros
    const txTenant = lignesWalletEnEur((txTenantBrut || []) as TxCommission[], await conversionPourDevises((txTenantBrut || []).map((t: { devise?: string | null }) => t.devise)));
    const commTx = txTenant.filter((t) => t.partenaire_id ? t.partenaire_id === p.id : t.destinataire_nom === p.nom);

    const ca = (pLeads || []).filter((l: any) => l.statut === 'gagné').reduce((a: number, l: any) => a + Number(l.ca_estime || 0), 0);
    const commissionTheorique = Math.round(ca * (Number(p.commission) || 0) / 100);
    const commissionEnregistree = (commTx || []).reduce((a: number, t: any) => a + Number(t.montant || 0), 0);
    const dues = Math.max(0, commissionTheorique - commissionEnregistree);

    if (dues <= 0) return NextResponse.json({ error: 'Aucune commission due pour ce partenaire' }, { status: 400 });

    // Meme garde-fou que le Wallet : jamais payer plus que ce qui est reellement disponible.
    const soldeDisponible = await calculerSolde(sb, tenantId, null);
    if (dues > soldeDisponible) {
      return NextResponse.json({
        error: `Solde insuffisant : ${soldeDisponible.toFixed(2)} disponible(s) pour ${dues.toFixed(2)} de commission due`,
        code: 'solde_insuffisant', disponible: soldeDisponible, montant: dues, manque: dues - soldeDisponible,
      }, { status: 400 });
    }

    const { data: tx, error: errTx } = await sb.from('wallet_transactions').insert({
      type: 'commission',
      libelle: `Commission ${p.nom}`,
      montant: dues,
      devise: 'EUR',
      methode: 'sepa',
      statut: 'à_virer',
      ref: `COMM-${Date.now()}`,
      destinataire_nom: p.nom,
      destinataire_iban: p.rib || null,
      destinataire_email: p.email || null,
      destinataire_tel: p.tel || null,
      tenant_id: tenantId,
      partenaire_id: p.id,
    }).select().single();

    if (errTx) return NextResponse.json({ error: errTx.message }, { status: 500 });
    return NextResponse.json({ success: true, transaction: tx, montant: dues });
  }

  if (action === 'envoyer_message') {
    const { partenaire_id, message, tel, moi } = body;
    if (!partenaire_id || !message) return NextResponse.json({ error: 'Champs manquants' }, { status: 400 });
    const { data: pVerifMsg } = await sb.from('partenaires').select('id').eq('id', partenaire_id).eq('tenant_id', tenantId).maybeSingle();
    if (!pVerifMsg) return NextResponse.json({ error: 'Partenaire introuvable' }, { status: 404 });
    const estMoi = moi !== false;
    const { data, error } = await sb.from('partner_messages').insert({ partenaire_id, message, moi: estMoi }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    let whatsappEnvoye = false;
    if (estMoi && tel) {
      try { const envoi = await envoyerWhatsApp(tel, message, tenantId); whatsappEnvoye = !!envoi?.ok; } catch (e) { /* message gardé en interne même si l'envoi échoue */ }
    }
    return NextResponse.json({ success: true, message: data, whatsappEnvoye });
  }

  if (action === 'generer_contrat_pdf') {
    const { id } = body;
    const { data: p, error } = await sb.from('partenaires').select('*').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (error || !p) return NextResponse.json({ error: 'Partenaire introuvable' }, { status: 404 });
    const pdfBuffer = await genererPdfContrat(p);
    return NextResponse.json({ success: true, pdfBase64: pdfBuffer.toString('base64'), filename: `Contrat_${p.nom.replace(/\s/g, '_')}.pdf` });
  }

  if (action === 'envoyer_email') {
    const { subject, message, partenaire_id } = body;
    // Destinataire relu dans la fiche partenaire de l'entreprise (pas de relais vers un email quelconque).
    const { data: partMail } = partenaire_id ? await sb.from('partenaires').select('email').eq('id', partenaire_id).eq('tenant_id', tenantId).maybeSingle() : { data: null };
    if (!partMail) return NextResponse.json({ error: 'Partenaire introuvable' }, { status: 404 });
    const email = partMail.email;
    if (!email || !message) return NextResponse.json({ error: 'Email et message requis' }, { status: 400 });
    try {
      await sendEmail(email, subject || 'Message de Xyra', `<div style="font-family:sans-serif;padding:24px;white-space:pre-line;">${echapHtml(String(message))}</div>`);
    } catch (e) {
      return NextResponse.json({ error: 'Échec envoi email' }, { status: 500 });
    }
    if (partenaire_id) await sb.from('partner_messages').insert({ partenaire_id, message: `[Email] ${subject || ''} — ${message}`, moi: true });
    return NextResponse.json({ success: true });
  }

  if (action === 'analyse_ia') {
    const { partenaire } = body;
    if (!partenaire) return NextResponse.json({ error: 'Données partenaire manquantes' }, { status: 400 });
    try {
      const prompt = `Tu es un analyste commercial pour Xyra, une plateforme SaaS B2B. Voici les données réelles d'un partenaire apporteur d'affaires :
Nom : ${partenaire.nom}
Rôle : ${partenaire.role}
Taux de commission : ${partenaire.comm}%
CA apporté (leads gagnés) : ${partenaire.ca}€
Nombre de leads soumis : ${partenaire.leads?.length || 0}
Leads gagnés : ${partenaire.leads?.filter((l: any) => l.statut === 'gagné').length || 0}
Leads en cours : ${partenaire.leads?.filter((l: any) => l.statut === 'en cours' || l.statut === 'proposition').length || 0}
Commission due non réglée : ${partenaire.dues}€
Commission déjà versée : ${partenaire.paye}€

Rédige une analyse courte et concrète (4-6 phrases) en français, avec une recommandation business actionnable pour ce partenaire spécifique. Pas de formules génériques, base-toi sur les chiffres fournis.`;

      const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY!,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: 400,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      const claudeData = await claudeRes.json();
      const analyse = claudeData.content?.[0]?.text || "Analyse indisponible pour le moment.";
      return NextResponse.json({ success: true, analyse });
    } catch (e) {
      return NextResponse.json({ error: 'Échec de la génération IA' }, { status: 500 });
    }
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}