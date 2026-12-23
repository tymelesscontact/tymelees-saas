// Echanges cabinet / entreprise (etape 2c « Xyra, ton propre comptable ») : demandes de pieces,
// questions et notes internes, un fil de messages par demande (journal complet : qui, quand, quoi),
// fichiers deposes dans le stockage prive « justificatifs », relance recapitulative et demandes
// automatiques de justificatifs. Cote serveur uniquement (cle service).

import { duDossier, UUID_RE, type Sb } from './comptaEnregistree';
import { alerterEntreprise } from './rappels';
import { echapHtml } from './walletValidation';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ligne = Record<string, any>;
export type Auteur = { type: 'cabinet' | 'entreprise' | 'robot'; id?: string | null; email?: string | null };

export const TAILLE_MAX_FICHIER = 4 * 1024 * 1024;
const TYPES_FICHIER = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'];
const JOUR = 86400000;
const noteJustifiee = (nf: Ligne) => !!(nf.justificatif_chemin || String(nf.justificatif || '').trim());
const noteAJustifier = (nf: Ligne) => ['validé', 'remboursé'].includes(String(nf.statut)) && !noteJustifiee(nf);

/** Le robot ferme les demandes de pieces dont la piece est arrivee (pas de « justifie » sans piece). */
export async function fermerPiecesRecues(sb: Sb, tenantId: string, companyId: string | null) {
  const { data: ouvertes } = await duDossier(sb.from('cabinet_demandes').select('id,objet_id').eq('tenant_id', tenantId).eq('type', 'piece').eq('objet_type', 'note_frais').in('statut', ['ouverte', 'repondue']), companyId);
  const ids = (ouvertes || []).map((d: Ligne) => String(d.objet_id)).filter((id: string) => UUID_RE.test(id));
  if (!ids.length) return 0;
  const { data: notes } = await sb.from('notes_frais').select('id,justificatif_chemin,justificatif').eq('tenant_id', tenantId).in('id', ids);
  const recues = new Set((notes || []).filter(noteJustifiee).map((nf: Ligne) => String(nf.id)));
  const aFermer = (ouvertes || []).filter((d: Ligne) => recues.has(String(d.objet_id)));
  const maintenant = new Date().toISOString();
  for (const d of aFermer) {
    await sb.from('cabinet_demandes').update({ statut: 'resolue', resolu_le: maintenant, resolu_par_email: 'Robot Xyra', updated_at: maintenant }).eq('id', d.id);
    await sb.from('cabinet_messages').insert({ demande_id: d.id, tenant_id: tenantId, auteur_type: 'robot', texte: 'Justificatif reçu et rattaché à la note de frais : demande fermée.' });
  }
  return aFermer.length;
}

/** Demandes d'un dossier avec leurs messages. Cote entreprise, les notes internes du cabinet sont exclues. */
export async function demandesDuDossier(sb: Sb, tenantId: string, companyId: string | null, cote: 'cabinet' | 'entreprise') {
  await fermerPiecesRecues(sb, tenantId, companyId);
  let q = duDossier(sb.from('cabinet_demandes').select('*').eq('tenant_id', tenantId), companyId).order('created_at', { ascending: false }).limit(300);
  if (cote === 'entreprise') q = q.eq('visibilite', 'client');
  const { data: demandes } = await q;
  const liste = (demandes || []) as Ligne[];
  if (!liste.length) return [];
  const { data: messages } = await sb.from('cabinet_messages').select('*').eq('tenant_id', tenantId).in('demande_id', liste.map(d => d.id)).order('created_at');
  const parDemande = new Map<string, Ligne[]>();
  for (const m of (messages || []) as Ligne[]) { const l = parDemande.get(String(m.demande_id)) || []; l.push({ id: m.id, auteur_type: m.auteur_type, auteur_email: m.auteur_email, texte: m.texte, fichier_nom: m.fichier_nom, fichier_type: m.fichier_type, fichier: !!m.fichier_chemin, created_at: m.created_at }); parDemande.set(String(m.demande_id), l); }
  return liste.map(d => ({ ...d, messages: parDemande.get(String(d.id)) || [] }) as Ligne);
}

