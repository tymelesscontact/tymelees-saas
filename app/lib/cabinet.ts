// Espace cabinet (etape 2a « Xyra, ton propre comptable »).
// Un cabinet d'expertise comptable, invite par une entreprise depuis Comptabilite > Mon cabinet,
// voit la comptabilite enregistree de ses clients en lecture seule, avec les controles du robot.
// Tables : cabinets, cabinet_membres, cabinet_acces, cabinet_visites (RLS sans politique : serveur seul).
// Le cabinet n'est jamais membre du compte de son client : aucune autre donnee ne lui est ouverte.

import { NextRequest } from 'next/server';
import { lireDossier, synchroniser, tout, duDossier, achatsDuDossier, banqueDuDossier, immosDuDossier, UUID_RE, type Sb, type Dossier } from './comptaEnregistree';
import { donneesEnDevise, achatsEnDevise, banqueEnDevise, ecrituresAEnregistrer } from './comptabilite';
import { tauxDuJour, convertir } from './tauxChange';
import { controler, resumeControles, avancement, nouveautes, etatCycles, resumeCycles, etatBilan, etatMois, type EcritureBase, type Validation, type Visa } from './revision';
import { demandesDuDossier, resumeDemandes } from './echanges';
import type { LettrageManuel } from './lettrage';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;

export const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
export const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export type Personne = { userId: string; email: string };

/** Personne connectee, email confirme (sinon n'importe qui pourrait se creer un compte a l'adresse du cabinet). */
export async function personneConnectee(sb: Sb, req: NextRequest): Promise<Personne | null> {
  const token = req.cookies.get('sb-access-token')?.value;
  if (!token) return null;
  const { data, error } = await sb.auth.getUser(token);
  const u = data?.user;
  if (error || !u?.email || !u.email_confirmed_at) return null;
  return { userId: u.id, email: String(u.email).trim().toLowerCase() };
}

/** Cabinets dont la personne fait partie, et invitations a son adresse en attente. */
export async function situation(sb: Sb, moi: Personne) {
  const { data: membres } = await sb.from('cabinet_membres').select('cabinet_id,role').eq('user_id', moi.userId);
  const ids = (membres || []).map((m: Ligne) => m.cabinet_id);
  const { data: cabinets } = ids.length ? await sb.from('cabinets').select('id,nom,mode,created_at').in('id', ids) : { data: [] };
  const { data: invites } = await sb.from('cabinet_acces').select('id,tenant_id,company_id,nom_cabinet_invite,invite_le').eq('statut', 'invitee').eq('email_invite', moi.email);
  return {
    cabinets: (cabinets || []).map((c: Ligne) => ({ ...c, role: (membres || []).find((m: Ligne) => m.cabinet_id === c.id)?.role || 'expert' })),
    invitations: await avecNoms(sb, invites || []),
  };
}

/** Ajoute le nom de l'entreprise et de la societe a chaque acces. */
export async function avecNoms(sb: Sb, acces: Ligne[]): Promise<Ligne[]> {
  const tenantIds = [...new Set(acces.map(a => a.tenant_id))];
  const companyIds = [...new Set(acces.map(a => a.company_id).filter(Boolean))];
  const [{ data: tenants }, { data: companies }] = await Promise.all([
    tenantIds.length ? sb.from('tenants').select('id,societe').in('id', tenantIds) : { data: [] },
    companyIds.length ? sb.from('companies').select('id,nom').in('id', companyIds) : { data: [] },
  ]);
  return acces.map(a => ({
    ...a,
    entreprise: (tenants || []).find((t: Ligne) => t.id === a.tenant_id)?.societe || 'Entreprise',
    societe: a.company_id ? (companies || []).find((c: Ligne) => c.id === a.company_id)?.nom || null : null,
  }));
}

/** Acces actif d'un dossier pour cette personne (null si le dossier n'est pas a son cabinet). */
export async function accesDuDossier(sb: Sb, moi: Personne, accesId: unknown) {
  if (typeof accesId !== 'string' || !UUID_RE.test(accesId)) return null;
  const { data: a } = await sb.from('cabinet_acces').select('*').eq('id', accesId).eq('statut', 'active').maybeSingle();
  if (!a?.cabinet_id) return null;
  const { data: m } = await sb.from('cabinet_membres').select('id,role').eq('cabinet_id', a.cabinet_id).eq('user_id', moi.userId).maybeSingle();
  if (!m) return null;
  const { data: c } = await sb.from('cabinets').select('mode').eq('id', a.cabinet_id).maybeSingle();
  return { ...a, role: m.role as 'expert' | 'collaborateur', mode: (c?.mode === 'equipe' ? 'equipe' : 'solo') as 'solo' | 'equipe' } as Ligne;
}

/** Toutes les ecritures du dossier (tous statuts) avec leurs lignes. */
export async function ecrituresDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<EcritureBase[]> {
  return tout(() => duDossier(sb.from('ecritures_comptables').select('*, lignes_ecriture(*)').eq('tenant_id', tenantId), companyId).order('date_ecriture').order('id'), 500);
}

/**
 * Choix du cabinet sur le lettrage (etape 3c). Tant que le script SQL n'a pas cree la table,
 * le lettrage reste entierement automatique.
 */
export async function lettragesDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<LettrageManuel[]> {
  const { data, error } = await duDossier(sb.from('lettrages_manuels').select('id,type,cles,compte,compte_aux,created_at,created_by_email').eq('tenant_id', tenantId), companyId).order('created_at');
  if (error) return [];
  return (data || []) as LettrageManuel[];
}

export async function periodesDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<Ligne[]> {
  const { data } = await duDossier(sb.from('periodes_comptables').select('periode,statut,verrouillee_le').eq('tenant_id', tenantId), companyId);
  return data || [];
}

