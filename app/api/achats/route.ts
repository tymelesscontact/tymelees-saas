import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { calculerSolde } from '../../lib/walletSolde';
import { DEVISES_AUTORISEES } from '../../lib/walletValidation';
import { lireDossier, tout, duDossier, UUID_RE, type Sb, type Dossier } from '../../lib/comptaEnregistree';
import { cleFournisseur, compteDeCategorie, natureDeCategorie, categorieValide, compteChargeValide, controlesAchat, CATEGORIES_ACHAT } from '../../lib/achats';
import { enregistrerFacture, regleDe, memesFournisseur, tableAbsente, typeFichier, adresseAchats, BASE_A_METTRE_A_JOUR, TYPES_ACHAT_OK } from '../../lib/achatsDepot';

// Factures fournisseurs (etape 3a « Xyra, ton propre comptable ») : depot, lecture, decision du robot,
// validation humaine (le robot retient le compte du fournisseur), paiement par le Wallet ou hors Wallet.
// Fichiers dans le stockage prive « justificatifs » ; liens temporaires seulement.
export const dynamic = 'force-dynamic';

const TAILLE_MAX = 4 * 1024 * 1024; // limite d'une requete serveur (4,5 Mo)
const STATUTS_LIENS = ['à_virer', 'viré', 'confirmé'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
const jour = () => new Date().toISOString().slice(0, 10);
const r2 = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
const err = (message: string, statut = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ error: message, ...extra }, { status: statut });

async function utilisateur(sb: Sb, req: NextRequest): Promise<string | null> {
  const { data } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
  return data?.user?.id || null;
}

async function achatDuDossier(sb: Sb, tenantId: string, dossier: Dossier, id: unknown): Promise<Ligne | null> {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const { data } = await duDossier(sb.from('factures_achat').select('*').eq('tenant_id', tenantId).eq('id', id), dossier.companyId).maybeSingle();
  return data || null;
}

// Paiements Wallet relies a une facture (prepares ou faits)
async function liensWallet(sb: Sb, tenantId: string, ids: string[]): Promise<Ligne[]> {
  if (!ids.length) return [];
  const res: Ligne[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb.from('wallet_transactions').select('id,facture_achat_id,statut,montant,devise,created_at').eq('tenant_id', tenantId).in('facture_achat_id', ids.slice(i, i + 200)).in('statut', STATUTS_LIENS);
    if (error) { if (tableAbsente(error)) return []; throw error; }
    res.push(...(data || []));
  }
  return res;
}

