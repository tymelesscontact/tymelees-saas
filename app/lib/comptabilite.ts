// Comptabilite : journal, resultat, TVA et export FEC a partir des vraies donnees
// (factures, Wallet, notes de frais). Fichier sans dependance : navigateur et serveur.
//
// Regles retenues (a valider par l'expert-comptable, rappele dans l'interface) :
// - Resultat hors taxes : une facture compte pour son montant HT ; un encaissement Wallet sans
//   facture compte pour son montant ; la commission Xyra prelevee sur les encaissements et les
//   notes de frais validees (HT) sont des charges.
// - TVA collectee sur les encaissements (prestations de services) : factures payees seulement.
// - FEC (art. A47 A-1 du LPF) : 18 colonnes, separateur tabulation, montants avec virgule,
//   ecritures equilibrees et numerotees sans trou, nom de fichier SIRENFECAAAAMMJJ.txt.
// - Multi-devises : donneesEnDevise() ramene factures, Wallet et notes de frais dans la devise
//   de l'ecran / du fichier avant tout calcul. Une ecriture convertie garde son montant et sa
//   devise d'origine dans les colonnes Montantdevise / Idevise du FEC. Sans conversion (tout est
//   deja dans la bonne devise), les donnees sont rendues telles quelles : rien ne change.

import { refsFacturesDansWallet, type TxCA, type FactureCA } from './chiffreAffaires';
import { deviseTx, type CibleDevise } from './chiffreAffaires';
import { comptesDuPlan, deviseFacture, type CleCompte, type PlanComptable } from './pays';
import { achatComptabilise, paiementsWalletParAchat, achatPaye, codeFournisseur, compteDeCategorie, compteChargeValide, type FactureAchat } from './achats';
import { lettrer } from './lettrage';
import { ecrituresImmobilisations, immosParAchat, resultatImmobilisations, comptesDuBien, comptesImmoDuPlan, type Immobilisation } from './immobilisations';
import { debutCompta, ecritureOuverture, avantDebut, type OuvertureCompta } from './ouverture';
import { ecrituresTva, type DeclarationTva } from './tva';
import { ecrituresCloture, lignesANouveaux, type ClotureCompta } from './cloture';
export type { DeclarationTva } from './tva';
export type { ClotureCompta } from './cloture';
export type { OuvertureCompta } from './ouverture';

/** Mois en cours (AAAA-MM) : les dotations aux amortissements sont passees jusqu'a ce mois inclus. */
export const moisEnCours = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

export type TxCompta = TxCA & { id?: string | null; commission?: number | string | null; destinataire_nom?: string | null; facture_achat_id?: string | null };
/** Facture fournisseur (app/lib/achats.ts, etape 3a). */
export type FactureAchatCompta = FactureAchat;
export type FactureCompta = FactureCA & {
  id?: string | null;
  client_nom?: string | null;
  montant_ht?: number | string | null;
  montant_tva?: number | string | null;
  type_document?: string | null;
};
export type NoteFraisCompta = {
  devise?: string | null;
  date?: string | null;
  created_at?: string | null;
  statut?: string | null;
  montant?: number | string | null;
  tva_deductible?: number | string | null;
  tva?: number | string | null;
  compte_cpt?: string | null;
  marchand?: string | null;
  categorie?: string | null;
  employe?: string | null;
  payeur?: string | null;
};

