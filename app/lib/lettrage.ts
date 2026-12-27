// Lettrage (etape 3c « Xyra, ton propre comptable ») : relier sur les comptes de tiers (clients,
// fournisseurs, salaries, groupe) chaque facture a son reglement, par une meme lettre (AA, AB...).
// Calcule a la volee depuis les ecritures (rien a stocker), plus les choix du cabinet
// (table lettrages_manuels). Fichier sans dependance serveur : navigateur et serveur.
//
// Ordre (les premieres regles l'emportent) :
//  1. choix du cabinet : « lettrer » (lignes de total nul) et « delettrer » (le robot n'y touche plus) ;
//  2. annulation d'une ecriture (contre-passation) avec l'ecriture annulee ;
//  3. meme numero de piece (facture et son reglement) : lettre complete si le total est nul, partielle sinon ;
//  4. meme montant, une seule possibilite de chaque cote ;
//  5. reste du tiers de total nul (20 lignes au plus) : lettre ensemble.

import { comptesDuPlan, type PlanComptable } from './pays';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
export type EcritureLettrable = Ligne & { lignes_ecriture?: Ligne[] };
export type LettrageManuel = { id?: string; type: 'lettrer' | 'delettrer'; cles: string[]; compte?: string | null; compte_aux?: string | null; created_at?: string | null; created_by_email?: string | null };

export type LigneTiers = {
  cle: string; ligneId: string; ecritureId: string; compte: string; aux: string; libAux: string;
  date: string; journal: string; piece: string; libelle: string; sourceType: string;
  debit: number; credit: number; montant: number; // montant = debit - credit
};
export type Lettre = { lettre: string; date: string | null; partiel: boolean; mode: 'manuel' | 'annulation' | 'piece' | 'montant' | 'solde'; cles: string[]; reste: number };
export type CompteTiers = {
  compte: string; aux: string; libelle: string; categorie: Categorie;
  solde: number; nonLettrees: LigneTiers[]; lettres: (Lettre & { lignes: LigneTiers[] })[];
  delettrees: string[]; // cles des lignes mises a part par le cabinet
};
export type Categorie = 'clients' | 'fournisseurs' | 'personnel' | 'groupe';
export type ResultatLettrage = {
  parLigne: Map<string, { lettre: string; date: string | null; partiel: boolean }>; // par id de ligne d'ecriture
  tiers: CompteTiers[];
  manuelsIgnores: LettrageManuel[]; // choix du cabinet devenus impossibles (ligne disparue ou total non nul)
};

const r2 = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
const n = (v: unknown) => Number(v || 0);
const MAX_SOLDE = 20;

/** Prefixes des comptes de tiers du plan (411, 401, 421, 451 en France). */
export function prefixesTiers(plan: PlanComptable): Record<Categorie, string> {
  const K = comptesDuPlan(plan);
  return { clients: K.clients[0].slice(0, 3), fournisseurs: K.fournisseurs[0].slice(0, 3), personnel: K.personnel[0].slice(0, 3), groupe: K.groupe[0].slice(0, 3) };
}

/** Cle stable d'une ligne : survit au remplacement de l'ecriture (meme document = meme cle). */
export function cleLigne(e: EcritureLettrable, l: Ligne): string {
  const base = e.statut && e.statut !== 'active' ? `${e.cle}@${e.id}` : String(e.cle || e.id);
  return `${base}|${l.compte}|${l.compte_aux || ''}|${n(l.debit) - n(l.credit) >= 0 ? 'D' : 'C'}`;
}

/** Lettre numero i : AA, AB... ZZ, puis AAA... (minuscules pour un lettrage partiel). */
export function lettreNumero(i: number): string {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (i < 676) return A[Math.floor(i / 26)] + A[i % 26];
  const j = i - 676;
  return A[Math.floor(j / 676) % 26] + A[Math.floor(j / 26) % 26] + A[j % 26];
}

// Numero de piece utile pour relier : pas les pieces generiques des paiements sans reference
const pieceUtile = (p: string) => !!p && !/^(PAI|ENC|ACH|INTERCO|fournisseur|sortie|remboursement|note_frais|commission|transfert_sortant)$/i.test(p);