export function resumeDemandes(demandes: Ligne[]) {
  const actives = demandes.filter(d => d.visibilite === 'client' && ['ouverte', 'repondue'].includes(String(d.statut)));
  return { ouvertes: actives.filter(d => d.statut === 'ouverte').length, repondues: actives.filter(d => d.statut === 'repondue').length, total: demandes.length };
}

export async function creerDemande(sb: Sb, x: { tenantId: string; companyId: string | null; accesId?: string | null; cabinetId?: string | null; type: 'piece' | 'question' | 'note'; visibilite: 'client' | 'interne'; objetType?: 'aucun' | 'ecriture' | 'note_frais'; objetId?: string | null; titre: string; texte?: string | null; auteur: Auteur; auto?: boolean }) {
  const { data: d, error } = await sb.from('cabinet_demandes').insert({
    tenant_id: x.tenantId, company_id: x.companyId, acces_id: x.accesId || null, cabinet_id: x.cabinetId || null,
    type: x.type, visibilite: x.type === 'note' ? 'interne' : x.visibilite, objet_type: x.objetType || 'aucun', objet_id: x.objetId || null,
    titre: x.titre.slice(0, 200), auto: !!x.auto, cree_par: x.auteur.id || null, cree_par_email: x.auteur.email || null,
  }).select().single();
  if (error) { if (error.code === '23505') return null; throw error; }
  if (x.texte?.trim()) await sb.from('cabinet_messages').insert({ demande_id: d.id, tenant_id: x.tenantId, auteur_type: x.auteur.type, auteur_id: x.auteur.id || null, auteur_email: x.auteur.email || null, texte: x.texte.trim().slice(0, 4000) });
  return d as Ligne;
}

/** Fichier depose (piece) : stockage prive, sous le dossier de l'entreprise. */
export async function deposerFichier(sb: Sb, tenantId: string, fichier: File) {
  if (fichier.size > TAILLE_MAX_FICHIER) throw Object.assign(new Error('Fichier trop lourd (4 Mo maximum)'), { statut: 400 });
  const type = String(fichier.type || '');
  if (!TYPES_FICHIER.includes(type)) throw Object.assign(new Error('Format accepté : PDF, JPG, PNG, WEBP ou HEIC'), { statut: 400 });
  const nom = (fichier.name || 'piece').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);
  const chemin = `${tenantId}/cabinet/${new Date().getFullYear()}/${Date.now()}_${nom}`;
  const { error } = await sb.storage.from('justificatifs').upload(chemin, Buffer.from(await fichier.arrayBuffer()), { contentType: type, upsert: false });
  if (error) throw error;
  return { chemin, nom: fichier.name || nom, type, taille: fichier.size };
}

/**
 * Message sur une demande. Une piece deposee par l'entreprise sur une demande de justificatif de note
 * de frais est rattachee a la note (si elle n'en a pas) : le controle du robot passe et la demande se ferme.
 */
export async function ajouterMessage(sb: Sb, demande: Ligne, auteur: Auteur, texte: string | null, fichier: { chemin: string; nom: string; type: string; taille: number } | null) {
  const maintenant = new Date().toISOString();
  await sb.from('cabinet_messages').insert({
    demande_id: demande.id, tenant_id: demande.tenant_id, auteur_type: auteur.type, auteur_id: auteur.id || null, auteur_email: auteur.email || null,
    texte: texte?.trim() ? texte.trim().slice(0, 4000) : null,
    fichier_chemin: fichier?.chemin || null, fichier_nom: fichier?.nom || null, fichier_type: fichier?.type || null, fichier_taille: fichier?.taille || null,
  });
  let statut = demande.statut;
  if (auteur.type === 'entreprise' && demande.statut === 'ouverte') statut = 'repondue';
  if (auteur.type === 'cabinet' && demande.statut === 'repondue') statut = 'ouverte';
  if (fichier && auteur.type === 'entreprise' && demande.objet_type === 'note_frais' && UUID_RE.test(String(demande.objet_id))) {
    const { data: nf } = await sb.from('notes_frais').select('id,justificatif_chemin,justificatif').eq('id', demande.objet_id).eq('tenant_id', demande.tenant_id).maybeSingle();
    if (nf && !noteJustifiee(nf)) {
      await sb.from('notes_frais').update({ justificatif_chemin: fichier.chemin, justificatif_nom: fichier.nom, justificatif_type: fichier.type, justificatif_taille: fichier.taille, justificatif_depose_le: maintenant }).eq('id', nf.id).eq('tenant_id', demande.tenant_id);
    }
  }
  await sb.from('cabinet_demandes').update({ statut, updated_at: maintenant }).eq('id', demande.id);
  if (demande.objet_type === 'note_frais') await fermerPiecesRecues(sb, String(demande.tenant_id), demande.company_id || null);
}