/**
 * Revue complete d'un dossier : la compta est d'abord mise a jour depuis les documents,
 * puis controlee par le robot. Sert au cabinet comme a l'entreprise (auto-revue).
 */
export async function validationsDuDossier(sb: Sb, tenantId: string, companyId: string | null, annee: number): Promise<Validation[]> {
  const { data } = await duDossier(sb.from('revision_cycles').select('*').eq('tenant_id', tenantId).eq('annee', annee), companyId);
  return (data || []) as Validation[];
}

export async function visasDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<Visa[]> {
  const { data } = await duDossier(sb.from('revision_visas').select('*').eq('tenant_id', tenantId), companyId);
  return (data || []) as Visa[];
}

export type OptionsRevue = { annee?: number; mode?: 'solo' | 'equipe'; role?: 'expert' | 'collaborateur' | null; userId?: string | null };

/** Compta mise a jour depuis les documents, puis controlee par le robot (donnees brutes). */
export async function analyserDossier(sb: Sb, tenantId: string, dossier: Dossier) {
  await synchroniser(sb, tenantId, dossier);
  const { companyId, devise, plan } = dossier;
  const [wallet, factures, notes, achats, ecritures, periodes, banque, lettragesManuels, immos] = await Promise.all([
    tout(() => duDossier(sb.from('wallet_transactions').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    tout(() => duDossier(sb.from('factures').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    tout(() => duDossier(sb.from('notes_frais').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    achatsDuDossier(sb, tenantId, companyId),
    ecrituresDuDossier(sb, tenantId, companyId),
    periodesDuDossier(sb, tenantId, companyId),
    banqueDuDossier(sb, tenantId, companyId),
    lettragesDuDossier(sb, tenantId, companyId),
    immosDuDossier(sb, tenantId, companyId),
  ]);
  const { taux } = await tauxDuJour();
  const cible = { vers: devise, conv: (m: number, de: string, vers: string) => convertir(m, de, vers, taux) };
  const cd = donneesEnDevise(wallet, factures, notes, cible);
  const clesCalculees = new Set(ecrituresAEnregistrer(cd.wallet, cd.factures, cd.notes, plan, achatsEnDevise(achats, cible), banqueEnDevise(banque, cible), immos).map(e => e.cle));
  const verrous = new Set(periodes.filter(p => p.statut === 'verrouillee').map(p => String(p.periode)));
  const jour = aujourdhui();
  const anomalies = controler({ ecritures, wallet, factures, notes, achats, clesCalculees, periodesVerrouillees: verrous, plan, devise, aujourdhui: jour, lettragesManuels, immos });
  return { ecritures, periodes, verrous, anomalies, jour };
}

export async function cyclesDuDossier(sb: Sb, tenantId: string, dossier: Dossier, analyse: Awaited<ReturnType<typeof analyserDossier>>, opts: OptionsRevue = {}) {
  const annee = opts.annee || Number(analyse.jour.slice(0, 4));
  return { annee, cycles: etatCycles({ ecritures: analyse.ecritures, anomalies: analyse.anomalies, validations: await validationsDuDossier(sb, tenantId, dossier.companyId, annee), annee, plan: dossier.plan, mode: opts.mode || 'solo', role: opts.role || null, userId: opts.userId || null }) };
}

export async function revueDossier(sb: Sb, tenantId: string, dossier: Dossier, depuis: string | null, opts: OptionsRevue = {}) {
  const analyse = await analyserDossier(sb, tenantId, dossier);
  const { ecritures, periodes, verrous, anomalies, jour } = analyse;
  const { annee, cycles } = await cyclesDuDossier(sb, tenantId, dossier, analyse, opts);
  const [visas, demandes] = await Promise.all([visasDuDossier(sb, tenantId, dossier.companyId), demandesDuDossier(sb, tenantId, dossier.companyId, 'cabinet').catch(() => [])]);
  const resumeDem = resumeDemandes(demandes);
  const bilan = etatBilan({ ecritures, anomalies, annee, aujourdhui: jour, periodesVerrouillees: verrous, cycles, visa: visas.find(v => v.type === 'bilan' && v.periode === String(annee)) || null, demandesOuvertes: resumeDem.ouvertes + resumeDem.repondues });
  const mois = visas.filter(v => v.type === 'mois' && v.periode.startsWith(String(annee))).sort((p, q) => p.periode.localeCompare(q.periode))
    .map(v => { const e = etatMois({ ecritures, anomalies, periode: v.periode, plan: dossier.plan, periodesVerrouillees: verrous, visa: v }); return { periode: v.periode, statut: e.statut, validation: e.validation }; });
  return {
    bilan: { ...bilan, empreinte: undefined }, moisValides: mois, demandes: resumeDem,
    annee, cycles: cycles.map(({ instantane: _i, ...c }) => c), resumeCycles: resumeCycles(cycles), // eslint-disable-line @typescript-eslint/no-unused-vars
    devise: dossier.devise, plan: dossier.plan,
    nbEcritures: ecritures.filter(e => e.statut === 'active').length,
    periodesVerrouillees: [...verrous].sort(),
    anomalies, resume: resumeControles(anomalies),
    avancement: avancement(verrous, jour),
    nouveautes: nouveautes(ecritures, periodes, depuis),
  };
}

export async function derniereVisite(sb: Sb, accesId: string, userId: string): Promise<string | null> {
  const { data } = await sb.from('cabinet_visites').select('vu_le').eq('acces_id', accesId).eq('user_id', userId).maybeSingle();
  return data?.vu_le || null;
}

export async function dossierDeLAcces(sb: Sb, acces: Ligne) {
  return lireDossier(sb, String(acces.tenant_id), acces.company_id);
}
