import { tout, duDossier, type Sb } from './comptaEnregistree';
import { deviseFacture } from './pays';
import { empreintes, mouvementEnableBanking, type Mouvement } from './releves';
import { pointerLot, proposer, libelleDoc, type Candidat, type DocPointable, type TypeDoc } from './pointage';
import { mouvementsDuCompte, soldeDuCompte, ErreurBanque } from './enableBanking';

// Banque (etape 3b) : enregistrement des mouvements, documents a pointer, pointage et depointage.
// Pointer une facture encore ouverte la marque payee (comme le bouton « Marquer payée ») ; l'etat
// precedent est garde pour pouvoir annuler exactement. Un document deja paye n'est pas modifie.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;

export const BASE_BANQUE_A_JOUR = 'Base de données à mettre à jour (script banque de l’étape 3b)';
export const tableBanqueAbsente = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === '42703' || /banque_|wallet_ibans\.(company_id|actif)|column .* does not exist/.test(String(e.message || '')));

const FACTURES_OUVERTES = ['émise', 'envoyée', 'en_retard', 'payée'];
const TYPES_WALLET_SORTIE = ['sortie', 'fournisseur', 'remboursement', 'note_frais'];
const STATUTS_WALLET = ['à_virer', 'viré', 'confirmé'];
const jour = (d?: unknown) => String(d || '').slice(0, 10) || null;
const num = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;