/** Lien temporaire (5 min) vers le fichier d'un message, apres controle du dossier. */
export async function lienFichier(sb: Sb, tenantId: string, companyId: string | null, messageId: string, cote: 'cabinet' | 'entreprise') {
  if (!UUID_RE.test(messageId)) return null;
  const { data: m } = await sb.from('cabinet_messages').select('fichier_chemin,demande_id').eq('id', messageId).eq('tenant_id', tenantId).maybeSingle();
  if (!m?.fichier_chemin) return null;
  const { data: d } = await duDossier(sb.from('cabinet_demandes').select('id,visibilite').eq('id', m.demande_id).eq('tenant_id', tenantId), companyId).maybeSingle();
  if (!d || (cote === 'entreprise' && d.visibilite !== 'client')) return null;
  const { data: lien } = await sb.storage.from('justificatifs').createSignedUrl(m.fichier_chemin, 300);
  return lien?.signedUrl || null;
}

/** Demandes de justificatif pour les notes de frais sans piece (toutes, ou plus vieilles que `ageJours`). */
export async function demanderPiecesManquantes(sb: Sb, x: { tenantId: string; companyId: string | null; accesId?: string | null; cabinetId?: string | null; auteur: Auteur; ageJours?: number; auto?: boolean }) {
  const { data: notes } = await duDossier(sb.from('notes_frais').select('id,statut,montant,date,marchand,employe,devise,justificatif_chemin,justificatif').eq('tenant_id', x.tenantId), x.companyId);
  const limite = x.ageJours ? new Date(Date.now() - x.ageJours * JOUR).toISOString().slice(0, 10) : null;
  let creees = 0;
  for (const nf of ((notes || []) as Ligne[]).filter(noteAJustifier).filter(nf => !limite || String(nf.date || '') <= limite)) {
    const titre = `Justificatif de la note de frais ${nf.marchand || ''} du ${String(nf.date || '').split('-').reverse().join('/')} (${Number(nf.montant || 0).toFixed(2)} ${nf.devise || 'EUR'}${nf.employe ? `, ${nf.employe}` : ''})`.replace(/\s+/g, ' ');
    const d = await creerDemande(sb, { tenantId: x.tenantId, companyId: x.companyId, accesId: x.accesId, cabinetId: x.cabinetId, type: 'piece', visibilite: 'client', objetType: 'note_frais', objetId: String(nf.id), titre, texte: 'Merci de déposer le ticket ou la facture de cette dépense.', auteur: x.auteur, auto: x.auto });
    if (d) creees++;
  }
  return creees;
}

/**
 * Relance : un seul message recapitulatif a l'entreprise (cloche + email) pour toutes ses demandes en
 * attente. `force` (bouton du cabinet) : tout de suite, au plus une fois par 24 h ; sinon (tache du
 * matin) le lendemain de la demande, puis chaque semaine.
 */