/** Champs saisis par la personne : valides ou ignores, jamais pris tels quels. */
function champsSaisis(c: Ligne | undefined, plan: Dossier['plan']): { maj: Ligne; erreur?: string } {
  const maj: Ligne = {};
  if (!c || typeof c !== 'object') return { maj };
  const txt = (v: unknown, max: number) => (v == null ? null : String(v).trim().slice(0, max) || null);
  if ('fournisseur_nom' in c) maj.fournisseur_nom = txt(c.fournisseur_nom, 200);
  if ('numero' in c) maj.numero = txt(c.numero, 60);
  for (const d of ['date_facture', 'date_echeance'] as const) {
    if (!(d in c)) continue;
    if (c[d] && !/^\d{4}-\d{2}-\d{2}$/.test(String(c[d]))) return { maj, erreur: 'Date invalide (AAAA-MM-JJ)' };
    maj[d] = c[d] || null;
  }
  if ('type_document' in c) maj.type_document = c.type_document === 'avoir' ? 'avoir' : 'facture';
  for (const m of ['montant_ht', 'montant_tva', 'montant_ttc'] as const) {
    if (!(m in c)) continue;
    if (c[m] === '' || c[m] == null) { maj[m] = null; continue; }
    const v = Number(String(c[m]).replace(',', '.'));
    if (!Number.isFinite(v) || Math.abs(v) > 1e9) return { maj, erreur: 'Montant invalide' };
    maj[m] = r2(v);
  }
  // Avoir : montants negatifs ; facture : positifs (quel que soit le signe saisi)
  const avoir = (maj.type_document ?? c.type_document) === 'avoir';
  for (const m of ['montant_ht', 'montant_tva', 'montant_ttc'] as const) if (maj[m] != null) maj[m] = avoir ? -Math.abs(maj[m]) : Math.abs(maj[m]);
  if ('devise' in c) {
    const d = String(c.devise || '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(d)) return { maj, erreur: 'Devise invalide' };
    maj.devise = d;
  }
  if ('categorie' in c) {
    if (!categorieValide(c.categorie)) return { maj, erreur: 'Catégorie inconnue' };
    maj.categorie = c.categorie;
    const [compte, lib] = compteDeCategorie(c.categorie, plan);
    maj.compte_charge = compte; maj.lib_compte = lib;
    maj.nature = natureDeCategorie(c.categorie);
  }
  if ('compte_charge' in c && c.compte_charge) {
    const compte = String(c.compte_charge).trim();
    if (!compteChargeValide(compte)) return { maj, erreur: 'Compte de charge invalide (classe 6, chiffres seulement)' };
    if (compte !== maj.compte_charge) { maj.compte_charge = compte; maj.lib_compte = txt(c.lib_compte, 120) || 'Charge'; }
  }
  if ('nature' in c && (c.nature === 'biens' || c.nature === 'services')) maj.nature = c.nature;
  return { maj };
}

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const tenantId = acces.tenantId;
  const sb = getAdminClient();
  const { searchParams } = new URL(req.url);
  const dossier = await lireDossier(sb, tenantId, searchParams.get('company_id'));
  if (!dossier) return err('Societe introuvable', 404);
  const action = searchParams.get('action') || 'list';

  if (action === 'adresse') {
    // Adresse email ou transferer ses factures (une par societe)
    return NextResponse.json({ adresse: adresseAchats(tenantId, dossier.companyId) });
  }
  if (action === 'fichier') {
    const a = await achatDuDossier(sb, tenantId, dossier, searchParams.get('id'));
    if (!a?.justificatif?.chemin) return err('Fichier introuvable', 404);
    const chemin = String(a.justificatif.chemin);
    if (!chemin.startsWith(`${tenantId}/achats/`) || chemin.includes('..')) return err('Fichier introuvable', 404);
    const { data } = await sb.storage.from('justificatifs').createSignedUrl(chemin, 300);
    if (!data?.signedUrl) return err('Lien indisponible', 500);
    return NextResponse.json({ url: data.signedUrl, nom: a.justificatif.nom || 'facture' });
  }

  if (action === 'list') {
    let achats: Ligne[] = [];
    try {
      achats = await tout(() => duDossier(sb.from('factures_achat').select('*').eq('tenant_id', tenantId), dossier.companyId).order('created_at', { ascending: false }));
    } catch (e) {
      if (tableAbsente(e as { code?: string; message?: string })) return NextResponse.json({ achats: [], base_a_jour: false, plan: dossier.plan, devise: dossier.devise, categories: CATEGORIES_ACHAT });
      throw e;
    }
    const liens = await liensWallet(sb, tenantId, achats.map(a => String(a.id)));
    const parAchat = new Map<string, Ligne>();
    for (const l of liens) parAchat.set(String(l.facture_achat_id), l);
    return NextResponse.json({
      achats: achats.map(a => ({ ...a, paiement_wallet: parAchat.get(String(a.id)) || null })),
      base_a_jour: true, plan: dossier.plan, devise: dossier.devise,
      categories: CATEGORIES_ACHAT.map(c => ({ ...c, compte: compteDeCategorie(c.id, dossier.plan) })),
    });
  }
  return err('action inconnue');
}

