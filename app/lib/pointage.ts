// Pointage bancaire (etape 3b) : relier chaque mouvement de banque a son document
// (facture client, facture fournisseur, paiement prepare dans le Wallet).
// Le robot ne pointe seul que lorsqu'il est sur ; sinon il propose, avec ses raisons en francais.

export type TypeDoc = 'facture' | 'achat' | 'wallet';

export type DocPointable = {
  type: TypeDoc;
  id: string;
  numero: string | null;
  nom: string | null;
  montant: number; // signe attendu sur la banque : + entree, - sortie
  devise: string;
  date: string | null; // AAAA-MM-JJ
  echeance: string | null;
  dejaPaye: boolean; // deja marque paye (a la main ou par le Wallet) : pointer ne change rien d'autre
};

export type LignePointable = { montant: number; devise: string; date: string; libelle: string | null; contrepartie: string | null; reference: string | null };

export type Candidat = { type: TypeDoc; id: string; score: number; raisons: string[]; libelle: string; montant: number; dejaPaye: boolean };

export const SEUIL_AUTO = 85;
const ECART_AUTO = 25;

const MOTS_VIDES = new Set(['sarl', 'sas', 'sasu', 'eurl', 'scop', 'sci', 'snc', 'societe', 'ste', 'france', 'group', 'groupe', 'services', 'service', 'the', 'and', 'des', 'les', 'pour', 'compagnie', 'cie', 'ltd', 'inc', 'gmbh', 'prlv', 'sepa', 'virement', 'vir', 'paiement', 'carte', 'facture', 'client', 'fournisseur']);

const normal = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const compact = (s: unknown) => normal(s).replace(/[^a-z0-9]/g, '');
const jours = (a: string, b: string) => Math.round((new Date(a + 'T12:00:00Z').getTime() - new Date(b + 'T12:00:00Z').getTime()) / 86400000);
const fmt = (n: number) => Math.abs(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const NOMS_TYPE: Record<TypeDoc, string> = { facture: 'Facture client', achat: 'Facture fournisseur', wallet: 'Paiement Wallet' };

export function libelleDoc(d: DocPointable): string {
  return [NOMS_TYPE[d.type], d.numero, d.nom ? `— ${d.nom}` : ''].filter(Boolean).join(' ').slice(0, 160);
}

/** Note d'un document pour une ligne de banque (0 = impossible) et les raisons, lisibles par l'utilisateur. */
export function noter(l: LignePointable, d: DocPointable): Candidat | null {
  if (!l || !d || Math.sign(l.montant) !== Math.sign(d.montant) || !d.montant) return null;
  if (d.devise && l.devise && d.devise !== l.devise) return null;
  const raisons: string[] = [];
  let score = 0;
  const ecart = Math.abs(Math.abs(l.montant) - Math.abs(d.montant));
  if (ecart <= 0.01) { score += 60; raisons.push(`Montant identique (${fmt(l.montant)})`); }
  else if (ecart <= Math.min(5, Math.abs(d.montant) * 0.02)) { score += 25; raisons.push(`Montant proche : écart de ${fmt(ecart)} (frais bancaires ?)`); }
  else return null;

  const texte = compact([l.libelle, l.reference, l.contrepartie].join(' '));
  const num = compact(d.numero);
  if (num.length >= 3 && texte.includes(num)) { score += 30; raisons.push(`Le numéro ${d.numero} figure dans le libellé`); }
  else if (num.length >= 4) {
    // Numero souvent abrege par la banque : on garde la partie chiffree (ex. « FAC-2026-0042 » -> « 20260042 »)
    const chiffres = num.replace(/[^0-9]/g, '');
    if (chiffres.length >= 4 && texte.includes(chiffres)) { score += 20; raisons.push(`Les chiffres du numéro ${d.numero} figurent dans le libellé`); }
  }

  const mots = normal(d.nom).split(/[^a-z0-9]+/).filter(m => m.length >= 4 && !MOTS_VIDES.has(m));
  const texteMots = normal([l.libelle, l.contrepartie].join(' '));
  const trouve = mots.find(m => new RegExp(`(^|[^a-z0-9])${m}`).test(texteMots));
  if (trouve) { score += 15; raisons.push(`Le nom « ${d.nom} » apparaît`); }

  const ref = d.date || d.echeance;
  if (ref && l.date) {
    const delta = jours(l.date, ref);
    const limite = d.echeance ? Math.max(60, jours(d.echeance, ref) + 45) : 90;
    if (delta >= -5 && delta <= limite) { score += 10; raisons.push(`Date cohérente (${delta >= 0 ? `${delta} j après` : `${-delta} j avant`} le document)`); }
    else if (delta < -5) { score -= 30; raisons.push('Mouvement antérieur au document'); }
    else { score -= 10; raisons.push(`Mouvement ${delta} jours après le document`); }
  }
  if (d.dejaPaye) raisons.push('Déjà marqué payé : le pointage le confirme');
  return { type: d.type, id: d.id, score: Math.max(0, Math.min(100, score)), raisons, libelle: libelleDoc(d), montant: d.montant, dejaPaye: d.dejaPaye };
}

/** Candidats classes du plus probable au moins probable, et la decision : pointer seul ou proposer. */
export function proposer(l: LignePointable, docs: DocPointable[], max = 8): { candidats: Candidat[]; certain: Candidat | null } {
  const candidats = docs.map(d => noter(l, d)).filter((c): c is Candidat => !!c && c.score >= 25).sort((a, b) => b.score - a.score);
  const [premier, second] = candidats;
  const certain = premier && premier.score >= SEUIL_AUTO && (!second || second.score <= premier.score - ECART_AUTO) ? premier : null;
  return { candidats: candidats.slice(0, max), certain };
}

/**
 * Pointage de tout un lot : chaque document n'est attribue qu'a une seule ligne.
 * Si deux lignes revendiquent le meme document avec certitude, aucune ne le prend seule (doute).
 */
export function pointerLot<L extends LignePointable & { id: string }>(lignes: L[], docs: DocPointable[]): Map<string, { candidats: Candidat[]; certain: Candidat | null }> {
  const res = new Map<string, { candidats: Candidat[]; certain: Candidat | null }>();
  const revendique = new Map<string, number>();
  for (const l of lignes) {
    const p = proposer(l, docs);
    res.set(l.id, p);
    if (p.certain) { const k = `${p.certain.type}:${p.certain.id}`; revendique.set(k, (revendique.get(k) || 0) + 1); }
  }
  for (const p of res.values()) {
    if (p.certain && (revendique.get(`${p.certain.type}:${p.certain.id}`) || 0) > 1) p.certain = null;
  }
  return res;
}