export async function relancer(sb: Sb, tenantId: string, companyId: string | null, force: boolean) {
  const { data: ouvertes } = await duDossier(sb.from('cabinet_demandes').select('id,titre,created_at,derniere_relance,nb_relances,cabinet_id').eq('tenant_id', tenantId).eq('visibilite', 'client').eq('statut', 'ouverte'), companyId).order('created_at');
  const liste = (ouvertes || []) as Ligne[];
  if (!liste.length) return { envoye: false, nb: 0, raison: 'Aucune demande en attente' };
  const maintenant = Date.now();
  if (force) {
    const derniere = Math.max(...liste.map(d => (d.derniere_relance ? new Date(d.derniere_relance).getTime() : 0)));
    if (maintenant - derniere < JOUR) return { envoye: false, nb: liste.length, raison: 'Déjà relancé il y a moins de 24 h' };
  } else {
    const due = liste.some(d => (!d.derniere_relance && maintenant - new Date(d.created_at).getTime() >= 20 * 3600000) || (d.derniere_relance && maintenant - new Date(d.derniere_relance).getTime() >= 7 * JOUR - 3600000));
    if (!due) return { envoye: false, nb: liste.length, raison: 'Pas encore le moment' };
  }
  const { data: cab } = liste[0].cabinet_id ? await sb.from('cabinets').select('nom').eq('id', liste[0].cabinet_id).maybeSingle() : { data: null };
  const nomCab = String(cab?.nom || 'Votre cabinet');
  const lignes = liste.slice(0, 15).map(d => `- ${d.titre}`).join('\n');
  const texte = `${nomCab} attend ${liste.length} élément(s) de votre part :\n${lignes}${liste.length > 15 ? `\n… et ${liste.length - 15} autre(s)` : ''}\n\nRépondez dans Xyra : Comptabilité > Mon cabinet (déposez la pièce ou écrivez un message).`;
  await alerterEntreprise(tenantId, `${liste.length} demande(s) de votre cabinet`, texte);
  const iso = new Date().toISOString();
  for (const d of liste) await sb.from('cabinet_demandes').update({ nb_relances: Number(d.nb_relances || 0) + 1, derniere_relance: iso }).eq('id', d.id);
  return { envoye: true, nb: liste.length, raison: null };
}

/** Email au cabinet quand l'entreprise repond (a la personne qui a fait la demande). */
export async function prevenirCabinet(demande: Ligne, entreprise: string, texte: string | null, fichier: boolean) {
  const to = String(demande.cree_par_email || '');
  if (!to.includes('@')) return;
  try {
    const { Resend } = await import('resend');
    const resend = new Resend(process.env.RESEND_API_KEY);
    await resend.emails.send({
      from: 'Xyra <notifications@xyraio.fr>', to,
      subject: `${entreprise.replace(/[\r\n]+/g, ' ')} a répondu à votre demande`,
      html: `<div style="font-family:sans-serif;padding:24px;line-height:1.6"><p><strong>${echapHtml(entreprise)}</strong> a répondu à : « ${echapHtml(demande.titre)} ».</p>${texte ? `<p style="border-left:3px solid #C9A84C;padding-left:10px">${echapHtml(texte).slice(0, 1000)}</p>` : ''}${fichier ? '<p>📎 Une pièce est jointe.</p>' : ''}<p>Ouvrez votre espace cabinet Xyra, dossier du client, onglet « Échanges ».</p></div>`,
    });
  } catch { /* la reponse est enregistree ; l'email n'est qu'un avertissement */ }
}

/** Tache du matin : demandes automatiques (option du cabinet) puis relances dues, dossier par dossier. */
export async function relancesDuMatin(sb: Sb) {
  const res = { demandesAuto: 0, relances: 0 };
  const { data: auto } = await sb.from('cabinet_acces').select('id,tenant_id,company_id,cabinet_id').eq('statut', 'active').eq('demandes_auto', true);
  for (const a of (auto || []) as Ligne[]) {
    try { res.demandesAuto += await demanderPiecesManquantes(sb, { tenantId: a.tenant_id, companyId: a.company_id || null, accesId: a.id, cabinetId: a.cabinet_id, auteur: { type: 'robot', email: 'Robot Xyra' }, ageJours: 15, auto: true }); }
    catch (e) { console.error('Demandes auto cabinet', (e as Error)?.message); }
  }
  const { data: ouvertes } = await sb.from('cabinet_demandes').select('tenant_id,company_id').eq('visibilite', 'client').eq('statut', 'ouverte').limit(5000);
  const dossiers = new Map<string, { t: string; c: string | null }>();
  for (const d of (ouvertes || []) as Ligne[]) dossiers.set(`${d.tenant_id}|${d.company_id || ''}`, { t: d.tenant_id, c: d.company_id || null });
  for (const { t, c } of dossiers.values()) {
    try { await fermerPiecesRecues(sb, t, c); if ((await relancer(sb, t, c, false)).envoye) res.relances++; }
    catch (e) { console.error('Relance cabinet', (e as Error)?.message); }
  }
  return res;
}
