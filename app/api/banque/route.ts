import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { lireDossier, duDossier, tout, banqueDuDossier, UUID_RE, type Sb } from '../../lib/comptaEnregistree';
import { numerosComptesBanque, compteComptableValide } from '../../lib/comptabilite';
import { comptesDuPlan } from '../../lib/pays';
import { ibanValide, bicValide } from '../../lib/walletValidation';
import { banqueConfiguree, banquesDuPays, demarrerAutorisation, fermerSession, ErreurBanque } from '../../lib/enableBanking';
import { lireReleve } from '../../lib/releves';
import { comptesDuDossier, candidatsPour, appliquerPointage, annulerPointage, pointerDossier, enregistrerMouvements, synchroniserConnexion, tableBanqueAbsente, BASE_BANQUE_A_JOUR } from '../../lib/banqueSynchro';

// Banque (etape 3b « Xyra, ton propre comptable ») : comptes bancaires (les IBAN enregistres),
// lecture directe par connexion agreee (Enable Banking), import de releve en secours, pointage.
// Connecter une banque, modifier un compte : proprietaire ou Admin. Pointer : acces Comptabilite.
export const dynamic = 'force-dynamic';

const TAILLE_MAX = 4 * 1024 * 1024;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
const err = (message: string, statut = 400) => NextResponse.json({ error: message }, { status: statut });
const court = (v: unknown, max: number) => (v == null ? null : String(v).replace(/[<>\u0000-\u001f]/g, ' ').trim().slice(0, max) || null);

async function utilisateur(sb: Sb, req: NextRequest): Promise<string | null> {
  const { data } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
  return data?.user?.id || null;
}

function siteDe(req: NextRequest): string {
  const hote = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(hote)) return `http://${hote}`;
  if (hote === 'xyraio.fr' || hote === 'www.xyraio.fr' || hote === 'xyratest1-xi.vercel.app') return `https://${hote}`;
  return process.env.NEXT_PUBLIC_SITE_URL || 'https://xyraio.fr';
}

async function compteDuTenant(sb: Sb, tenantId: string, id: unknown): Promise<Ligne | null> {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const { data } = await sb.from('wallet_ibans').select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
  return data || null;
}

async function ligneDuTenant(sb: Sb, tenantId: string, id: unknown): Promise<Ligne | null> {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const { data } = await sb.from('banque_lignes').select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
  return data || null;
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

  try {
    if (action === 'banques') {
      if (!banqueConfiguree()) return NextResponse.json({ banques: [], configure: false });
      const banques = await banquesDuPays(searchParams.get('pays') || 'FR');
      return NextResponse.json({ banques: banques.sort((a, b) => a.nom.localeCompare(b.nom, 'fr')), configure: true });
    }
    if (action === 'candidats') {
      const l = await ligneDuTenant(sb, tenantId, searchParams.get('ligne_id'));
      if (!l) return err('Mouvement introuvable', 404);
      return NextResponse.json({ candidats: await candidatsPour(sb, tenantId, l) });
    }
    if (action === 'compta') return NextResponse.json(await banqueDuDossier(sb, tenantId, dossier.companyId));
    if (action === 'list') {
      const comptes = await comptesDuDossier(sb, tenantId, dossier.companyId);
      // Compte comptable de chaque banque (512100, 512200...) : attribue une fois puis garde, meme si un autre compte est retire
      const numeros = numerosComptesBanque(comptes, dossier.plan);
      for (const c of comptes) {
        const num = numeros.get(String(c.id));
        if (!num || c.compte_comptable === num) continue;
        if ('compte_comptable' in c && !c.compte_comptable) await sb.from('wallet_ibans').update({ compte_comptable: num }).eq('id', c.id).eq('tenant_id', tenantId).is('compte_comptable', null);
        c.compte_comptable = num;
      }
      const ids = comptes.map(c => c.id);
      const connexionIds = [...new Set(comptes.map(c => c.connexion_id).filter(Boolean))];
      const { data: connexions } = connexionIds.length
        ? await sb.from('banque_connexions').select('id,banque_nom,banque_pays,statut,valide_jusqu,derniere_synchro,derniere_erreur').eq('tenant_id', tenantId).in('id', connexionIds)
        : { data: [] };
      const lignes = ids.length ? await tout(() => sb.from('banque_lignes').select('id,compte_id,date_operation,montant,devise,libelle,contrepartie,reference,source,statut,pointe_type,pointe_id,pointe_par,pointe_le,suggestion,note').eq('tenant_id', tenantId).in('compte_id', ids).order('date_operation', { ascending: false }).order('created_at', { ascending: false }).limit(2000), 1000) : [];
      return NextResponse.json({ comptes, connexions: connexions || [], lignes, configure: banqueConfiguree(), base_a_jour: true, devise: dossier.devise, gestion: await estAutoriseGererEquipe(req, tenantId) });
    }
    return err('action inconnue');
  } catch (e) {
    if (tableBanqueAbsente(e as Ligne)) return NextResponse.json({ comptes: [], connexions: [], lignes: [], configure: banqueConfiguree(), base_a_jour: false });
    if (e instanceof ErreurBanque) return err('La banque ne répond pas pour le moment', 502);
    console.error('banque GET', (e as Error)?.message);
    return err('Lecture impossible pour le moment', 500);
  }
}