/** Devise d'origine d'une donnee convertie, et la donnee d'origine (montants exacts avant conversion). */
type Origine = { _devise?: string; _src?: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Factures, lignes Wallet et notes de frais ramenees dans cible.vers, avant tout calcul.
 * Une donnee deja dans la bonne devise est rendue telle quelle (meme objet).
 * Note de frais : sa devise (EUR si absente).
 * Facture : TTC et TVA convertis, HT = TTC - TVA (ecriture toujours equilibree).
 */
export function donneesEnDevise<W extends TxCompta, F extends FactureCompta, N extends NoteFraisCompta>(
  wallet: W[], factures: F[], notes: N[], cible: CibleDevise,
): { wallet: W[]; factures: F[]; notes: N[] } {
  const vers = String(cible.vers || 'EUR').toUpperCase();
  const cv = (v: unknown, de: string) => arrondi(cible.conv(n(v), de, vers));
  return {
    wallet: (wallet || []).map(t => {
      const d = deviseTx(t);
      if (d === vers) return t;
      return { ...t, montant: cv(t.montant, d), commission: t.commission == null ? t.commission : cv(t.commission, d), devise: vers, _devise: d, _src: t };
    }),
    factures: (factures || []).map(f => {
      const d = deviseFacture(f);
      if (d === vers) return f;
      const ttc = cv(f.montant_ttc, d), tva = cv(f.montant_tva, d);
      return { ...f, montant_ttc: ttc, montant_tva: tva, montant_ht: arrondi(ttc - tva), tenant_snapshot: { ...(f.tenant_snapshot || {}), devise: vers }, _devise: d, _src: f };
    }),
    notes: (notes || []).map(nf => {
      const d = deviseTx(nf);
      if (d === vers) return nf;
      const tva = nf.tva_deductible != null ? 'tva_deductible' : 'tva';
      return { ...nf, montant: cv(nf.montant, d), [tva]: cv(tvaNoteFrais(nf), d), devise: vers, _devise: d, _src: nf };
    }),
  };
}

/** Factures fournisseurs ramenees dans cible.vers (HT = TTC - TVA, ecriture toujours equilibree). */
export function achatsEnDevise<A extends FactureAchatCompta>(achats: A[], cible: CibleDevise): A[] {
  const vers = String(cible.vers || 'EUR').toUpperCase();
  return (achats || []).map(a => {
    const d = String(a.devise || 'EUR').toUpperCase();
    if (d === vers) return a;
    const ttc = arrondi(cible.conv(n(a.montant_ttc), d, vers)), tva = arrondi(cible.conv(n(a.montant_tva), d, vers));
    return { ...a, montant_ttc: ttc, montant_tva: tva, montant_ht: arrondi(ttc - tva), devise: vers, _devise: d, _src: a };
  });
}

// --- Banque (etape 3b) : comptes bancaires et mouvements lus ou importes (banque_lignes) ---
export type CompteBanqueCompta = { id?: string | null; created_at?: string | null; libelle?: string | null; banque?: string | null; compte_comptable?: string | null };
export type LigneBanqueCompta = {
  id?: string | null; compte_id?: string | null; date_operation?: string | null; montant?: number | string | null; devise?: string | null;
  libelle?: string | null; contrepartie?: string | null; reference?: string | null; statut?: string | null;
  pointe_type?: string | null; pointe_id?: string | null; note?: string | null;
};
export type BanqueCompta = { comptes: CompteBanqueCompta[]; lignes: LigneBanqueCompta[] };
const SANS_BANQUE: BanqueCompta = { comptes: [], lignes: [] };

/** Numero de compte saisi a la main : chiffres seulement, classes 1 a 8. */
export const compteComptableValide = (v: unknown) => /^[1-8]\d{2,7}$/.test(String(v ?? '').trim());

/**
 * Compte comptable de chaque compte bancaire : celui choisi, sinon le suivant libre dans l'ordre
 * d'ajout (512100, 512200... en France). Le compte de banque du plan (512000) reste celui du Wallet.
 */
export function numerosComptesBanque(comptes: CompteBanqueCompta[], plan: PlanComptable = 'PCG'): Map<string, string> {
  const base = comptesDuPlan(plan).banque[0], prefixe = base.slice(0, 3);
  const res = new Map<string, string>(), pris = new Set<string>([base]);
  for (const c of comptes || []) {
    const v = String(c.compte_comptable ?? '').trim();
    if (c.id && compteComptableValide(v) && !pris.has(v)) { res.set(String(c.id), v); pris.add(v); }
  }
  let i = 1;
  for (const c of [...(comptes || [])].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')))) {
    if (!c.id || res.has(String(c.id))) continue;
    let v = '';
    do { v = prefixe + String(i * 100).padStart(3, '0'); i++; } while (pris.has(v));
    res.set(String(c.id), v); pris.add(v);
  }
  return res;
}

// Mouvement mis « sans document » : compte selon la raison choisie, sinon compte d'attente (le cabinet tranche)
const RAISONS_COMPTE: [RegExp, CleCompte][] = [[/frais bancaires/i, 'fraisBancaires'], [/virement entre mes comptes/i, 'virementsInternes'], [/^salaire/i, 'personnel'], [/^paiement de (la )?tva/i, 'tvaADecaisser'], [/imp[oô]t sur les soci[eé]t[eé]s/i, 'impotBenefices']];
export function compteSansDocument(note: unknown): CleCompte {
  const t = String(note || '').trim();
  return RAISONS_COMPTE.find(([re]) => re.test(t))?.[1] || 'attente';
}

/** Mouvements de banque ramenes dans cible.vers (montant d'origine garde pour le FEC). */
export function banqueEnDevise(banque: BanqueCompta | null | undefined, cible: CibleDevise): BanqueCompta {
  const vers = String(cible.vers || 'EUR').toUpperCase();
  if (!banque) return SANS_BANQUE;
  return {
    comptes: banque.comptes || [],
    lignes: (banque.lignes || []).map(l => {
      const d = String(l.devise || 'EUR').toUpperCase();
      if (d === vers) return l;
      return { ...l, montant: arrondi(cible.conv(n(l.montant), d, vers)), devise: vers, _devise: d, _src: l } as LigneBanqueCompta;
    }),
  };
}

export type LigneJournal = { date: string; libelle: string; montant: number; type: 'recette' | 'depense' };

const n = (v: unknown) => Number(v || 0);
const arrondi = (v: number) => Math.round(v * 100) / 100;
const STATUTS_SORTIE_PAYEE = ['viré', 'confirmé'];
// Une note remboursee reste une depense de l'entreprise : comptee comme une note validee
const noteComptee = (nf: NoteFraisCompta) => nf.statut === 'validé' || nf.statut === 'remboursé';

function factureEmise(f: FactureCompta) {
  return f.statut !== 'brouillon' && !!f.numero;
}
function tvaNoteFrais(nf: NoteFraisCompta) {
  return n(nf.tva_deductible ?? nf.tva);
}

/** Journal de la periode : recettes HT et depenses, chaque mouvement une seule fois. */
export function journalCompta(wallet: TxCompta[], factures: FactureCompta[], notes: NoteFraisCompta[], achats: FactureAchatCompta[] = [], banque: BanqueCompta = SANS_BANQUE, immos: Immobilisation[] = [], plan: PlanComptable = 'PCG', jusquAu: string = moisEnCours(), ouverture: OuvertureCompta = null): LigneJournal[] {
  const debut = debutCompta(ouverture);
  const refs = refsFacturesDansWallet(wallet);
  const lignes: LigneJournal[] = [];
  // Paiement Wallet d'une facture fournisseur comptabilisee : la depense est deja comptee par la facture (HT)
  const achatsComptes = new Set(achats.filter(a => a.id && achatComptabilise(a)).map(a => String(a.id)));
  for (const f of factures) {
    if (f.statut !== 'payée') continue;
    lignes.push({ date: String(f.date_emission || f.created_at || ''), libelle: `Facture ${f.numero || ''} — ${f.client_nom || ''}`.trim(), montant: n(f.montant_ht ?? f.montant_ttc), type: 'recette' });
  }
  for (const t of wallet) {
    const date = String(t.created_at || '');
    if (t.type === 'entree') {
      if (t.statut !== 'confirmé') continue;
      const estFacture = t.methode === 'stripe' && String(t.libelle || '').startsWith('Facture') && t.ref && refs.has(String(t.ref));
      // Le paiement d'une facture est deja compte par la facture (en HT).
      if (!estFacture) lignes.push({ date, libelle: String(t.libelle || 'Encaissement'), montant: n(t.montant), type: 'recette' });
      if (n(t.commission) > 0) lignes.push({ date, libelle: `Commission Xyra — ${t.libelle || ''}`.trim(), montant: n(t.commission), type: 'depense' });
    } else if (t.type === 'transfert_entrant' || t.type === 'transfert_sortant') {
      // Transfert entre societes du groupe : mouvement de tresorerie, ni recette ni depense
      continue;
    } else if (t.type === 'note_frais') {
      // Remboursement d'une note de frais : la depense est deja comptee par la note elle-meme
      continue;
    } else if (t.facture_achat_id && achatsComptes.has(String(t.facture_achat_id))) {
      continue;
    } else if (STATUTS_SORTIE_PAYEE.includes(String(t.statut))) {
      lignes.push({ date, libelle: String(t.libelle || t.destinataire_nom || t.type || 'Paiement'), montant: n(t.montant), type: 'depense' });
    }
  }
  // Facture d'un bien durable (immobilise, etape 3d) : pas une charge d'un coup, ses dotations le sont
  const biens = immosParAchat(immos);
  for (const a of achats) {
    if (!achatComptabilise(a) || (a.id && biens.has(String(a.id)))) continue;
    const ht = a.montant_ht != null ? n(a.montant_ht) : arrondi(n(a.montant_ttc) - n(a.montant_tva));
    lignes.push({ date: String(a.date_facture || a.created_at || ''), libelle: `${a.type_document === 'avoir' || n(a.montant_ttc) < 0 ? 'Avoir' : 'Facture'} fournisseur ${a.numero || ''} — ${a.fournisseur_nom || ''}`.replace(/\s+/g, ' ').trim(), montant: ht, type: 'depense' });
  }
  for (const nf of notes) {
    if (!noteComptee(nf)) continue;
    lignes.push({ date: String(nf.date || nf.created_at || ''), libelle: `Note de frais — ${nf.marchand || nf.categorie || ''}${nf.employe ? ' (' + nf.employe + ')' : ''}`, montant: arrondi(n(nf.montant) - tvaNoteFrais(nf)), type: 'depense' });
  }
  // Frais pris par la banque (mouvement « sans document », raison Frais bancaires) : une charge
  for (const l of banque.lignes || []) {
    if (l.statut !== 'ignoree' || compteSansDocument(l.note) !== 'fraisBancaires' || !n(l.montant)) continue;
    lignes.push({ date: String(l.date_operation || ''), libelle: `Frais bancaires — ${l.libelle || l.contrepartie || ''}`.trim(), montant: arrondi(-n(l.montant)), type: 'depense' });
  }
  if (immos.length) lignes.push(...resultatImmobilisations(immos, new Map(achats.filter(a => a.id && achatComptabilise(a)).map(a => [String(a.id), a])), plan, jusquAu, debut));
  // Bilan d'ouverture (etape 3e) : ce qui precede le debut de la compta dans Xyra est dans les soldes repris
  return lignes.filter(l => !avantDebut(l.date, debut)).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

/** TVA collectee sur les encaissements : factures payees (les avoirs negatifs se deduisent). */
export function tvaCollecteeEncaissee(factures: FactureCompta[]): number {
  return arrondi(factures.filter(f => f.statut === 'payée').reduce((a, f) => a + n(f.montant_tva), 0));
}

/**
 * TVA deductible des factures fournisseurs comptabilisees. Biens : deductible des la facture.
 * Services : deductible une fois paye (TVA sur les encaissements), paiement Wallet ou hors Wallet.
 */
export function tvaDeductibleAchats(achats: FactureAchatCompta[], wallet: TxCompta[] = []): number {
  const payes = paiementsWalletParAchat(wallet);
  return arrondi(achats.filter(a => achatComptabilise(a) && (a.nature === 'biens' || achatPaye(a, payes))).reduce((s, a) => s + n(a.montant_tva), 0));
}

/** TVA deductible des notes de frais validees. */
export function tvaDeductibleNotes(notes: NoteFraisCompta[]): number {
  return arrondi(notes.filter(noteComptee).reduce((a, nf) => a + tvaNoteFrais(nf), 0));
}

// ── FEC ─────────────────────────────────────────────────────────────────────

// o = montant de la ligne dans la devise d'origine (seulement pour une donnee convertie)
type Ligne = { compte: string; libCompte: string; aux?: string; libAux?: string; debit: number; credit: number; o?: number };
// source = document d'origine (type + id), pour enregistrer l'ecriture en base (app/api/comptabilite)
type Ecriture = { journal: 'VT' | 'BQ' | 'AC' | 'OD' | 'AN'; libJournal: string; date: Date; piece: string; libelle: string; lignes: Ligne[]; origine?: Origine; source?: { type: string; id: string } };

const JOURNAUX = { VT: 'Ventes', BQ: 'Banque', AC: 'Achats', OD: 'Operations diverses', AN: 'A-nouveaux' } as const;
// Comptes du paiement sortant, selon le plan comptable (PCG par defaut)
const cleSortie: Record<string, CleCompte> = { commission: 'commissions', fournisseur: 'achats', remboursement: 'rabais', transfert_sortant: 'groupe', note_frais: 'personnel' };

function codeClient(nom: string) {
  const base = nom.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  return 'C' + (base || 'DIVERS');
}

function ecrituresFEC(wallet: TxCompta[], factures: FactureCompta[], notes: NoteFraisCompta[], plan: PlanComptable = 'PCG', achats: FactureAchatCompta[] = [], banque: BanqueCompta = SANS_BANQUE, immos: Immobilisation[] = [], jusquAu: string = moisEnCours(), ouverture: OuvertureCompta = null, declarations: DeclarationTva[] = [], clotures: ClotureCompta[] = []): Ecriture[] {
  const K = comptesDuPlan(plan);
  const cp = (cle: CleCompte) => ({ compte: K[cle][0], libCompte: K[cle][1] });
  const ecritures: Ecriture[] = [];
  const parNumero = new Map(factures.filter(f => f.numero).map(f => [String(f.numero), f]));
  const refs = refsFacturesDansWallet(wallet);
  // Donnee convertie : memes calculs sur la donnee d'origine, pour Montantdevise (montant exact, jamais recalcule)
  const src = (r: unknown) => (r as Origine)._src;
  const ab = (v: number | undefined) => (v === undefined ? undefined : Math.abs(v));
  const sourceDe = (type: string, r: unknown) => ({ type, id: String((r as { id?: unknown })?.id ?? '') });
  const achatsParId = new Map(achats.filter(a => a.id && achatComptabilise(a)).map(a => [String(a.id), a]));

  // Banque (etape 3b) : un document relie a un mouvement de banque passe sur le compte de CETTE banque
  // (512100, 512200...), a la date du mouvement. Sans mouvement relie, rien ne change (512000).
  const numeros = numerosComptesBanque(banque.comptes, plan);
  const comptesBanque = new Map((banque.comptes || []).map(c => [String(c.id), c]));
  const cpBanque = (l?: LigneBanqueCompta) => {
    const num = l ? numeros.get(String(l.compte_id)) : undefined;
    if (!num) return cp('banque');
    const c = comptesBanque.get(String(l!.compte_id));
    return { compte: num, libCompte: `Banque ${c?.libelle || c?.banque || ''}`.trim().slice(0, 60) };
  };
  const pointees = new Map<string, LigneBanqueCompta>();
  for (const l of banque.lignes || []) if (l.id && l.statut === 'pointee' && l.pointe_type && l.pointe_id) pointees.set(`${l.pointe_type}:${l.pointe_id}`, l);
  const utilisees = new Set<string>();
  const ligneDe = (type: string, id: unknown) => {
    const l = id ? pointees.get(`${type}:${id}`) : undefined;
    if (l && !utilisees.has(String(l.id))) { utilisees.add(String(l.id)); return l; }
    return undefined;
  };
  const dateDe = (l: LigneBanqueCompta | undefined, defaut: Date) => (l?.date_operation ? new Date(`${String(l.date_operation).slice(0, 10)}T12:00:00`) : defaut);

  // Ventes : chaque facture emise (et chaque avoir) a sa date d'emission.
  for (const f of factures) {
    if (!factureEmise(f)) continue;
    const ttc = n(f.montant_ttc), tva = n(f.montant_tva), ht = f.montant_ht != null ? n(f.montant_ht) : arrondi(ttc - tva);
    const client = f.client_nom || 'Client';
    const avoir = ttc < 0;
    const s = src(f), ttcO = s ? n(s.montant_ttc) : undefined, tvaO = s ? n(s.montant_tva) : undefined;
    const htO = s ? (s.montant_ht != null ? n(s.montant_ht) : arrondi((ttcO as number) - (tvaO as number))) : undefined;
    const lignes: Ligne[] = [
      { ...cp('clients'), aux: codeClient(client), libAux: client, debit: avoir ? 0 : ttc, credit: avoir ? -ttc : 0, o: ab(ttcO) },
      { ...cp('ventes'), debit: avoir ? -ht : 0, credit: avoir ? 0 : ht, o: ab(htO) },
    ];
    if (tva !== 0) lignes.push({ ...cp('tvaCollectee'), debit: avoir ? -tva : 0, credit: avoir ? 0 : tva, o: ab(tvaO) });
    ecritures.push({ journal: 'VT', libJournal: JOURNAUX.VT, date: new Date(f.date_emission || f.created_at || 0), piece: String(f.numero), libelle: `${avoir ? 'Avoir' : 'Facture'} ${f.numero} ${client}`, lignes, origine: f as Origine, source: sourceDe('facture', f) });
  }

  // Banque : encaissements du Wallet.
  for (const t of wallet) {
    if (t.type !== 'entree' || t.statut !== 'confirmé') continue;
    const brut = n(t.montant), commission = n(t.commission), net = arrondi(brut - commission);
    const facture = t.ref && refs.has(String(t.ref)) ? parNumero.get(String(t.ref)) : undefined;
    const s = src(t), brutO = s ? n(s.montant) : undefined, commO = s ? n(s.commission) : undefined;
    const netO = s ? arrondi((brutO as number) - (commO as number)) : undefined;
    const lb = ligneDe('wallet', t.id) || (facture ? ligneDe('facture', facture.id) : undefined);
    const lignes: Ligne[] = [{ ...cpBanque(lb), debit: net, credit: 0, o: ab(netO) }];
    if (commission > 0) lignes.push({ ...cp('fraisEncaissement'), debit: commission, credit: 0, o: ab(commO) });
    if (facture) {
      const client = facture.client_nom || 'Client';
      lignes.push({ ...cp('clients'), aux: codeClient(client), libAux: client, debit: 0, credit: brut, o: ab(brutO) });
    } else {
      lignes.push({ ...cp('ventes'), debit: 0, credit: brut, o: ab(brutO) });
    }
    ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: dateDe(lb, new Date(t.created_at || 0)), piece: String(t.ref || t.libelle || 'ENC').slice(0, 30), libelle: String(t.libelle || 'Encaissement'), lignes, origine: t as Origine, source: sourceDe('encaissement', t) });
  }

  // Banque : factures payees hors Wallet (virement recu, passees "payee" a la main).
  for (const f of factures) {
    if (f.statut !== 'payée' || !f.numero || refs.has(String(f.numero))) continue;
    const ttc = n(f.montant_ttc), client = f.client_nom || 'Client';
    const ttcO = src(f) ? ab(n(src(f).montant_ttc)) : undefined;
    // Relie a un mouvement de banque : la date et la banque sont celles du mouvement (plus « a pointer »)
    const lb = ligneDe('facture', f.id);
    ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: dateDe(lb, new Date(f.date_emission || f.created_at || 0)), piece: String(f.numero), libelle: `Reglement ${f.numero} ${client}`, lignes: [
      { ...cpBanque(lb), debit: ttc, credit: 0, o: ttcO },
      { ...cp('clients'), aux: codeClient(client), libAux: client, debit: 0, credit: ttc, o: ttcO },
    ], origine: f as Origine, source: sourceDe(lb ? 'reglement_banque' : 'reglement', f) });
  }

  // Banque : paiements sortants executes.
  for (const t of wallet) {
    // Le statut du Wallet reste la reference : un virement relie mais encore « a virer » reste en attente
    if (t.type === 'entree' || !STATUTS_SORTIE_PAYEE.includes(String(t.statut))) continue;
    if (t.type === 'transfert_entrant') {
      const lbt = ligneDe('wallet', t.id);
      // Argent recu d'une societe du groupe : banque au debit, compte courant groupe au credit
      const mt = n(t.montant), mtO = src(t) ? ab(n(src(t).montant)) : undefined;
      ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: dateDe(lbt, new Date(t.created_at || 0)), piece: String(t.ref || 'INTERCO').slice(0, 30), libelle: String(t.libelle || 'Transfert groupe recu'), lignes: [
        { ...cpBanque(lbt), debit: mt, credit: 0, o: mtO },
        { ...cp('groupe'), debit: 0, credit: mt, o: mtO },
      ], origine: t as Origine, source: sourceDe('transfert', t) });
      continue;
    }
    const m = n(t.montant), mO = src(t) ? ab(n(src(t).montant)) : undefined;
    // Reglement d'une facture fournisseur comptabilisee : solde la dette fournisseur (401), pas une nouvelle charge
    const achat = t.facture_achat_id ? achatsParId.get(String(t.facture_achat_id)) : undefined;
    const lb = ligneDe('wallet', t.id) || (achat ? ligneDe('achat', achat.id) : undefined);
    const dateSortie = dateDe(lb, new Date(t.created_at || 0));
    if (achat) {
      const nomF = achat.fournisseur_nom || t.destinataire_nom || 'Fournisseur';
      ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: dateSortie, piece: String(achat.numero || t.ref || 'PAI').slice(0, 30), libelle: `Reglement ${achat.numero || ''} ${nomF}`.replace(/\s+/g, ' ').trim(), lignes: [
        { ...cp('fournisseurs'), aux: codeFournisseur(nomF), libAux: nomF, debit: m, credit: 0, o: mO },
        { ...cpBanque(lb), debit: 0, credit: m, o: mO },
      ], origine: t as Origine, source: sourceDe('paiement', t) });
      continue;
    }
    const [compte, libCompte] = K[cleSortie[String(t.type)] || 'chargesDiverses'];
    // Remboursement d'une note de frais : solde la dette envers le salarie (meme compte auxiliaire que la note)
    const aux = t.type === 'note_frais' ? { aux: codeClient(t.destinataire_nom || 'SALARIE').replace(/^C/, 'S'), libAux: t.destinataire_nom || 'Salarie' } : {};
    ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: dateSortie, piece: String(t.ref || t.type || 'PAI').slice(0, 30), libelle: String(t.libelle || t.destinataire_nom || t.type || 'Paiement'), lignes: [
      { compte, libCompte, ...aux, debit: m, credit: 0, o: mO },
      { ...cpBanque(lb), debit: 0, credit: m, o: mO },
    ], origine: t as Origine, source: sourceDe('paiement', t) });
  }

  // Achats : notes de frais validees ou remboursees (dues au salarie si avancees par lui).
  for (const nf of notes) {
    if (!noteComptee(nf)) continue;
    const ttc = n(nf.montant), tva = tvaNoteFrais(nf), ht = arrondi(ttc - tva);
    // Le compte choisi sur la note de frais est un compte du PCG : repris seulement pour le PCG
    const compteCharge = plan === 'PCG' && /^6\d{2,}/.test(String(nf.compte_cpt || '')) ? String(nf.compte_cpt).padEnd(6, '0').slice(0, 8) : K.fraisDefaut[0];
    const parSalarie = (nf.payeur || 'salarie') === 'salarie';
    const s = src(nf), ttcO = s ? n(s.montant) : undefined, tvaO = s ? tvaNoteFrais(s) : undefined;
    const htO = s ? arrondi((ttcO as number) - (tvaO as number)) : undefined;
    const lignes: Ligne[] = [{ compte: compteCharge, libCompte: nf.categorie || 'Frais', debit: ht, credit: 0, o: ab(htO) }];
    if (tva > 0) lignes.push({ ...cp('tvaDeductible'), debit: tva, credit: 0, o: ab(tvaO) });
    lignes.push(parSalarie
      ? { ...cp('personnel'), aux: codeClient(nf.employe || 'SALARIE').replace(/^C/, 'S'), libAux: nf.employe || 'Salarie', debit: 0, credit: ttc, o: ab(ttcO) }
      : { ...cp('banque'), debit: 0, credit: ttc, o: ab(ttcO) });
    ecritures.push({ journal: 'AC', libJournal: JOURNAUX.AC, date: new Date(nf.date || nf.created_at || 0), piece: `NDF-${String(nf.date || '').slice(0, 10)}`, libelle: `Note de frais ${nf.marchand || nf.categorie || ''}`.trim(), lignes, origine: nf as Origine, source: sourceDe('note', nf) });
  }

  // Achats : factures fournisseurs comptabilisees (charge HT + TVA deductible / dette fournisseur TTC).
  const payesWallet = paiementsWalletParAchat(wallet);
  const biens = immosParAchat(immos);
  for (const a of achatsParId.values()) {
    const ttc = n(a.montant_ttc), tva = n(a.montant_tva), ht = a.montant_ht != null ? n(a.montant_ht) : arrondi(ttc - tva);
    const avoir = ttc < 0;
    const nomF = a.fournisseur_nom || 'Fournisseur';
    // Bien durable immobilise (etape 3d) : la facture entre a l'actif (compte du bien, TVA sur immobilisations)
    const bien = biens.get(String(a.id));
    const [compteCharge, libCharge] = bien ? comptesDuBien(bien, plan).immo : compteChargeValide(a.compte_charge) ? [String(a.compte_charge).trim(), a.lib_compte || 'Charge'] : compteDeCategorie(a.categorie, plan);
    const tvaCompte = bien ? { compte: comptesImmoDuPlan(plan).tvaImmo[0], libCompte: comptesImmoDuPlan(plan).tvaImmo[1] } : cp('tvaDeductible');
    const s = src(a), ttcO = s ? n(s.montant_ttc) : undefined, tvaO = s ? n(s.montant_tva) : undefined;
    const htO = s ? (s.montant_ht != null ? n(s.montant_ht) : arrondi((ttcO as number) - (tvaO as number))) : undefined;
    const lignes: Ligne[] = [{ compte: compteCharge, libCompte: libCharge, debit: avoir ? 0 : ht, credit: avoir ? -ht : 0, o: ab(htO) }];
    if (tva !== 0) lignes.push({ ...tvaCompte, debit: avoir ? 0 : tva, credit: avoir ? -tva : 0, o: ab(tvaO) });
    lignes.push({ ...cp('fournisseurs'), aux: codeFournisseur(nomF), libAux: nomF, debit: avoir ? -ttc : 0, credit: avoir ? 0 : ttc, o: ab(ttcO) });
    const piece = String(a.numero || 'ACH').slice(0, 30);
    ecritures.push({ journal: 'AC', libJournal: JOURNAUX.AC, date: new Date(a.date_facture || a.created_at || 0), piece, libelle: `${avoir ? 'Avoir' : 'Facture'} ${a.numero || ''} ${nomF}`.replace(/\s+/g, ' ').trim(), lignes, origine: a as Origine, source: sourceDe('achat', a) });
    // Reglee hors Wallet (virement fait depuis la banque, marque « payee » a la main) : a pointer avec le releve
    if (a.statut === 'payee' && !payesWallet.has(String(a.id))) {
      const m = Math.abs(ttc), mO = ttcO === undefined ? undefined : Math.abs(ttcO);
      const lb = ligneDe('achat', a.id);
      ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: dateDe(lb, new Date(a.date_paiement || a.date_facture || a.created_at || 0)), piece, libelle: `${avoir ? 'Remboursement' : 'Reglement'} ${a.numero || ''} ${nomF}`.replace(/\s+/g, ' ').trim(), lignes: avoir ? [
        { ...cpBanque(lb), debit: m, credit: 0, o: mO },
        { ...cp('fournisseurs'), aux: codeFournisseur(nomF), libAux: nomF, debit: 0, credit: m, o: mO },
      ] : [
        { ...cp('fournisseurs'), aux: codeFournisseur(nomF), libAux: nomF, debit: m, credit: 0, o: mO },
        { ...cpBanque(lb), debit: 0, credit: m, o: mO },
      ], origine: a as Origine, source: sourceDe(lb ? 'reglement_achat_banque' : 'reglement_achat', a) });
    }
  }

  // Banque : chaque mouvement qui n'est relie a aucun document comptabilise ci-dessus.
  // A pointer -> compte d'attente (il en sort des qu'il est relie) ; sans document -> compte de la raison.
  for (const l of banque.lignes || []) {
    if (!l.id || utilisees.has(String(l.id)) || !numeros.has(String(l.compte_id))) continue;
    const m = n(l.montant);
    if (!m || !l.date_operation) continue;
    const contre = cp(l.statut === 'ignoree' ? compteSansDocument(l.note) : 'attente');
    const mt = Math.abs(m), s = src(l), mO = s ? Math.abs(n(s.montant)) : undefined;
    const banqueL = cpBanque(l);
    ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: dateDe(l, new Date(0)), piece: String(l.reference || `BQ-${String(l.date_operation).slice(0, 10)}`).slice(0, 30), libelle: String(l.libelle || l.contrepartie || 'Mouvement bancaire').slice(0, 200), lignes: m > 0 ? [
      { ...banqueL, debit: mt, credit: 0, o: mO },
      { ...contre, debit: 0, credit: mt, o: mO },
    ] : [
      { ...contre, debit: mt, credit: 0, o: mO },
      { ...banqueL, debit: 0, credit: mt, o: mO },
    ], origine: l as Origine, source: sourceDe('banque', l) });
  }

  // Declarations de TVA deposees (etape 4a) : TVA collectee et deductible soldees vers la TVA a payer ou le credit
  for (const e of ecrituresTva(declarations, plan)) ecritures.push({ ...e, lignes: e.lignes.map(l => ({ ...l })) });

  // Cloture de l'exercice (etape 4b) : inventaire au 31/12 et son extourne, impot, affectation du resultat
  for (const e of ecrituresCloture(clotures, plan)) ecritures.push({ ...e, lignes: e.lignes.map(l => ({ ...l })) });

  // Immobilisations (etape 3d) : entree des biens saisis sans facture, dotations du mois, ventes et mises au rebut
  const debut = debutCompta(ouverture);
  for (const e of ecrituresImmobilisations(immos, achatsParId, plan, jusquAu, debut)) ecritures.push({ ...e, lignes: e.lignes.map(l => ({ ...l })) });
  if (!debut) return ecritures;
  // Bilan d'ouverture (etape 3e) : a-nouveaux au jour de debut, rien de ce qui precede (deja dans les soldes repris)
  const debutDate = new Date(`${debut}T00:00:00`);
  const res = ecritures.filter(e => isNaN(e.date.getTime()) || e.date >= debutDate);
  const an = ecritureOuverture(ouverture, immos, achatsParId, plan);
  if (an) res.unshift({ ...an, lignes: an.lignes.map(l => ({ compte: l.compte, libCompte: l.libCompte, aux: l.aux, libAux: l.libAux, debit: l.debit, credit: l.credit })) });
  return res;
}

