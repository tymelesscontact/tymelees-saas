import { createSign } from 'crypto';

// Lecture des comptes bancaires par Enable Banking (prestataire agree DSP2, 2 700 banques en Europe).
// L'entreprise donne son accord sur le site de SA banque ; Xyra ne voit jamais ses identifiants.
// Acces en lecture seule : soldes et mouvements. Aucune operation n'est possible par ce biais.
// Variables (serveur seulement) : ENABLE_BANKING_APP_ID (identifiant de l'application) et
// ENABLE_BANKING_PRIVATE_KEY (cle privee .pem, collee telle quelle, en base64, ou avec des \n).

const BASE = 'https://api.enablebanking.com';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

export class ErreurBanque extends Error {
  constructor(message: string, public statut = 0, public code = '') { super(message); }
}

function clePrivee(): string | null {
  let v = (process.env.ENABLE_BANKING_PRIVATE_KEY || '').trim();
  if (!v) return null;
  if (!v.includes('BEGIN')) {
    try { v = Buffer.from(v, 'base64').toString('utf8').trim(); } catch { return null; }
  }
  return v.replace(/\\n/g, '\n');
}

const appId = () => (process.env.ENABLE_BANKING_APP_ID || '').trim().replace(/\\n$/, '');

export function banqueConfiguree(): boolean {
  return !!appId() && !!clePrivee();
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** Jeton signe (RS256) exige par Enable Banking a chaque appel ; valable 1 heure. */
export function jetonEnableBanking(maintenant = Math.floor(Date.now() / 1000), cle = clePrivee(), id = appId()): string {
  if (!cle || !id) throw new ErreurBanque('Connexion bancaire non configurée');
  const entete = b64url(JSON.stringify({ typ: 'JWT', alg: 'RS256', kid: id }));
  const corps = b64url(JSON.stringify({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: maintenant, exp: maintenant + 3600 }));
  const signe = createSign('RSA-SHA256');
  signe.update(`${entete}.${corps}`);
  return `${entete}.${corps}.${b64url(signe.sign(cle))}`;
}

async function appel(chemin: string, init: { method?: string; body?: Json } = {}): Promise<Json> {
  const r = await fetch(BASE + chemin, {
    method: init.method || 'GET',
    headers: { Authorization: `Bearer ${jetonEnableBanking()}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(25000),
  });
  const texte = await r.text();
  let data: Json = {};
  try { data = texte ? JSON.parse(texte) : {}; } catch { /* reponse non JSON */ }
  if (!r.ok) throw new ErreurBanque(String(data.message || data.error || `Erreur ${r.status}`).slice(0, 300), r.status, String(data.error || data.code || ''));
  return data;
}

export type BanqueDispo = { nom: string; pays: string; logo: string | null; bic: string | null; validiteMax: number; entreprise: boolean };

/** Banques disponibles dans un pays (code ISO a 2 lettres). */
export async function banquesDuPays(pays: string): Promise<BanqueDispo[]> {
  const p = String(pays || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(p)) throw new ErreurBanque('Pays invalide');
  const data = await appel(`/aspsps?country=${p}&service=AIS`);
  return (Array.isArray(data.aspsps) ? data.aspsps : []).map((a: Json) => ({
    nom: String(a.name || ''), pays: String(a.country || p), logo: a.logo ? String(a.logo) : null, bic: a.bic ? String(a.bic) : null,
    validiteMax: Number(a.maximum_consent_validity) || 90 * 86400,
    entreprise: !Array.isArray(a.psu_types) || a.psu_types.includes('business'),
  })).filter((b: BanqueDispo) => b.nom);
}

/** Debut de l'autorisation : renvoie le lien du site de la banque ou envoyer l'utilisateur. */
export async function demarrerAutorisation(o: { banque: string; pays: string; etat: string; retour: string; validiteSecondes: number; type: 'business' | 'personal' }): Promise<{ url: string; validJusqu: string }> {
  // 180 jours au plus (DSP2), jamais plus que ce que la banque accepte
  const secondes = Math.max(86400, Math.min(o.validiteSecondes || 90 * 86400, 180 * 86400));
  const validJusqu = new Date(Date.now() + secondes * 1000).toISOString();
  const data = await appel('/auth', {
    method: 'POST',
    body: { access: { valid_until: validJusqu }, aspsp: { name: o.banque, country: o.pays }, state: o.etat, redirect_url: o.retour, psu_type: o.type, language: 'fr' },
  });
  if (!data.url) throw new ErreurBanque('La banque n’a pas renvoyé de lien');
  return { url: String(data.url), validJusqu };
}

export type CompteSession = { uid: string; iban: string | null; nom: string | null; devise: string };

/** Fin de l'autorisation : le code renvoye par la banque ouvre une session de lecture. */
export async function ouvrirSession(code: string): Promise<{ sessionId: string; comptes: CompteSession[]; validJusqu: string | null }> {
  const data = await appel('/sessions', { method: 'POST', body: { code } });
  return {
    sessionId: String(data.session_id || ''),
    validJusqu: data.access?.valid_until ? String(data.access.valid_until) : null,
    comptes: (Array.isArray(data.accounts) ? data.accounts : []).map((a: Json) => ({
      uid: String(a.uid || ''), iban: a.account_id?.iban ? String(a.account_id.iban).replace(/\s/g, '').toUpperCase() : null,
      nom: a.details || a.name || a.product ? String(a.details || a.name || a.product).slice(0, 120) : null,
      devise: /^[A-Z]{3}$/.test(String(a.currency || '')) ? String(a.currency) : 'EUR',
    })).filter((c: CompteSession) => c.uid),
  };
}

export async function fermerSession(sessionId: string): Promise<void> {
  await appel(`/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
}

/** Solde comptable du compte (le plus fiable disponible). */
export async function soldeDuCompte(uid: string): Promise<{ montant: number; devise: string } | null> {
  const data = await appel(`/accounts/${encodeURIComponent(uid)}/balances`);
  const soldes: Json[] = Array.isArray(data.balances) ? data.balances : [];
  const ordre = ['CLBD', 'ITBD', 'XPCD', 'CLAV', 'ITAV', 'OPBD'];
  soldes.sort((a, b) => (ordre.indexOf(a.balance_type) + 99) % 99 - (ordre.indexOf(b.balance_type) + 99) % 99);
  const s = soldes[0];
  const montant = Number(s?.balance_amount?.amount);
  return s && Number.isFinite(montant) ? { montant, devise: String(s.balance_amount.currency || 'EUR') } : null;
}

/** Mouvements comptabilises depuis une date (toutes les pages, 30 au plus par securite). */
export async function mouvementsDuCompte(uid: string, depuis: string): Promise<Json[]> {
  const res: Json[] = [];
  let cle = '';
  for (let page = 0; page < 30; page++) {
    const q = new URLSearchParams({ date_from: depuis, transaction_status: 'BOOK' });
    if (cle) q.set('continuation_key', cle);
    const data = await appel(`/accounts/${encodeURIComponent(uid)}/transactions?${q}`);
    res.push(...(Array.isArray(data.transactions) ? data.transactions : []));
    cle = data.continuation_key ? String(data.continuation_key) : '';
    if (!cle) break;
  }
  return res;
}