async function importer(req: NextRequest, sb: Sb, tenantId: string) {
  const form = await req.formData();
  const fichier = form.get('fichier');
  const dossier = await lireDossier(sb, tenantId, form.get('company_id'));
  if (!dossier) return err('Societe introuvable', 404);
  if (!(fichier instanceof File) || fichier.size === 0) return err('Aucun fichier reçu');
  if (fichier.size > TAILLE_MAX) return err('Fichier trop lourd (4 Mo maximum)');
  if (!/\.(csv|txt|ofx|qfx|xml|sta)$/i.test(fichier.name || '')) return err('Format non accepté : CSV, OFX ou CAMT.053 (XML)');
  let releve;
  try { releve = lireReleve(Buffer.from(await fichier.arrayBuffer()), fichier.name); }
  catch (e) { return err(`Relevé illisible : ${(e as Error).message}`); }
  if (!releve.mouvements.length) return err('Aucun mouvement trouvé dans ce relevé');
  const comptes = await comptesDuDossier(sb, tenantId, dossier.companyId, false);
  // Le compte est celui choisi, ou reconnu par l'IBAN ecrit dans le releve
  let compte = comptes.find(c => c.id === form.get('compte_id')) || null;
  if (!compte && releve.iban) compte = comptes.find(c => String(c.iban).replace(/\s/g, '') === releve!.iban) || null;
  if (!compte) return err(releve.iban ? `Le relevé est celui du compte ${releve.iban.slice(0, 4)}…${releve.iban.slice(-4)} : ajoutez ce compte ou choisissez-le` : 'Choisissez le compte de ce relevé');
  if (releve.iban && String(compte.iban).replace(/\s/g, '') !== releve.iban) return err(`Ce relevé est celui d’un autre compte (${releve.iban.slice(0, 4)}…${releve.iban.slice(-4)})`);
  const nouveaux = await enregistrerMouvements(sb, tenantId, compte, releve.mouvements, 'releve');
  const p = await pointerDossier(sb, tenantId, dossier.companyId);
  return NextResponse.json({ success: true, lus: releve.mouvements.length, nouveaux, doublons: releve.mouvements.length - nouveaux, auto: p.auto, format: releve.format });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const tenantId = acces.tenantId;
  const sb = getAdminClient();
  try {
    if ((req.headers.get('content-type') || '').includes('multipart/form-data')) return await importer(req, sb, tenantId);
    const body = await req.json().catch(() => ({}));
    const dossier = await lireDossier(sb, tenantId, body.company_id);
    if (!dossier) return err('Societe introuvable', 404);
    const action = String(body.action || '');
    const userId = await utilisateur(sb, req);
    const gestion = ['connecter', 'deconnecter', 'ajouter_compte', 'modifier_compte', 'fermer_compte', 'rouvrir_compte'];
    if (gestion.includes(action) && !(await estAutoriseGererEquipe(req, tenantId))) return err('Réservé au propriétaire ou à un administrateur', 403);

    if (action === 'connecter') {
      if (!banqueConfiguree()) return err('La connexion bancaire n’est pas encore activée sur Xyra', 503);
      const banque = court(body.banque, 120), pays = String(body.pays || '').toUpperCase();
      if (!banque || !/^[A-Z]{2}$/.test(pays)) return err('Choisissez votre banque');
      const dispo = (await banquesDuPays(pays)).find(b => b.nom === banque);
      if (!dispo) return err('Banque introuvable dans ce pays');
      const etat = randomUUID();
      const { data: cx, error } = await sb.from('banque_connexions').insert({ tenant_id: tenantId, company_id: dossier.companyId, banque_nom: banque, banque_pays: pays, etat, statut: 'en_attente', created_by: userId }).select('id').single();
      if (error) return tableBanqueAbsente(error) ? err(BASE_BANQUE_A_JOUR, 503) : err('Connexion impossible pour le moment', 500);
      try {
        const auth = await demarrerAutorisation({ banque, pays, etat, retour: `${siteDe(req)}/api/banque/retour`, validiteSecondes: dispo.validiteMax, type: body.type === 'personal' ? 'personal' : 'business' });
        await sb.from('banque_connexions').update({ valide_jusqu: auth.validJusqu }).eq('id', cx.id);
        return NextResponse.json({ success: true, url: auth.url });
      } catch (e) {
        await sb.from('banque_connexions').update({ statut: 'erreur', derniere_erreur: String((e as Error).message).slice(0, 300) }).eq('id', cx.id);
        return err('La banque refuse la connexion pour le moment', 502);
      }
    }

    if (action === 'synchroniser') {
      const comptes = await comptesDuDossier(sb, tenantId, dossier.companyId, false);
      const ids = [...new Set(comptes.map(c => c.connexion_id).filter(Boolean))];
      if (!ids.length) {
        const p = await pointerDossier(sb, tenantId, dossier.companyId);
        return NextResponse.json({ success: true, nouveaux: 0, auto: p.auto, erreurs: [] });
      }
      const { data: cxs } = await sb.from('banque_connexions').select('*').eq('tenant_id', tenantId).in('id', ids);
      let nouveaux = 0, auto = 0;
      const erreurs: string[] = [];
      for (const cx of cxs || []) {
        if (cx.statut !== 'active') { erreurs.push(`${cx.banque_nom} : reconnectez la banque`); continue; }
        const r = await synchroniserConnexion(sb, cx);
        nouveaux += r.nouveaux; auto += r.auto;
        if (r.erreur) erreurs.push(`${cx.banque_nom} : ${r.erreur}`);
      }
      auto += (await pointerDossier(sb, tenantId, dossier.companyId)).auto;
      return NextResponse.json({ success: true, nouveaux, auto, erreurs });
    }

    if (action === 'deconnecter') {
      if (typeof body.connexion_id !== 'string' || !UUID_RE.test(body.connexion_id)) return err('Connexion introuvable', 404);
      const { data: cx } = await sb.from('banque_connexions').select('*').eq('tenant_id', tenantId).eq('id', body.connexion_id).maybeSingle();
      if (!cx) return err('Connexion introuvable', 404);
      if (cx.session_id) await fermerSession(cx.session_id).catch(e => console.error('banque fermer session', (e as Error)?.message));
      await sb.from('banque_connexions').update({ statut: 'revoquee', updated_at: new Date().toISOString() }).eq('id', cx.id).eq('tenant_id', tenantId);
      // Les comptes et leurs mouvements restent ; ils ne sont simplement plus lus
      await sb.from('wallet_ibans').update({ compte_externe_uid: null, updated_at: new Date().toISOString() }).eq('tenant_id', tenantId).eq('connexion_id', cx.id);
      return NextResponse.json({ success: true });
    }

    if (action === 'ajouter_compte' || action === 'modifier_compte') {
      const existant = action === 'modifier_compte' ? await compteDuTenant(sb, tenantId, body.id) : null;
      if (action === 'modifier_compte' && !existant) return err('Compte introuvable', 404);
      const maj: Ligne = { updated_at: new Date().toISOString() };
      if ('libelle' in body) maj.libelle = court(body.libelle, 80);
      if ('banque' in body) maj.banque = court(body.banque, 80);
      if ('pays' in body) maj.pays = court(body.pays, 60);
      if ('pour' in body) maj.pour = court(body.pour, 80);
      if ('bic' in body) {
        maj.bic = null;
        if (body.bic && String(body.bic).trim()) { maj.bic = bicValide(body.bic); if (!maj.bic) return err('BIC invalide (8 ou 11 caracteres)'); }
      }
      if ('devise' in body) { const d = String(body.devise || '').toUpperCase(); if (!/^[A-Z]{3}$/.test(d)) return err('Devise invalide'); maj.devise = d; }
      if ('compte_comptable' in body && existant) {
        // Numero du compte en comptabilite (512100...) : choisi par l'entreprise ou son cabinet
        const v = String(body.compte_comptable ?? '').replace(/\s/g, '');
        if (!compteComptableValide(v)) return err('Compte comptable invalide : des chiffres seulement, par exemple 512100');
        const comptes = await comptesDuDossier(sb, tenantId, existant.company_id ?? null);
        const wallet = comptesDuPlan(dossier.plan).banque[0];
        if (v === wallet || !v.startsWith(wallet.slice(0, 3))) return err(`Choisissez un compte de banque qui commence par ${wallet.slice(0, 3)}, autre que ${wallet} (celui du Wallet)`);
        if (comptes.some(c => c.id !== existant.id && String(c.compte_comptable || '') === v)) return err('Ce numéro est déjà celui d’un autre compte bancaire');
        maj.compte_comptable = v;
      }
      if ('iban' in body || !existant) {
        const iban = ibanValide(body.iban);
        if (!iban) return err('IBAN invalide : verifiez les chiffres et les lettres');
        // L'IBAN d'un compte connecte vient de la banque : le changer reviendrait a lire un autre compte
        if (existant && existant.compte_externe_uid && iban !== existant.iban) return err('Ce compte est connecté à la banque : déconnectez-le pour changer d’IBAN');
        if (existant && iban !== existant.iban) {
          const { count } = await sb.from('banque_lignes').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('compte_id', existant.id);
          if (count) return err('Ce compte a déjà des mouvements : fermez-le et ajoutez le nouveau compte, l’historique reste intact');
        }
        maj.iban = iban;
      }
      if ('company_id_compte' in body) {
        const cible = await lireDossier(sb, tenantId, body.company_id_compte);
        if (!cible) return err('Société introuvable');
        maj.company_id = cible.companyId;
      }
      if (!existant) {
        maj.pays = maj.pays || 'France'; maj.company_id = 'company_id' in maj ? maj.company_id : dossier.companyId; maj.tenant_id = tenantId;
        const { data, error } = await sb.from('wallet_ibans').insert(maj).select().single();
        if (error) return tableBanqueAbsente(error) ? err(BASE_BANQUE_A_JOUR, 503) : err('Ajout impossible pour le moment', 500);
        return NextResponse.json({ success: true, compte: data });
      }
      if (body.principal === true) {
        // Un seul compte principal par societe : celui imprime sur les factures
        await duDossier(sb.from('wallet_ibans').update({ principal: false }).eq('tenant_id', tenantId), maj.company_id !== undefined ? maj.company_id : existant.company_id);
        maj.principal = true;
      } else if (body.principal === false) maj.principal = false;
      if (maj.company_id !== undefined && maj.company_id !== existant.company_id) {
        await sb.from('banque_lignes').update({ company_id: maj.company_id }).eq('tenant_id', tenantId).eq('compte_id', existant.id);
      }
      const { data, error } = await sb.from('wallet_ibans').update(maj).eq('id', existant.id).eq('tenant_id', tenantId).select().single();
      if (error) return tableBanqueAbsente(error) ? err(BASE_BANQUE_A_JOUR, 503) : err('Modification impossible pour le moment', 500);
      return NextResponse.json({ success: true, compte: data });
    }

    if (action === 'fermer_compte' || action === 'rouvrir_compte') {
      const c = await compteDuTenant(sb, tenantId, body.id);
      if (!c) return err('Compte introuvable', 404);
      const { data, error } = await sb.from('wallet_ibans').update({ actif: action === 'rouvrir_compte', principal: action === 'rouvrir_compte' ? c.principal : false, updated_at: new Date().toISOString() }).eq('id', c.id).eq('tenant_id', tenantId).select().single();
      if (error) return err('Modification impossible pour le moment', 500);
      return NextResponse.json({ success: true, compte: data });
    }

    // Pointage : sur un mouvement d'un compte de ce dossier
    const ligne = await ligneDuTenant(sb, tenantId, body.ligne_id);
    if (!ligne || (ligne.company_id || null) !== dossier.companyId) return err('Mouvement introuvable', 404);

    if (action === 'pointer') {
      if (!['facture', 'achat', 'wallet'].includes(body.type) || typeof body.id !== 'string' || !UUID_RE.test(body.id)) return err('Document invalide');
      const e = await appliquerPointage(sb, tenantId, ligne, body.type, body.id, 'humain', userId);
      return e ? err(e, 409) : NextResponse.json({ success: true });
    }
    if (action === 'depointer') {
      const e = await annulerPointage(sb, tenantId, ligne);
      return e ? err(e, 409) : NextResponse.json({ success: true });
    }
    if (action === 'ignorer') {
      if (ligne.statut === 'pointee') return err('Annulez d’abord le pointage');
      const note = court(body.note, 200);
      if (!note) return err('Indiquez pourquoi ce mouvement n’a pas de document (ex. virement entre vos comptes)');
      await sb.from('banque_lignes').update({ statut: 'ignoree', note, pointe_user: userId, pointe_le: new Date().toISOString() }).eq('id', ligne.id).eq('tenant_id', tenantId);
      return NextResponse.json({ success: true });
    }
    if (action === 'reprendre') {
      if (ligne.statut !== 'ignoree') return err('Ce mouvement n’est pas mis de côté');
      await sb.from('banque_lignes').update({ statut: 'a_pointer', note: null, pointe_user: null, pointe_le: null }).eq('id', ligne.id).eq('tenant_id', tenantId);
      return NextResponse.json({ success: true });
    }
    return err('action inconnue');
  } catch (e) {
    if (tableBanqueAbsente(e as Ligne)) return err(BASE_BANQUE_A_JOUR, 503);
    console.error('banque POST', (e as Error)?.message);
    return err('Action impossible pour le moment', 500);
  }
}