const champ = (s: unknown) => String(s ?? '').replace(/[\t\r\n|]+/g, ' ').trim();
const montantFEC = (v: number) => arrondi(v).toFixed(2).replace('.', ',');
const dateFEC = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

export const ENTETE_FEC = ['JournalCode', 'JournalLib', 'EcritureNum', 'EcritureDate', 'CompteNum', 'CompteLib', 'CompAuxNum', 'CompAuxLib', 'PieceRef', 'PieceDate', 'EcritureLib', 'Debit', 'Credit', 'EcritureLet', 'DateLet', 'ValidDate', 'Montantdevise', 'Idevise'];

/** Contenu du FEC d'une annee civile + nom de fichier reglementaire. */
export function genererFEC(wallet: TxCompta[], factures: FactureCompta[], notes: NoteFraisCompta[], annee: number, siren?: string | null, plan: PlanComptable = 'PCG', nomSociete?: string | null, achats: FactureAchatCompta[] = [], banque: BanqueCompta = SANS_BANQUE, immos: Immobilisation[] = [], jusquAu: string = moisEnCours(), ouverture: OuvertureCompta = null, declarations: DeclarationTva[] = [], clotures: ClotureCompta[] = []) {
  const debut = new Date(annee, 0, 1), fin = new Date(annee + 1, 0, 1);
  const toutes = ecrituresFEC(wallet, factures, notes, plan, achats, banque, immos, jusquAu, ouverture, declarations, clotures)
    .filter(e => !isNaN(e.date.getTime()))
    .map(e => ({ ...e, lignes: e.lignes.filter(l => arrondi(l.debit) !== 0 || arrondi(l.credit) !== 0) }))
    .filter(e => e.lignes.length >= 2);
  // Lettrage (etape 3c) sur toutes les annees : une facture de decembre payee en janvier reste reliee
  const lettres = lettrer(toutes.map((e, i) => ({
    id: `e${i}`, cle: e.source ? `${e.journal}:${e.source.type}:${e.source.id}` : `e${i}`, source_type: e.source?.type || '', statut: 'active',
    journal: e.journal, date_ecriture: dateISO(e.date), piece_ref: e.piece, libelle: e.libelle,
    lignes_ecriture: e.lignes.map((l, k) => ({ id: `e${i}l${k}`, compte: l.compte, compte_aux: l.aux || null, lib_aux: l.libAux || null, debit: l.debit, credit: l.credit })),
  })), plan).parLigne;
  const indexDe = new Map(toutes.map((e, i) => [e, i]));
  // A-nouveaux (etape 4b) : soldes des comptes de bilan au 31/12 precedent et resultats des annees passees
  const lignesAN = lignesANouveaux(toutes.filter(e => e.date < debut).flatMap(e => e.lignes.map(l => ({ annee: e.date.getFullYear(), compte: l.compte, libCompte: l.libCompte, aux: l.aux, libAux: l.libAux, debit: l.debit, credit: l.credit }))), annee, plan);
  const reprise: Ecriture[] = lignesAN.length >= 2 ? [{ journal: 'AN', libJournal: JOURNAUX.AN, date: new Date(annee, 0, 1, 12), piece: `AN-${annee}`, libelle: `A-nouveaux au 01/01/${annee}`, lignes: lignesAN }] : [];
  const ecritures = [...reprise, ...toutes
    .filter(e => e.date >= debut && e.date < fin)]
    // Les a-nouveaux ouvrent l'exercice (A47 A-1 : reprise des soldes en tete du fichier)
    .sort((a, b) => (a.journal === 'AN' ? 0 : 1) - (b.journal === 'AN' ? 0 : 1) || a.date.getTime() - b.date.getTime());

  const lignes = [ENTETE_FEC.join('\t')];
  let desequilibres = 0;
  // Les a-nouveaux ont leur propre numero (AN{annee}000001, comme le FEC du cabinet) : les numeros
  // des autres ecritures restent ceux d'avant la cloture
  const decalage = reprise.length;
  ecritures.forEach((e, i) => {
    const num = e.journal === 'AN' ? `AN${annee}000001` : `${e.journal}${String(i + 1 - decalage).padStart(6, '0')}`;
    const d = dateFEC(e.date);
    const totalD = arrondi(e.lignes.reduce((a, l) => a + l.debit, 0));
    const totalC = arrondi(e.lignes.reduce((a, l) => a + l.credit, 0));
    if (totalD !== totalC) desequilibres++;
    // Ecriture convertie : montant et devise d'origine de chaque ligne (vides sinon, comme avant)
    const devOrigine = e.origine?._devise && e.origine._src ? e.origine._devise : null;
    e.lignes.forEach((l, k) => {
      const conv = devOrigine && l.o !== undefined;
      const lt = lettres.get(`e${indexDe.get(e)}l${k}`);
      lignes.push([e.journal, e.libJournal, num, d, l.compte, l.libCompte, l.aux || '', l.libAux || '', e.piece, d, e.libelle, montantFEC(l.debit), montantFEC(l.credit), lt?.lettre || '', lt?.date ? lt.date.replace(/-/g, '') : '', d, conv ? montantFEC(l.o as number) : '', conv ? devOrigine : ''].map(champ).join('\t'));
    });
  });
  const sirenPropre = String(siren || '').replace(/\D/g, '').slice(0, 9);
  return {
    contenu: lignes.join('\r\n') + '\r\n',
    // France : nom reglementaire du FEC. Autres pays : journal au meme format, nomme par plan et par societe
    nomFichier: plan === 'PCG'
      ? `${sirenPropre.length === 9 ? sirenPropre : '000000000'}FEC${annee}1231.txt`
      : `Journal-${plan}-${String(nomSociete || 'societe').normalize('NFD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'societe'}-${annee}.txt`,
    nbEcritures: ecritures.length,
    desequilibres,
    sirenManquant: plan === 'PCG' && sirenPropre.length !== 9,
  };
}