async function deposer(req: NextRequest, sb: Sb, tenantId: string) {
  const form = await req.formData();
  const fichier = form.get('fichier');
  const dossier = await lireDossier(sb, tenantId, form.get('company_id'));
  if (!dossier) return err('Societe introuvable', 404);
  if (!(fichier instanceof File)) return err('Aucun fichier reçu');
  if (fichier.size === 0) return err('Fichier vide');
  if (fichier.size > TAILLE_MAX) return err('Fichier trop lourd (4 Mo maximum)');
  const type = typeFichier(fichier.type, fichier.name);
  if (!TYPES_ACHAT_OK.includes(type)) return err('Format non accepté : PDF, photo (JPG, PNG, HEIC) ou facture électronique XML');
  const r = await enregistrerFacture(sb, tenantId, dossier, { buffer: Buffer.from(await fichier.arrayBuffer()), type, nom: fichier.name || 'facture', source: 'depot', userId: await utilisateur(sb, req) });
  if (!r.ok) return err(r.erreur, r.statut, r.doublon ? { doublon: r.doublon } : {});
  return NextResponse.json({ success: true, achat: r.achat });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const tenantId = acces.tenantId;
  const sb = getAdminClient();
  if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
    try { return await deposer(req, sb, tenantId); } catch (e) { console.error('achats depot', (e as Error)?.message); return err('Dépôt impossible pour le moment', 500); }
  }
  const body = await req.json().catch(() => ({}));
  const dossier = await lireDossier(sb, tenantId, body.company_id);
  if (!dossier) return err('Societe introuvable', 404);
  const action = String(body.action || '');
  const a = await achatDuDossier(sb, tenantId, dossier, body.id);
  if (!a) return err('Facture introuvable', 404);
  const liens = await liensWallet(sb, tenantId, [String(a.id)]);
  const lien = liens[0] || null;
  const maintenant = new Date().toISOString();
  const maj = async (champs: Ligne) => {
    const { data, error } = await sb.from('factures_achat').update({ ...champs, updated_at: maintenant }).eq('id', a.id).eq('tenant_id', tenantId).select('*').single();
    if (error) throw error;
    return NextResponse.json({ success: true, achat: { ...data, paiement_wallet: lien } });
  };

  try {
    if (action === 'modifier' || action === 'valider') {
      if (a.statut !== 'a_verifier') return err('Remettez d’abord la facture « à vérifier » pour la modifier');
      const { maj: champs, erreur } = champsSaisis(body.champs, dossier.plan);
      if (erreur) return err(erreur);
      const fusion: Ligne = { ...a, ...champs };
      // Le SIREN lu reste la cle si le nom est seulement corrige ; un autre nom sans SIREN change la cle
      fusion.fournisseur_cle = cleFournisseur(fusion.fournisseur_nom, fusion.fournisseur_siren) || null;
      const ctrl = controlesAchat(fusion, { aujourdhui: jour(), existantes: await memesFournisseur(sb, tenantId, dossier.companyId, fusion.fournisseur_cle || '') });
      // Une lecture verifiee par la personne n'est plus « incertaine »
      const raisons = ctrl.raisons.filter(r => !r.startsWith('Lecture incertaine'));
      if (action === 'modifier') return await maj({ ...champs, fournisseur_cle: fusion.fournisseur_cle, raisons, doublon_de: ctrl.doublonDe });

      const bloquantes = raisons.filter(r => !r.startsWith('Doublon') && !r.startsWith('Taux de TVA inhabituel'));
      if (bloquantes.length) return err(`À corriger avant de valider : ${bloquantes.join(' ; ')}`, 400, { raisons: bloquantes });
      const doublons = raisons.filter(r => r.startsWith('Doublon'));
      if (doublons.length && body.confirmer_doublon !== true) return err(`${doublons[0]}. Confirmez si ce n’est pas un doublon.`, 409, { doublon: true });
      if (!compteChargeValide(fusion.compte_charge)) return err('Choisissez la catégorie ou le compte de charge');
      const userId = await utilisateur(sb, req);
      // Le robot retient le choix pour les prochaines factures de ce fournisseur
      if (fusion.fournisseur_cle) {
        const regle = await regleDe(sb, tenantId, dossier.companyId, fusion.fournisseur_cle);
        const valeurs = { fournisseur_nom: fusion.fournisseur_nom, categorie: fusion.categorie, compte_charge: fusion.compte_charge, lib_compte: fusion.lib_compte, nature: fusion.nature, updated_at: maintenant };
        const { error: errR } = regle
          ? await duDossier(sb.from('regles_fournisseurs').update({ ...valeurs, nb_validations: Number(regle.nb_validations || 0) + 1 }).eq('tenant_id', tenantId).eq('fournisseur_cle', fusion.fournisseur_cle), dossier.companyId)
          : await sb.from('regles_fournisseurs').insert({ tenant_id: tenantId, company_id: dossier.companyId, fournisseur_cle: fusion.fournisseur_cle, ...valeurs, nb_validations: 1 });
        if (errR && errR.code !== '23505') throw errR;
      }
      return await maj({ ...champs, fournisseur_cle: fusion.fournisseur_cle, statut: 'validee', raisons: [], doublon_de: ctrl.doublonDe, valide_par: userId, valide_le: maintenant });
    }

    if (action === 'remettre') {
      if (lien) return err('Un paiement est relié à cette facture dans le Wallet : annulez-le d’abord');
      if (a.statut === 'payee') return err('Annulez d’abord le paiement');
      if (a.statut === 'a_verifier') return NextResponse.json({ success: true, achat: { ...a, paiement_wallet: null } });
      return await maj({ statut: 'a_verifier', valide_par: null, valide_le: null, raisons: ['Remise à vérifier'] });
    }
    if (action === 'rejeter') {
      if (lien || a.statut === 'payee') return err('Facture déjà payée ou en cours de paiement : elle ne peut pas être rejetée');
      return await maj({ statut: 'rejetee' });
    }
    if (action === 'supprimer') {
      if (a.statut !== 'a_verifier' && a.statut !== 'rejetee') return err('Seule une facture à vérifier ou rejetée peut être supprimée');
      if (lien) return err('Un paiement est relié à cette facture');
      const { error } = await sb.from('factures_achat').delete().eq('id', a.id).eq('tenant_id', tenantId);
      if (error) throw error;
      const chemin = String(a.justificatif?.chemin || '');
      if (chemin.startsWith(`${tenantId}/achats/`)) await sb.storage.from('justificatifs').remove([chemin]);
      return NextResponse.json({ success: true });
    }

    // Paiements : argent de l'entreprise, reserve au proprietaire ou a un Admin
    if (['payer_hors_wallet', 'annuler_paiement', 'preparer_virement'].includes(action) && !(await estAutoriseGererEquipe(req, tenantId))) {
      return err('Réservé au propriétaire ou à un administrateur', 403);
    }
    if (action === 'payer_hors_wallet') {
      if (a.statut !== 'validee') return err('Validez d’abord la facture');
      if (lien) return err('Un paiement est déjà relié à cette facture dans le Wallet');
      const date = String(body.date_paiement || jour());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > jour()) return err('Date de paiement invalide');
      return await maj({ statut: 'payee', date_paiement: date });
    }
    if (action === 'annuler_paiement') {
      if (a.statut !== 'payee') return err('Cette facture n’est pas marquée payée');
      return await maj({ statut: 'validee', date_paiement: null });
    }
    if (action === 'preparer_virement') {
      if (a.statut !== 'validee') return err('Validez d’abord la facture');
      if (lien) return err('Un paiement est déjà relié à cette facture dans le Wallet');
      const montant = r2(a.montant_ttc);
      if (!(montant > 0)) return err('Un avoir ne se paie pas : il se déduit ou se rembourse');
      const devise = String(a.devise || 'EUR').toUpperCase();
      if (!DEVISES_AUTORISEES.includes(devise)) return err('Devise non prise en charge par le Wallet');
      const solde = await calculerSolde(sb, tenantId, dossier.companyId);
      if (montant > solde) return err(`Solde insuffisant : ${solde.toFixed(2)} disponible(s)`);
      let iban = a.fournisseur_iban || null;
      if (!iban && a.fournisseur_id) {
        const { data: f } = await sb.from('fournisseurs').select('iban').eq('id', a.fournisseur_id).eq('tenant_id', tenantId).maybeSingle();
        iban = f?.iban || null;
      }
      const nom = String(a.fournisseur_nom || 'Fournisseur').slice(0, 100);
      const { data: tx, error } = await sb.from('wallet_transactions').insert({
        type: 'fournisseur', libelle: `Facture ${a.numero || ''} — ${nom}`.replace(/\s+/g, ' ').slice(0, 200), montant, devise,
        methode: 'Virement SEPA', statut: 'à_virer', ref: String(a.numero || `ACH-${Date.now()}`).slice(0, 60),
        destinataire_nom: nom, destinataire_iban: iban, tenant_id: tenantId, company_id: dossier.companyId, facture_achat_id: a.id,
      }).select('id,facture_achat_id,statut,montant,devise,created_at').single();
      if (error) return tableAbsente(error) ? err(BASE_A_METTRE_A_JOUR, 503) : err('Préparation du virement impossible pour le moment', 500);
      return NextResponse.json({ success: true, achat: { ...a, paiement_wallet: tx }, sans_iban: !iban });
    }
    return err('action inconnue');
  } catch (e) {
    console.error('achats', action, (e as Error)?.message);
    return err('Action impossible pour le moment', 500);
  }
}
