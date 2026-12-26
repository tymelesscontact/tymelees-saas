// Enregistrement d'une facture fournisseur recue (serveur uniquement), commun au depot dans l'ecran
// (/api/achats) et a la reception par email (/api/email-entrant) : meme lecture, memes controles,
// meme decision du robot.
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import sharp from 'sharp';
import { getAnthropicKey } from './anthropicKey';
import { duDossier, UUID_RE, type Sb, type Dossier } from './comptaEnregistree';
import { cleFournisseur, compteDeCategorie, natureDeCategorie, controlesAchat, decisionAchat, type FactureAchat, type LectureFacture, type RegleFournisseur } from './achats';
import { lectureElectronique, lectureIA } from './achatsLecture';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
export const TYPES_ACHAT_OK = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/xml', 'text/xml'];
export const BASE_A_METTRE_A_JOUR = 'La base doit être mise à jour (script SQL des factures fournisseurs) avant d’utiliser les achats.';
export const tableAbsente = (e: { code?: string; message?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === '42703' || /factures_achat|regles_fournisseurs|facture_achat_id/.test(String(e.message || '')));
const jour = () => new Date().toISOString().slice(0, 10);

/** Type reconnu d'un fichier (le type annonce, sinon l'extension). */
export function typeFichier(type: string | null | undefined, nom: string | null | undefined): string {
  const t = String(type || '').toLowerCase().split(';')[0].trim();
  if (TYPES_ACHAT_OK.includes(t)) return t;
  const ext = String(nom || '').toLowerCase().split('.').pop();
  const parExt: Record<string, string> = { pdf: 'application/pdf', xml: 'application/xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
  return (!t || t === 'application/octet-stream') && ext && parExt[ext] ? parExt[ext] : t;
}

export async function regleDe(sb: Sb, tenantId: string, companyId: string | null, cle: string): Promise<RegleFournisseur | null> {
  if (!cle) return null;
  const { data } = await duDossier(sb.from('regles_fournisseurs').select('*').eq('tenant_id', tenantId).eq('fournisseur_cle', cle), companyId).maybeSingle();
  return (data as RegleFournisseur) || null;
}

export async function memesFournisseur(sb: Sb, tenantId: string, companyId: string | null, cle: string): Promise<FactureAchat[]> {
  if (!cle) return [];
  const { data } = await duDossier(sb.from('factures_achat').select('id,fournisseur_cle,numero,date_facture,montant_ttc,statut').eq('tenant_id', tenantId).eq('fournisseur_cle', cle), companyId).limit(500);
  return (data || []) as FactureAchat[];
}

export type ResultatDepot = { ok: true; achat: Ligne } | { ok: false; statut: number; erreur: string; doublon?: string };

/** Lit, controle et enregistre une facture fournisseur. Le fichier est garde dans le stockage prive. */
export async function enregistrerFacture(sb: Sb, tenantId: string, dossier: Dossier, f: { buffer: Buffer; type: string; nom: string; source: 'depot' | 'email'; userId?: string | null; emetteur?: string | null }): Promise<ResultatDepot> {
  const { buffer, type } = f;
  const empreinte = createHash('sha256').update(buffer).digest('hex');
  const { data: deja, error: errDeja } = await sb.from('factures_achat').select('id,numero,fournisseur_nom,created_at').eq('tenant_id', tenantId).eq('empreinte_fichier', empreinte).neq('statut', 'rejetee').limit(1);
  if (errDeja) return tableAbsente(errDeja) ? { ok: false, statut: 503, erreur: BASE_A_METTRE_A_JOUR } : { ok: false, statut: 500, erreur: 'Lecture impossible pour le moment' };
  if (deja && deja.length) return { ok: false, statut: 409, doublon: deja[0].id, erreur: `Ce fichier a déjà été déposé (${deja[0].fournisseur_nom || 'facture'} ${deja[0].numero || ''}, le ${String(deja[0].created_at).slice(0, 10)})`.replace(/\s+/g, ' ') };

  // 1. Facture electronique : lecture exacte. 2. Sinon : lecture par l'IA.
  let lecture: LectureFacture | null = null;
  let mode: 'xml' | 'ia' | 'manuelle' = 'manuelle';
  const raisonsLecture: string[] = [];
  try { lecture = lectureElectronique(buffer, type); } catch { lecture = null; }
  if (lecture) mode = 'xml';
  else if (type === 'application/xml' || type === 'text/xml') return { ok: false, statut: 400, erreur: 'Ce fichier XML n’est pas une facture électronique (Factur-X, CII ou UBL)' };
  else {
    let lu = buffer, typeLu = type === 'image/jpg' ? 'image/jpeg' : type;
    if (type === 'image/heic' || type === 'image/heif') {
      try { lu = await sharp(buffer).jpeg({ quality: 90 }).toBuffer(); typeLu = 'image/jpeg'; } catch { lu = Buffer.alloc(0); }
    }
    if (lu.length) {
      const r = await lectureIA(lu.toString('base64'), typeLu, await getAnthropicKey(tenantId)).catch(e => ({ ok: false as const, erreur: String((e as Error)?.message || e) }));
      if (r.ok) { lecture = r.lecture; mode = 'ia'; }
      else { console.error('achats lecture', r.erreur); raisonsLecture.push('Lecture automatique impossible : complétez les champs'); }
    } else raisonsLecture.push('Photo illisible : complétez les champs');
  }

  const nomPropre = (f.nom || 'facture').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);
  const chemin = `${tenantId}/achats/${new Date().getFullYear()}/${Date.now()}_${nomPropre}`;
  const { error: errUp } = await sb.storage.from('justificatifs').upload(chemin, buffer, { contentType: type, upsert: false });
  if (errUp) { console.error('achats depot', errUp.message); return { ok: false, statut: 500, erreur: 'Enregistrement du fichier impossible pour le moment' }; }

  const l = lecture;
  const cle = cleFournisseur(l?.fournisseur_nom, l?.fournisseur_siren);
  const regle = await regleDe(sb, tenantId, dossier.companyId, cle);
  let fiche: Ligne | null = null;
  if (cle) {
    const { data: fiches } = await sb.from('fournisseurs').select('id,nom,iban').eq('tenant_id', tenantId).limit(500);
    fiche = (fiches || []).find((x: Ligne) => cleFournisseur(x.nom) === cleFournisseur(l?.fournisseur_nom)) || null;
  }
  const categorie = regle?.categorie || l?.categorie || 'autre';
  const [compteDefaut, libDefaut] = compteDeCategorie(categorie, dossier.plan);
  const achat: Ligne = {
    tenant_id: tenantId, company_id: dossier.companyId, fournisseur_id: fiche?.id || null,
    fournisseur_nom: l?.fournisseur_nom || null, fournisseur_cle: cle || null, fournisseur_siren: l?.fournisseur_siren || null,
    fournisseur_tva: l?.fournisseur_tva || null, fournisseur_iban: l?.fournisseur_iban || fiche?.iban || null,
    type_document: l?.type_document || 'facture', numero: l?.numero || null, date_facture: l?.date_facture || null, date_echeance: l?.date_echeance || null,
    devise: (l?.devise || dossier.devise || 'EUR').toUpperCase(),
    montant_ht: l?.montant_ht ?? null, montant_tva: l?.montant_tva ?? null, montant_ttc: l?.montant_ttc ?? null,
    categorie, compte_charge: regle?.compte_charge || compteDefaut, lib_compte: regle?.compte_charge ? (regle.lib_compte || libDefaut) : libDefaut,
    nature: regle?.nature === 'biens' || regle?.nature === 'services' ? regle.nature : (l?.nature || natureDeCategorie(categorie)),
    lecture: mode, confiance: mode === 'xml' ? 100 : (l?.confiance ?? null),
    justificatif: { chemin, nom: f.nom || nomPropre, type, taille: buffer.length, empreinte, depose_le: new Date().toISOString(), ...(f.emetteur ? { recu_de: String(f.emetteur).slice(0, 200) } : {}) },
    empreinte_fichier: empreinte, source: f.source, created_by: f.userId || null,
  };
  const ctrl = controlesAchat(achat, { aujourdhui: jour(), existantes: await memesFournisseur(sb, tenantId, dossier.companyId, cle) });
  if (achat.devise !== dossier.devise) ctrl.raisons.push(`Facture en ${achat.devise} : montant converti en ${dossier.devise} dans la comptabilité`);
  const decision = decisionAchat([...raisonsLecture, ...ctrl.raisons], regle);
  achat.statut = decision.statut;
  achat.raisons = decision.raisons;
  achat.doublon_de = ctrl.doublonDe;
  if (decision.statut === 'validee') achat.valide_le = new Date().toISOString(); // valide par le robot (valide_par vide)
  const { data, error } = await sb.from('factures_achat').insert(achat).select('*').single();
  if (error) {
    await sb.storage.from('justificatifs').remove([chemin]);
    return tableAbsente(error) ? { ok: false, statut: 503, erreur: BASE_A_METTRE_A_JOUR } : { ok: false, statut: 500, erreur: 'Enregistrement impossible pour le moment' };
  }
  return { ok: true, achat: data };
}

// ── Adresse de reception des factures par email ──────────────────────────────
// f-<societe>-<entreprise>-<signature>@reply.xyraio.fr : identifiants en base 36 (25 caracteres) et
// signature HMAC (ENCRYPTION_KEY) : l'adresse ne se devine pas et ne se fabrique pas pour un autre compte.
// Sans societe : f-<entreprise>-<signature>. Partie avant @ : 62 caracteres au plus (limite 64).
export const DOMAINE_RECEPTION = 'reply.xyraio.fr';
const b36 = (uuid: string) => BigInt('0x' + uuid.replace(/-/g, '')).toString(36).padStart(25, '0');
const deB36 = (s: string) => {
  let v = BigInt(0);
  for (const c of s) { const d = parseInt(c, 36); if (Number.isNaN(d)) return null; v = v * BigInt(36) + BigInt(d); }
  const h = v.toString(16).padStart(32, '0');
  if (h.length !== 32) return null;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
function signature(tenantId: string, companyId: string | null) {
  const cle = process.env.ENCRYPTION_KEY;
  if (!cle) return null;
  return createHmac('sha256', cle).update(`achats:${tenantId}:${companyId || ''}`).digest('hex').slice(0, 10);
}
export function adresseAchats(tenantId: string, companyId: string | null): string | null {
  const sig = signature(tenantId, companyId);
  if (!sig || !UUID_RE.test(tenantId) || (companyId && !UUID_RE.test(companyId))) return null;
  return `f-${companyId ? b36(companyId) + '-' : ''}${b36(tenantId)}-${sig}@${DOMAINE_RECEPTION}`;
}
/** Adresse de reception -> entreprise et societe, seulement si la signature est bonne. */
export function lireAdresseAchats(adresse: string): { tenantId: string; companyId: string | null } | null {
  const m = new RegExp(`(?:^|[<\\s])f-(?:([0-9a-z]{25})-)?([0-9a-z]{25})-([0-9a-f]{10})@${DOMAINE_RECEPTION.replace(/\./g, '\\.')}`, 'i').exec(String(adresse || '').toLowerCase());
  if (!m) return null;
  const tenantId = deB36(m[2]), companyId = m[1] ? deB36(m[1]) : null;
  if (!tenantId || (m[1] && !companyId)) return null;
  const attendue = signature(tenantId, companyId);
  if (!attendue) return null;
  const a = Buffer.from(attendue), b = Buffer.from(m[3]);
  return a.length === b.length && timingSafeEqual(a, b) ? { tenantId, companyId } : null;
}

// Contenu d'une piece jointe recue. L'API de reception Resend ne renvoie plus le contenu dans l'email :
// seulement un lien de telechargement temporaire (download_url), ou un identifiant pour le demander.
// L'ancien champ base64 (content) reste accepte. Taille plafonnee pour ne pas charger un gros fichier.
export async function contenuPieceJointeResend(emailId: string, pj: any, cle: string, max: number): Promise<Buffer | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    if (pj?.content) { const b = Buffer.from(String(pj.content), 'base64'); return b.length <= max ? b : null; }
    if (Number(pj?.size) > max) return null;
    let url: string | null = pj?.download_url || null;
    if (!url && pj?.id) {
      const r = await fetch(`https://api.resend.com/emails/receiving/${emailId}/attachments/${pj.id}`, { headers: { Authorization: `Bearer ${cle}` } });
      if (r.ok) url = (await r.json())?.download_url || null;
    }
    if (!url || !/^https:\/\//.test(url)) return null;
    const f = await fetch(url);
    if (!f.ok) return null;
    const b = Buffer.from(await f.arrayBuffer());
    return b.length <= max ? b : null;
  } catch (e) { console.error('email-entrant: piece jointe illisible', (e as Error)?.message); return null; }
}