// --- Enregistrement en base (etape 1 « Xyra, ton propre comptable ») ---

export type LigneEnregistrable = { compte: string; libCompte: string; aux: string | null; libAux: string | null; debit: number; credit: number; montantDevise: number | null; deviseOrigine: string | null };
export type EcritureEnregistrable = {
  cle: string; sourceType: string; sourceId: string; journal: Ecriture['journal'];
  date: string; periode: string; piece: string; libelle: string; empreinte: string; lignes: LigneEnregistrable[];
};

const dateISO = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Empreinte courte et stable (sans dependance, navigateur et serveur)
function hacher(s: string) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * Ecritures a enregistrer en base : les memes que le FEC (memes filtres), chacune reliee a son
 * document d'origine. L'empreinte est calculee sur les montants d'origine : un simple changement
 * de taux de change ne fait pas croire qu'un document a change.
 */
export function ecrituresAEnregistrer(wallet: TxCompta[], factures: FactureCompta[], notes: NoteFraisCompta[], plan: PlanComptable = 'PCG', achats: FactureAchatCompta[] = [], banque: BanqueCompta = SANS_BANQUE, immos: Immobilisation[] = [], jusquAu: string = moisEnCours(), ouverture: OuvertureCompta = null, declarations: DeclarationTva[] = [], clotures: ClotureCompta[] = []): EcritureEnregistrable[] {
  const res: EcritureEnregistrable[] = [];
  for (const e of ecrituresFEC(wallet, factures, notes, plan, achats, banque, immos, jusquAu, ouverture, declarations, clotures)) {
    if (!e.source?.id || isNaN(e.date.getTime())) continue;
    const lignes = e.lignes.filter(l => arrondi(l.debit) !== 0 || arrondi(l.credit) !== 0);
    if (lignes.length < 2) continue;
    const devOrigine = e.origine?._devise && e.origine._src ? String(e.origine._devise) : null;
    const date = dateISO(e.date);
    const base = lignes.map(l => [l.compte, l.aux || '', l.debit !== 0 ? 'D' : 'C', arrondi(Math.abs(l.o ?? (l.debit || l.credit)))].join(':')).join('|');
    res.push({
      cle: `${e.journal}:${e.source.type}:${e.source.id}`,
      sourceType: e.source.type, sourceId: e.source.id, journal: e.journal,
      date, periode: date.slice(0, 7), piece: String(e.piece).slice(0, 60), libelle: String(e.libelle).slice(0, 200),
      empreinte: hacher([date, e.piece, e.libelle, devOrigine || '', base].join('#')),
      lignes: lignes.map(l => ({
        compte: l.compte, libCompte: l.libCompte, aux: l.aux || null, libAux: l.libAux || null,
        debit: arrondi(l.debit), credit: arrondi(l.credit),
        montantDevise: devOrigine && l.o !== undefined ? arrondi(l.o) : null, deviseOrigine: devOrigine && l.o !== undefined ? devOrigine : null,
      })),
    });
  }
  return res;
}
