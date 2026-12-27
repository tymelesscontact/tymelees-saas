// Factures attendues (etape 3e « Xyra, ton propre comptable »).
// Fichier sans dependance : navigateur et serveur.
//
// Chaque charge fixe (loyer, assurance, abonnement...) avec son fournisseur devient une facture que
// Xyra attend a chaque echeance (mois, trimestre ou annee). Le robot la coche seul quand la facture
// du fournisseur arrive dans Achats (meme fournisseur, montant proche, date autour de l'echeance).
// - Pas de facture mais un paiement a ce fournisseur vu a la banque : « payee sans facture : a demander ».
// - Pas de facture 7 jours apres l'echeance : « en retard » (le robot le signale, une relance est utile).
// - Il propose aussi d'ajouter les charges qu'il repere seul : meme fournisseur 3 mois sur les 6 derniers.

export type ChargeFixe = {
  id?: string | null;
  categorie?: string | null;
  libelle?: string | null;
  montant?: number | string | null;
  frequence?: string | null; // mensuelle | trimestrielle | annuelle | ponctuelle
  devise?: string | null;
  fournisseur?: string | null;
  jour_echeance?: number | string | null;
  premiere_echeance?: string | null; // AAAA-MM-JJ
  created_at?: string | null;
};
type Achat = { id?: string | null; fournisseur_nom?: string | null; numero?: string | null; date_facture?: string | null; created_at?: string | null; montant_ttc?: number | string | null; montant_ht?: number | string | null; devise?: string | null; statut?: string | null; type_document?: string | null };
type LigneBanque = { id?: string | null; date_operation?: string | null; montant?: number | string | null; devise?: string | null; libelle?: string | null; contrepartie?: string | null };

export type StatutAttendue = 'recue' | 'payee_sans_facture' | 'en_retard' | 'attendue' | 'a_venir';
export type Occurrence = {
  echeance: string;
  statut: StatutAttendue;
  achat?: { id: string; numero: string | null; date: string; montant: number } | null;
  paiement?: { id: string; date: string; montant: number; libelle: string } | null;
  ecartMontant?: number | null; // facture recue d'un montant different (plus de 10 %)
};
export type SuiviCharge = { id: string; libelle: string; fournisseur: string | null; montant: number; devise: string; frequence: string; suivie: boolean; occurrences: Occurrence[] };