export function lettrer(ecritures: EcritureLettrable[], plan: PlanComptable, manuels: LettrageManuel[] = []): ResultatLettrage {
  const P = prefixesTiers(plan);
  const categorieDe = (c: string): Categorie | null => (Object.keys(P) as Categorie[]).find(k => c.startsWith(P[k])) || null;

  // Lignes de tiers, regroupees par compte + compte auxiliaire
  const groupes = new Map<string, LigneTiers[]>();
  const parId = new Map(ecritures.map(e => [String(e.id), e]));
  for (const e of ecritures) {
    for (const l of e.lignes_ecriture || []) {
      const compte = String(l.compte || '');
      if (!categorieDe(compte)) continue;
      const montant = r2(n(l.debit) - n(l.credit));
      if (!montant) continue;
      const lt: LigneTiers = {
        cle: cleLigne(e, l), ligneId: String(l.id ?? ''), ecritureId: String(e.id), compte, aux: String(l.compte_aux || ''), libAux: String(l.lib_aux || ''),
        date: String(e.date_piece || e.date_ecriture || '').slice(0, 10), journal: String(e.journal || ''), piece: String(e.piece_ref || '').trim(),
        libelle: String(e.libelle || ''), sourceType: String(e.source_type || ''), debit: r2(l.debit), credit: r2(l.credit), montant,
      };
      const k = `${compte}|${lt.aux}`;
      (groupes.get(k) || groupes.set(k, []).get(k)!).push(lt);
    }
  }

  const delettrees = new Set(manuels.filter(m => m.type === 'delettrer').flatMap(m => m.cles));
  const manuelsLettrer = manuels.filter(m => m.type === 'lettrer');
  const manuelsUtilises = new Set<LettrageManuel>();
  const parLigne: ResultatLettrage['parLigne'] = new Map();
  const tiers: CompteTiers[] = [];
  const compteurs = new Map<string, number>(); // lettres numerotees par compte (comme dans le FEC)

  for (const [k, lignes] of [...groupes.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    lignes.sort((a, b) => a.date.localeCompare(b.date) || a.cle.localeCompare(b.cle));
    const libres = new Set(lignes.map(l => l.cle));
    const parCle = new Map(lignes.map(l => [l.cle, l]));
    const groupesLettres: { mode: Lettre['mode']; cles: string[] }[] = [];
    const prendre = (cles: string[], mode: Lettre['mode']) => { cles.forEach(c => libres.delete(c)); groupesLettres.push({ mode, cles }); };
    const total = (cles: string[]) => r2(cles.reduce((s, c) => s + (parCle.get(c)?.montant || 0), 0));

    // 1. Choix du cabinet
    for (const m of manuelsLettrer) {
      if (!m.cles.length || !m.cles.every(c => libres.has(c))) continue;
      if (total(m.cles) !== 0) continue;
      prendre(m.cles, 'manuel');
      manuelsUtilises.add(m);
    }
    const auto = (c: string) => libres.has(c) && !delettrees.has(c);

    // 2. Contre-passation avec l'ecriture qu'elle annule
    for (const l of lignes) {
      if (!auto(l.cle) || l.sourceType !== 'contrepassation') continue;
      const annulee = parId.get(String(parId.get(l.ecritureId)?.source_id ?? ''));
      if (!annulee) continue;
      const paire = lignes.find(x => auto(x.cle) && x.ecritureId === String(annulee.id) && x.montant === -l.montant);
      if (paire) prendre([paire.cle, l.cle], 'annulation');
    }

    // 3. Meme numero de piece : une facture (ventes / achats) et ses reglements
    const parPiece = new Map<string, LigneTiers[]>();
    for (const l of lignes) if (auto(l.cle) && pieceUtile(l.piece)) (parPiece.get(l.piece) || parPiece.set(l.piece, []).get(l.piece)!).push(l);
    for (const ls of parPiece.values()) {
      if (ls.length < 2 || !ls.some(l => l.montant > 0) || !ls.some(l => l.montant < 0)) continue;
      if (!ls.some(l => ['VT', 'AC'].includes(l.journal))) continue;
      prendre(ls.map(l => l.cle), 'piece');
    }

    // 4. Meme montant, une seule possibilite de chaque cote
    const restants = () => lignes.filter(l => auto(l.cle));
    for (const l of restants()) {
      if (!auto(l.cle) || l.montant <= 0) continue;
      const memesDebits = restants().filter(x => x.montant === l.montant);
      const credits = restants().filter(x => x.montant === -l.montant);
      if (memesDebits.length === 1 && credits.length === 1) prendre([l.cle, credits[0].cle], 'montant');
    }

    // 5. Reste du tiers de total nul
    const reste = restants();
    if (reste.length >= 2 && reste.length <= MAX_SOLDE && total(reste.map(l => l.cle)) === 0) prendre(reste.map(l => l.cle), 'solde');

    // Lettres : une par groupe, dans l'ordre des dates, numerotees par compte
    const [compte, aux] = k.split('|');
    const lettres: CompteTiers['lettres'] = [];
    groupesLettres.sort((a, b) => (parCle.get(a.cles[0])?.date || '').localeCompare(parCle.get(b.cles[0])?.date || ''));
    for (const g of groupesLettres) {
      const i = compteurs.get(compte) || 0;
      compteurs.set(compte, i + 1);
      const rst = total(g.cles);
      const partiel = rst !== 0;
      const ls = g.cles.map(c => parCle.get(c)!).sort((a, b) => a.date.localeCompare(b.date));
      const lettre = partiel ? lettreNumero(i).toLowerCase() : lettreNumero(i);
      const date = partiel ? null : ls[ls.length - 1].date || null;
      for (const l of ls) if (l.ligneId) parLigne.set(l.ligneId, { lettre, date, partiel });
      lettres.push({ lettre, date, partiel, mode: g.mode, cles: g.cles, reste: rst, lignes: ls });
    }
    tiers.push({
      compte, aux, libelle: lignes.find(l => l.libAux)?.libAux || '', categorie: categorieDe(compte)!,
      solde: r2(lignes.reduce((s, l) => s + l.montant, 0)),
      nonLettrees: lignes.filter(l => libres.has(l.cle)),
      lettres, delettrees: lignes.filter(l => delettrees.has(l.cle) && libres.has(l.cle)).map(l => l.cle),
    });
  }
  return { parLigne, tiers, manuelsIgnores: manuelsLettrer.filter(m => !manuelsUtilises.has(m)) };
}

/** Lignes pas encore reliees qui meritent l'attention du cabinet (controles du robot). */
export function alertesLettrage(res: ResultatLettrage, aujourdhui: string) {
  const age = (d: string) => Math.round((new Date(aujourdhui).getTime() - new Date(d).getTime()) / 86400000);
  // Argent recu d'un client (ou rendu par un fournisseur) sans facture en face
  const encaissementsSansFacture: LigneTiers[] = [];
  const paiementsSansFacture: LigneTiers[] = [];
  const partielsAnciens: { tiers: CompteTiers; lettre: Lettre & { lignes: LigneTiers[] } }[] = [];
  for (const t of res.tiers) {
    for (const l of t.nonLettrees) {
      if (l.journal !== 'BQ') continue;
      if (t.categorie === 'clients' && l.montant < 0) encaissementsSansFacture.push(l);
      if (t.categorie === 'fournisseurs' && l.montant > 0) paiementsSansFacture.push(l);
    }
    for (const lt of t.lettres) {
      if (!lt.partiel) continue;
      const doc = lt.lignes.find(l => ['VT', 'AC'].includes(l.journal)) || lt.lignes[0];
      if (doc && age(doc.date) > 30) partielsAnciens.push({ tiers: t, lettre: lt });
    }
  }
  return { encaissementsSansFacture, paiementsSansFacture, partielsAnciens };
}

/** Resume par categorie pour l'ecran du cabinet. */
export function resumeLettrage(res: ResultatLettrage) {
  const cats: Categorie[] = ['clients', 'fournisseurs', 'personnel', 'groupe'];
  return cats.map(c => {
    const ts = res.tiers.filter(t => t.categorie === c);
    const lignes = ts.reduce((s, t) => s + t.nonLettrees.length + t.lettres.reduce((a, l) => a + l.lignes.length, 0), 0);
    const lettrees = ts.reduce((s, t) => s + t.lettres.filter(l => !l.partiel).reduce((a, l) => a + l.lignes.length, 0), 0);
    return { categorie: c, tiers: ts.length, lignes, lettrees, nonLettrees: ts.reduce((s, t) => s + t.nonLettrees.length, 0), taux: lignes ? Math.round((lettrees / lignes) * 100) : 100 };
  }).filter(x => x.tiers);
}