/** Comptes bancaires du dossier (les IBAN enregistres), connectes ou non. */
export async function comptesDuDossier(sb: Sb, tenantId: string, companyId: string | null, avecFermes = true): Promise<Ligne[]> {
  let q = duDossier(sb.from('wallet_ibans').select('*').eq('tenant_id', tenantId), companyId).order('created_at', { ascending: true });
  if (!avecFermes) q = q.eq('actif', true);
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

/** Documents qui peuvent encore etre relies a un mouvement de banque. */
export async function documentsPointables(sb: Sb, tenantId: string, companyId: string | null): Promise<DocPointable[]> {
  const [factures, achats, wallet, dejaPointes] = await Promise.all([
    tout(() => duDossier(sb.from('factures').select('id,numero,client_nom,montant_ttc,statut,date_emission,date_echeance,tenant_snapshot,type_document').eq('tenant_id', tenantId).in('statut', FACTURES_OUVERTES), companyId)),
    tout(() => duDossier(sb.from('factures_achat').select('id,numero,fournisseur_nom,montant_ttc,devise,statut,date_facture,date_echeance,date_paiement').eq('tenant_id', tenantId).in('statut', ['validee', 'payee']), companyId)).catch(() => [] as Ligne[]),
    tout(() => duDossier(sb.from('wallet_transactions').select('id,ref,libelle,destinataire_nom,montant,devise,statut,type,created_at,facture_achat_id').eq('tenant_id', tenantId).in('type', TYPES_WALLET_SORTIE).in('statut', STATUTS_WALLET), companyId)),
    tout(() => sb.from('banque_lignes').select('pointe_type,pointe_id').eq('tenant_id', tenantId).not('pointe_id', 'is', null)),
  ]);
  const pris = new Set(dejaPointes.map(p => `${p.pointe_type}:${p.pointe_id}`));
  const payesWallet = new Set(wallet.filter(w => w.facture_achat_id && w.statut !== 'à_virer').map(w => String(w.facture_achat_id)));
  const docs: DocPointable[] = [];
  for (const f of factures) {
    if (!num(f.montant_ttc)) continue;
    docs.push({ type: 'facture', id: f.id, numero: f.numero || null, nom: f.client_nom || null, montant: num(f.montant_ttc), devise: deviseFacture(f), date: jour(f.date_emission), echeance: jour(f.date_echeance), dejaPaye: f.statut === 'payée' });
  }
  for (const a of achats) {
    if (!num(a.montant_ttc)) continue;
    docs.push({ type: 'achat', id: a.id, numero: a.numero || null, nom: a.fournisseur_nom || null, montant: -num(a.montant_ttc), devise: String(a.devise || 'EUR'), date: jour(a.date_facture), echeance: jour(a.date_echeance), dejaPaye: a.statut === 'payee' || payesWallet.has(String(a.id)) });
  }
  // Paiements prepares dans le Wallet et faits depuis la banque (sauf ceux d'une facture fournisseur : on pointe la facture)
  for (const w of wallet) {
    if (w.facture_achat_id || !num(w.montant)) continue;
    docs.push({ type: 'wallet', id: w.id, numero: w.ref || null, nom: w.destinataire_nom || w.libelle || null, montant: -Math.abs(num(w.montant)), devise: String(w.devise || 'EUR'), date: jour(w.created_at), echeance: null, dejaPaye: w.statut !== 'à_virer' });
  }
  return docs.filter(d => !pris.has(`${d.type}:${d.id}`));
}

const pourLigne = (l: Ligne) => ({ montant: num(l.montant), devise: String(l.devise || 'EUR'), date: String(l.date_operation), libelle: l.libelle, contrepartie: l.contrepartie, reference: l.reference });
const resume = (c: Candidat | undefined) => (c ? { type: c.type, id: c.id, score: c.score, libelle: c.libelle, raisons: c.raisons } : null);

export async function candidatsPour(sb: Sb, tenantId: string, ligne: Ligne): Promise<Candidat[]> {
  const docs = await documentsPointables(sb, tenantId, ligne.company_id || null);
  return proposer(pourLigne(ligne), docs, 10).candidats;
}

/** Relie un mouvement a un document. Renvoie un message d'erreur lisible, ou null si c'est fait. */
export async function appliquerPointage(sb: Sb, tenantId: string, ligne: Ligne, type: TypeDoc, docId: string, par: 'robot' | 'humain', userId: string | null, raisons: string[] = [], docsConnus?: DocPointable[]): Promise<string | null> {
  if (ligne.statut === 'pointee') return 'Ce mouvement est déjà pointé';
  const docs = docsConnus || await documentsPointables(sb, tenantId, ligne.company_id || null);
  const doc = docs.find(d => d.type === type && d.id === docId);
  if (!doc) return 'Document introuvable ou déjà pointé';
  if (Math.sign(doc.montant) !== Math.sign(Number(ligne.montant))) return 'Le sens ne correspond pas (entrée / sortie)';
  const maintenant = new Date().toISOString();
  // 1. La ligne « reserve » le document (index unique : un document n'est pointe qu'une fois)
  const { data: prise, error } = await sb.from('banque_lignes').update({
    statut: 'pointee', pointe_type: type, pointe_id: docId, pointe_par: par, pointe_le: maintenant, pointe_user: userId,
    suggestion: { type, id: docId, score: par === 'robot' ? 100 : (ligne.suggestion?.id === docId ? ligne.suggestion.score : null), libelle: libelleDoc(doc), raisons: raisons.length ? raisons : (ligne.suggestion?.id === docId ? ligne.suggestion.raisons || [] : ['Choisi à la main']) }, note: null,
  }).eq('id', ligne.id).eq('tenant_id', tenantId).eq('statut', ligne.statut).select('id').maybeSingle();
  if (error) return error.code === '23505' ? 'Ce document est déjà pointé sur un autre mouvement' : 'Pointage impossible pour le moment';
  if (!prise) return 'Ce mouvement vient d’être modifié : rechargez la page';
  // 2. Le document ouvert passe paye ; on garde son etat d'avant pour pouvoir annuler
  let etatAvant: Ligne | null = null;
  try {
    if (type === 'facture' && !doc.dejaPaye) {
      const { data: f } = await sb.from('factures').select('statut').eq('id', docId).eq('tenant_id', tenantId).maybeSingle();
      etatAvant = { statut: f?.statut || null };
      const { error: e } = await sb.from('factures').update({ statut: 'payée' }).eq('id', docId).eq('tenant_id', tenantId);
      if (e) throw e;
    } else if (type === 'achat' && !doc.dejaPaye) {
      const { data: a } = await sb.from('factures_achat').select('statut,date_paiement').eq('id', docId).eq('tenant_id', tenantId).maybeSingle();
      etatAvant = { statut: a?.statut || null, date_paiement: a?.date_paiement || null };
      const { error: e } = await sb.from('factures_achat').update({ statut: 'payee', date_paiement: ligne.date_operation, updated_at: maintenant }).eq('id', docId).eq('tenant_id', tenantId).eq('statut', 'validee');
      if (e) throw e;
    }
  } catch (e) {
    console.error('banque pointage document', (e as Error)?.message);
    await sb.from('banque_lignes').update({ statut: ligne.statut, pointe_type: null, pointe_id: null, pointe_par: null, pointe_le: null, pointe_user: null }).eq('id', ligne.id).eq('tenant_id', tenantId);
    return 'Le document n’a pas pu être mis à jour : pointage annulé';
  }
  if (etatAvant) await sb.from('banque_lignes').update({ etat_avant: { type, ...etatAvant } }).eq('id', ligne.id).eq('tenant_id', tenantId);
  return null;
}

/** Annule un pointage ; le document retrouve son etat d'avant s'il n'a pas change entre-temps. */
export async function annulerPointage(sb: Sb, tenantId: string, ligne: Ligne): Promise<string | null> {
  if (ligne.statut !== 'pointee' || !ligne.pointe_id) return 'Ce mouvement n’est pas pointé';
  const avant = ligne.etat_avant as Ligne | null;
  if (avant?.type === 'facture' && avant.statut) {
    await sb.from('factures').update({ statut: avant.statut }).eq('id', ligne.pointe_id).eq('tenant_id', tenantId).eq('statut', 'payée');
  } else if (avant?.type === 'achat' && avant.statut) {
    await sb.from('factures_achat').update({ statut: avant.statut, date_paiement: avant.date_paiement || null, updated_at: new Date().toISOString() }).eq('id', ligne.pointe_id).eq('tenant_id', tenantId).eq('statut', 'payee');
  }
  const { error } = await sb.from('banque_lignes').update({ statut: 'a_pointer', pointe_type: null, pointe_id: null, pointe_par: null, pointe_le: null, pointe_user: null, etat_avant: null }).eq('id', ligne.id).eq('tenant_id', tenantId);
  return error ? 'Annulation impossible pour le moment' : null;
}

/** Passe sur les mouvements a pointer du dossier : pointe seul ce qui est sur, propose le reste. */
export async function pointerDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<{ auto: number; proposes: number }> {
  const lignes = await tout(() => duDossier(sb.from('banque_lignes').select('*').eq('tenant_id', tenantId).eq('statut', 'a_pointer'), companyId).order('date_operation'));
  if (!lignes.length) return { auto: 0, proposes: 0 };
  const docs = await documentsPointables(sb, tenantId, companyId);
  const decisions = pointerLot(lignes.map(l => ({ ...pourLigne(l), id: String(l.id) })), docs);
  let auto = 0, proposes = 0;
  for (const l of lignes) {
    const p = decisions.get(String(l.id));
    if (!p) continue;
    if (p.certain) {
      const erreur = await appliquerPointage(sb, tenantId, l, p.certain.type, p.certain.id, 'robot', null, p.certain.raisons, docs);
      if (!erreur) { auto++; continue; }
    }
    const s = resume(p.candidats[0]);
    if (JSON.stringify(s) !== JSON.stringify(l.suggestion || null)) await sb.from('banque_lignes').update({ suggestion: s }).eq('id', l.id).eq('tenant_id', tenantId);
    if (s) proposes++;
  }
  return { auto, proposes };
}

/** Enregistre des mouvements sur un compte ; les doublons (meme empreinte) sont ignores. */
export async function enregistrerMouvements(sb: Sb, tenantId: string, compte: Ligne, mouvements: Mouvement[], source: 'connexion' | 'releve'): Promise<number> {
  if (!mouvements.length) return 0;
  const cles = empreintes(mouvements);
  const lignes = mouvements.map((m, i) => ({
    tenant_id: tenantId, company_id: compte.company_id || null, compte_id: compte.id, date_operation: m.date, date_valeur: m.dateValeur,
    montant: m.montant, devise: m.devise || compte.devise || 'EUR', libelle: m.libelle, contrepartie: m.contrepartie, reference: m.reference,
    source, empreinte: cles[i],
  }));
  let nouveaux = 0;
  for (let i = 0; i < lignes.length; i += 500) {
    const { data, error } = await sb.from('banque_lignes').upsert(lignes.slice(i, i + 500), { onConflict: 'tenant_id,compte_id,empreinte', ignoreDuplicates: true }).select('id');
    if (error) throw error;
    nouveaux += (data || []).length;
  }
  return nouveaux;
}

/** Lit la banque pour une connexion active : solde et nouveaux mouvements de chaque compte, puis pointage. */
export async function synchroniserConnexion(sb: Sb, connexion: Ligne): Promise<{ nouveaux: number; auto: number; erreur?: string }> {
  const tenantId = String(connexion.tenant_id);
  const maintenant = new Date().toISOString();
  if (connexion.statut !== 'active') return { nouveaux: 0, auto: 0, erreur: 'Connexion inactive' };
  if (connexion.valide_jusqu && new Date(connexion.valide_jusqu).getTime() < Date.now()) {
    await sb.from('banque_connexions').update({ statut: 'expiree', updated_at: maintenant }).eq('id', connexion.id);
    return { nouveaux: 0, auto: 0, erreur: 'Autorisation expirée : reconnectez la banque' };
  }
  const { data: comptes } = await sb.from('wallet_ibans').select('*').eq('tenant_id', tenantId).eq('connexion_id', connexion.id).eq('actif', true);
  let nouveaux = 0;
  const dossiers = new Set<string>();
  try {
    for (const c of comptes || []) {
      if (!c.compte_externe_uid) continue;
      const { data: derniere } = await sb.from('banque_lignes').select('date_operation').eq('tenant_id', tenantId).eq('compte_id', c.id).eq('source', 'connexion').order('date_operation', { ascending: false }).limit(1).maybeSingle();
      const depuis = new Date(derniere?.date_operation ? new Date(derniere.date_operation).getTime() - 7 * 86400000 : Date.now() - 90 * 86400000).toISOString().slice(0, 10);
      const transactions = await mouvementsDuCompte(c.compte_externe_uid, depuis);
      const mouvements = transactions.map(mouvementEnableBanking).filter((m): m is Mouvement => !!m);
      nouveaux += await enregistrerMouvements(sb, tenantId, c, mouvements, 'connexion');
      const solde = await soldeDuCompte(c.compte_externe_uid).catch(() => null);
      await sb.from('wallet_ibans').update({ ...(solde ? { solde_banque: solde.montant, solde_le: maintenant } : {}), derniere_synchro: maintenant }).eq('id', c.id).eq('tenant_id', tenantId);
      dossiers.add(c.company_id || '');
    }
    await sb.from('banque_connexions').update({ derniere_synchro: maintenant, derniere_erreur: null, updated_at: maintenant }).eq('id', connexion.id);
  } catch (e) {
    const err = e as ErreurBanque;
    const expiree = /EXPIRED_SESSION|CLOSED_SESSION|REVOKED|EXPIRED/i.test(`${err.code} ${err.message}`) || err.statut === 401;
    await sb.from('banque_connexions').update({ statut: expiree ? 'expiree' : 'active', derniere_erreur: String(err.message || 'Erreur').slice(0, 300), updated_at: maintenant }).eq('id', connexion.id);
    return { nouveaux, auto: 0, erreur: expiree ? 'Autorisation expirée : reconnectez la banque' : 'La banque ne répond pas pour le moment' };
  }
  let auto = 0;
  for (const d of dossiers) auto += (await pointerDossier(sb, tenantId, d || null)).auto;
  return { nouveaux, auto };
}