const n = (v: unknown) => { const x = Number(v); return isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round(v * 100) / 100;
export const DELAI_RETARD_JOURS = 7;
export const TOLERANCE_MONTANT = 0.25; // une facture de consommation (electricite, telephone) varie
const PAS: Record<string, number> = { mensuelle: 1, trimestrielle: 3, annuelle: 12 };
const FENETRE: Record<string, number> = { mensuelle: 15, trimestrielle: 45, annuelle: 60 };
export const FREQUENCES = ['mensuelle', 'trimestrielle', 'annuelle', 'ponctuelle'] as const;

const sansAccents = (s: unknown) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const FORMES = /\b(sas|sasu|sarl|eurl|sa|sci|snc|ltd|gmbh|inc|cie|et cie|groupe|france)\b/g;
/** Nom de fournisseur comparable : minuscules, sans accents ni forme juridique ni ponctuation. */
export function cleFournisseurCharge(s: unknown) {
  return sansAccents(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(FORMES, ' ').replace(/\s+/g, '');
}
/** Meme fournisseur : l'un des noms contient l'autre (3 caracteres au moins). */
export function memeFournisseur(a: unknown, b: unknown) {
  const x = cleFournisseurCharge(a), y = cleFournisseurCharge(b);
  if (x.length < 3 || y.length < 3) return false;
  return x.includes(y) || y.includes(x);
}

const jours = (a: string, b: string) => Math.round((new Date(`${a}T12:00:00`).getTime() - new Date(`${b}T12:00:00`).getTime()) / 86400000);
const ajouterMois = (m: string, k: number) => { const [a, b] = m.split('-').map(Number); const t = a * 12 + (b - 1) + k; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
const dateDuMois = (m: string, jour: number) => { const [a, b] = m.split('-').map(Number); const der = new Date(a, b, 0).getDate(); return `${m}-${String(Math.min(Math.max(1, jour), der)).padStart(2, '0')}`; };

/** Jour d'echeance : saisi, sinon celui de la premiere echeance, sinon le 1er du mois. */
function jourDe(c: ChargeFixe) {
  const j = Math.round(n(c.jour_echeance));
  if (j >= 1 && j <= 31) return j;
  const p = String(c.premiere_echeance || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return Number(p.slice(8, 10));
  return 1;
}

/**
 * Echeances d'une charge, des 12 derniers mois jusqu'a la prochaine a venir.
 * depuis : jamais avant cette date (debut de la compta dans Xyra, creation de la charge).
 */
export function echeancesCharge(c: ChargeFixe, aujourdhui: string, depuis?: string | null): string[] {
  const pas = PAS[String(c.frequence || 'mensuelle')];
  if (!pas) return [];
  const jour = jourDe(c);
  const premiere = /^\d{4}-\d{2}-\d{2}$/.test(String(c.premiere_echeance || '')) ? String(c.premiere_echeance) : null;
  // Point de depart : 1re echeance saisie, sinon le mois de creation de la charge
  const depart = (premiere || String(c.created_at || aujourdhui).slice(0, 10)).slice(0, 7);
  const limiteBasse = [ajouterMois(aujourdhui.slice(0, 7), -11), depuis ? String(depuis).slice(0, 7) : ''].sort().pop() as string;
  const res: string[] = [];
  for (let m = depart, i = 0; i < 400; m = ajouterMois(m, pas), i++) {
    const d = dateDuMois(m, jour);
    if (m < limiteBasse) continue;
    if (premiere && d < premiere) continue;
    res.push(d);
    if (d > aujourdhui) break; // la prochaine echeance a venir, pas plus
  }
  return res;
}

const montantProche = (attendu: number, recu: number) => attendu > 0 && Math.abs(Math.abs(recu) - attendu) <= attendu * TOLERANCE_MONTANT;

/** Suivi des factures attendues de chaque charge fixe, a la date du jour. */
export function suivreFacturesAttendues(charges: ChargeFixe[], achats: Achat[], banque: LigneBanque[], aujourdhui: string, depuis?: string | null): SuiviCharge[] {
  const achatsUtiles = (achats || []).filter(a => a.id && !['rejetee', 'doublon'].includes(String(a.statut || '')) && a.type_document !== 'avoir' && n(a.montant_ttc) > 0);
  const pris = new Set<string>(), prisBq = new Set<string>();
  const res: SuiviCharge[] = [];
  const tri = [...(charges || [])].filter(c => c.id).sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  for (const c of tri) {
    const fournisseur = String(c.fournisseur || '').trim() || null;
    const montant = r2(n(c.montant)), devise = String(c.devise || 'EUR').toUpperCase(), frequence = String(c.frequence || 'mensuelle');
    const base = { id: String(c.id), libelle: [c.categorie, c.libelle].filter(Boolean).join(' — ') || 'Charge', fournisseur, montant, devise, frequence };
    if (!fournisseur || !PAS[frequence]) { res.push({ ...base, suivie: false, occurrences: [] }); continue; }
    const fenetre = FENETRE[frequence];
    const memeDevise = (d: unknown) => String(d || 'EUR').toUpperCase() === devise;
    const occurrences: Occurrence[] = [];
    for (const echeance of echeancesCharge(c, aujourdhui, depuis)) {
      // Facture du fournisseur autour de l'echeance, la plus proche en date, jamais prise deux fois
      const candidates = achatsUtiles.filter(a => !pris.has(String(a.id)) && memeFournisseur(a.fournisseur_nom, fournisseur)
        && Math.abs(jours(String(a.date_facture || a.created_at || '').slice(0, 10) || echeance, echeance)) <= fenetre
        && (!memeDevise(a.devise) || montantProche(montant, n(a.montant_ttc)) || montantProche(montant, n(a.montant_ht))))
        .sort((x, y) => Math.abs(jours(String(x.date_facture || x.created_at).slice(0, 10), echeance)) - Math.abs(jours(String(y.date_facture || y.created_at).slice(0, 10), echeance)));
      const a = candidates[0];
      if (a) {
        pris.add(String(a.id));
        const ttc = r2(n(a.montant_ttc));
        const ecart = memeDevise(a.devise) && montant > 0 && Math.abs(ttc - montant) > montant * 0.1 && Math.abs(n(a.montant_ht) - montant) > montant * 0.1 ? r2(ttc - montant) : null;
        occurrences.push({ echeance, statut: 'recue', achat: { id: String(a.id), numero: a.numero || null, date: String(a.date_facture || a.created_at || '').slice(0, 10), montant: ttc }, ecartMontant: ecart });
        continue;
      }
      if (echeance > aujourdhui) { occurrences.push({ echeance, statut: 'a_venir' }); continue; }
      // Pas de facture : un paiement a ce fournisseur vu a la banque ?
      const bq = (banque || []).filter(l => l.id && !prisBq.has(String(l.id)) && n(l.montant) < 0 && memeDevise(l.devise)
        && (memeFournisseur(l.contrepartie, fournisseur) || memeFournisseur(l.libelle, fournisseur))
        && Math.abs(jours(String(l.date_operation || '').slice(0, 10) || echeance, echeance)) <= fenetre && montantProche(montant, n(l.montant)))
        .sort((x, y) => Math.abs(jours(String(x.date_operation).slice(0, 10), echeance)) - Math.abs(jours(String(y.date_operation).slice(0, 10), echeance)))[0];
      if (bq) {
        prisBq.add(String(bq.id));
        occurrences.push({ echeance, statut: 'payee_sans_facture', paiement: { id: String(bq.id), date: String(bq.date_operation).slice(0, 10), montant: r2(Math.abs(n(bq.montant))), libelle: String(bq.contrepartie || bq.libelle || '') } });
        continue;
      }
      occurrences.push({ echeance, statut: jours(aujourdhui, echeance) > DELAI_RETARD_JOURS ? 'en_retard' : 'attendue' });
    }
    res.push({ ...base, suivie: true, occurrences });
  }
  return res;
}

/** Totaux : factures attendues echues, recues, en retard, payees sans facture. */
export function resumeAttendues(suivi: SuiviCharge[]) {
  const occ = suivi.flatMap(s => s.occurrences).filter(o => o.statut !== 'a_venir' && o.statut !== 'attendue');
  const recues = occ.filter(o => o.statut === 'recue').length;
  return {
    chargesSuivies: suivi.filter(s => s.suivie).length,
    chargesSansFournisseur: suivi.filter(s => !s.suivie).length,
    echues: occ.length, recues,
    enRetard: occ.filter(o => o.statut === 'en_retard').length,
    payeesSansFacture: occ.filter(o => o.statut === 'payee_sans_facture').length,
    pourcent: occ.length ? Math.round((recues / occ.length) * 100) : null,
  };
}

export type Suggestion = { cle: string; fournisseur: string; montant: number; devise: string; mois: number; source: 'achats' | 'banque'; jour: number };

/**
 * Charges que le robot repere seul : meme fournisseur au moins 3 mois differents sur les 6 derniers
 * (factures d'achat, sinon paiements a la banque), pas encore dans les charges ni ecarte.
 */
export function chargesSuggerees(charges: ChargeFixe[], achats: Achat[], banque: LigneBanque[], aujourdhui: string, ecartees: Set<string> = new Set()): Suggestion[] {
  const depuis = `${ajouterMois(aujourdhui.slice(0, 7), -5)}-01`;
  const connus = (charges || []).map(c => String(c.fournisseur || '').trim()).filter(Boolean);
  const groupes = new Map<string, { nom: string; devise: string; montants: number[]; mois: Set<string>; jours: number[]; source: 'achats' | 'banque' }>();
  const ajouter = (nom: string, devise: string, montant: number, date: string, source: 'achats' | 'banque') => {
    const cle = cleFournisseurCharge(nom);
    if (cle.length < 3 || date < depuis || date > aujourdhui) return;
    const g = groupes.get(cle) || { nom, devise, montants: [], mois: new Set<string>(), jours: [], source };
    if (g.source !== source) return; // une seule source par fournisseur (facture et paiement ne s'additionnent pas)
    g.montants.push(montant); g.mois.add(date.slice(0, 7)); g.jours.push(Number(date.slice(8, 10)));
    groupes.set(cle, g);
  };
  for (const a of achats || []) {
    if (['rejetee', 'doublon'].includes(String(a.statut || '')) || a.type_document === 'avoir' || !(n(a.montant_ttc) > 0) || !a.fournisseur_nom) continue;
    ajouter(String(a.fournisseur_nom), String(a.devise || 'EUR').toUpperCase(), n(a.montant_ttc), String(a.date_facture || a.created_at || '').slice(0, 10), 'achats');
  }
  const parFactures = new Set(groupes.keys());
  for (const l of banque || []) {
    const nom = String(l.contrepartie || '').trim();
    if (!nom || !(n(l.montant) < 0) || parFactures.has(cleFournisseurCharge(nom))) continue;
    ajouter(nom, String(l.devise || 'EUR').toUpperCase(), Math.abs(n(l.montant)), String(l.date_operation || '').slice(0, 10), 'banque');
  }
  const res: Suggestion[] = [];
  for (const [cle, g] of groupes) {
    if (g.mois.size < 3 || ecartees.has(cle) || connus.some(c => memeFournisseur(c, g.nom))) continue;
    const tries = [...g.montants].sort((a, b) => a - b);
    const mediane = tries[Math.floor(tries.length / 2)];
    // Montant regulier : la plupart des montants a 25 % de la mediane
    if (tries.filter(m => montantProche(mediane, m)).length < 3) continue;
    const jt = [...g.jours].sort((a, b) => a - b);
    res.push({ cle, fournisseur: g.nom, montant: r2(mediane), devise: g.devise, mois: g.mois.size, source: g.source, jour: jt[Math.floor(jt.length / 2)] });
  }
  return res.sort((a, b) => b.mois - a.mois || b.montant - a.montant).slice(0, 10);
}

