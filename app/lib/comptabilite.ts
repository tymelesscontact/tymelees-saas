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

import { refsFacturesDansWallet, type TxCA, type FactureCA } from './chiffreAffaires';

export type TxCompta = TxCA & { commission?: number | string | null; destinataire_nom?: string | null };
export type FactureCompta = FactureCA & {
  client_nom?: string | null;
  montant_ht?: number | string | null;
  montant_tva?: number | string | null;
  type_document?: string | null;
};
export type NoteFraisCompta = {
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

export type LigneJournal = { date: string; libelle: string; montant: number; type: 'recette' | 'depense' };

const n = (v: unknown) => Number(v || 0);
const arrondi = (v: number) => Math.round(v * 100) / 100;
const STATUTS_SORTIE_PAYEE = ['viré', 'confirmé'];

function factureEmise(f: FactureCompta) {
  return f.statut !== 'brouillon' && !!f.numero;
}
function tvaNoteFrais(nf: NoteFraisCompta) {
  return n(nf.tva_deductible ?? nf.tva);
}

/** Journal de la periode : recettes HT et depenses, chaque mouvement une seule fois. */
export function journalCompta(wallet: TxCompta[], factures: FactureCompta[], notes: NoteFraisCompta[]): LigneJournal[] {
  const refs = refsFacturesDansWallet(wallet);
  const lignes: LigneJournal[] = [];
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
    } else if (STATUTS_SORTIE_PAYEE.includes(String(t.statut))) {
      lignes.push({ date, libelle: String(t.libelle || t.destinataire_nom || t.type || 'Paiement'), montant: n(t.montant), type: 'depense' });
    }
  }
  for (const nf of notes) {
    if (nf.statut !== 'validé') continue;
    lignes.push({ date: String(nf.date || nf.created_at || ''), libelle: `Note de frais — ${nf.marchand || nf.categorie || ''}${nf.employe ? ' (' + nf.employe + ')' : ''}`, montant: arrondi(n(nf.montant) - tvaNoteFrais(nf)), type: 'depense' });
  }
  return lignes.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

/** TVA collectee sur les encaissements : factures payees (les avoirs negatifs se deduisent). */
export function tvaCollecteeEncaissee(factures: FactureCompta[]): number {
  return arrondi(factures.filter(f => f.statut === 'payée').reduce((a, f) => a + n(f.montant_tva), 0));
}

/** TVA deductible des notes de frais validees. */
export function tvaDeductibleNotes(notes: NoteFraisCompta[]): number {
  return arrondi(notes.filter(nf => nf.statut === 'validé').reduce((a, nf) => a + tvaNoteFrais(nf), 0));
}

// ── FEC ─────────────────────────────────────────────────────────────────────

type Ligne = { compte: string; libCompte: string; aux?: string; libAux?: string; debit: number; credit: number };
type Ecriture = { journal: 'VT' | 'BQ' | 'AC' | 'OD'; libJournal: string; date: Date; piece: string; libelle: string; lignes: Ligne[] };

const JOURNAUX = { VT: 'Ventes', BQ: 'Banque', AC: 'Achats', OD: 'Operations diverses' } as const;
const COMPTES_SORTIE: Record<string, [string, string]> = {
  commission: ['622200', 'Commissions et courtages'],
  fournisseur: ['604000', 'Achats de prestations de services'],
  remboursement: ['709000', 'Rabais remises ristournes accordes'],
  transfert_sortant: ['451000', 'Groupe - comptes courants'],
};

function codeClient(nom: string) {
  const base = nom.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  return 'C' + (base || 'DIVERS');
}

function ecrituresFEC(wallet: TxCompta[], factures: FactureCompta[], notes: NoteFraisCompta[]): Ecriture[] {
  const ecritures: Ecriture[] = [];
  const parNumero = new Map(factures.filter(f => f.numero).map(f => [String(f.numero), f]));
  const refs = refsFacturesDansWallet(wallet);

  // Ventes : chaque facture emise (et chaque avoir) a sa date d'emission.
  for (const f of factures) {
    if (!factureEmise(f)) continue;
    const ttc = n(f.montant_ttc), tva = n(f.montant_tva), ht = f.montant_ht != null ? n(f.montant_ht) : arrondi(ttc - tva);
    const client = f.client_nom || 'Client';
    const avoir = ttc < 0;
    const lignes: Ligne[] = [
      { compte: '411000', libCompte: 'Clients', aux: codeClient(client), libAux: client, debit: avoir ? 0 : ttc, credit: avoir ? -ttc : 0 },
      { compte: '706000', libCompte: 'Prestations de services', debit: avoir ? -ht : 0, credit: avoir ? 0 : ht },
    ];
    if (tva !== 0) lignes.push({ compte: '445710', libCompte: 'TVA collectee', debit: avoir ? -tva : 0, credit: avoir ? 0 : tva });
    ecritures.push({ journal: 'VT', libJournal: JOURNAUX.VT, date: new Date(f.date_emission || f.created_at || 0), piece: String(f.numero), libelle: `${avoir ? 'Avoir' : 'Facture'} ${f.numero} ${client}`, lignes });
  }

  // Banque : encaissements du Wallet.
  for (const t of wallet) {
    if (t.type !== 'entree' || t.statut !== 'confirmé') continue;
    const brut = n(t.montant), commission = n(t.commission), net = arrondi(brut - commission);
    const facture = t.ref && refs.has(String(t.ref)) ? parNumero.get(String(t.ref)) : undefined;
    const lignes: Ligne[] = [{ compte: '512000', libCompte: 'Banque', debit: net, credit: 0 }];
    if (commission > 0) lignes.push({ compte: '627800', libCompte: 'Frais sur encaissements', debit: commission, credit: 0 });
    if (facture) {
      const client = facture.client_nom || 'Client';
      lignes.push({ compte: '411000', libCompte: 'Clients', aux: codeClient(client), libAux: client, debit: 0, credit: brut });
    } else {
      lignes.push({ compte: '706000', libCompte: 'Prestations de services', debit: 0, credit: brut });
    }
    ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: new Date(t.created_at || 0), piece: String(t.ref || t.libelle || 'ENC').slice(0, 30), libelle: String(t.libelle || 'Encaissement'), lignes });
  }

  // Banque : factures payees hors Wallet (virement recu, passees "payee" a la main).
  for (const f of factures) {
    if (f.statut !== 'payée' || !f.numero || refs.has(String(f.numero))) continue;
    const ttc = n(f.montant_ttc), client = f.client_nom || 'Client';
    ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: new Date(f.date_emission || f.created_at || 0), piece: String(f.numero), libelle: `Reglement ${f.numero} ${client}`, lignes: [
      { compte: '512000', libCompte: 'Banque', debit: ttc, credit: 0 },
      { compte: '411000', libCompte: 'Clients', aux: codeClient(client), libAux: client, debit: 0, credit: ttc },
    ] });
  }

  // Banque : paiements sortants executes.
  for (const t of wallet) {
    if (t.type === 'entree' || !STATUTS_SORTIE_PAYEE.includes(String(t.statut))) continue;
    if (t.type === 'transfert_entrant') {
      // Argent recu d'une societe du groupe : banque au debit, compte courant groupe au credit
      const mt = n(t.montant);
      ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: new Date(t.created_at || 0), piece: String(t.ref || 'INTERCO').slice(0, 30), libelle: String(t.libelle || 'Transfert groupe recu'), lignes: [
        { compte: '512000', libCompte: 'Banque', debit: mt, credit: 0 },
        { compte: '451000', libCompte: 'Groupe - comptes courants', debit: 0, credit: mt },
      ] });
      continue;
    }
    const [compte, libCompte] = COMPTES_SORTIE[String(t.type)] || ['628000', 'Charges diverses'];
    const m = n(t.montant);
    ecritures.push({ journal: 'BQ', libJournal: JOURNAUX.BQ, date: new Date(t.created_at || 0), piece: String(t.ref || t.type || 'PAI').slice(0, 30), libelle: String(t.libelle || t.destinataire_nom || t.type || 'Paiement'), lignes: [
      { compte, libCompte, debit: m, credit: 0 },
      { compte: '512000', libCompte: 'Banque', debit: 0, credit: m },
    ] });
  }

  // Achats : notes de frais validees (dues au salarie si avancees par lui).
  for (const nf of notes) {
    if (nf.statut !== 'validé') continue;
    const ttc = n(nf.montant), tva = tvaNoteFrais(nf), ht = arrondi(ttc - tva);
    const compteCharge = /^6\d{2,}/.test(String(nf.compte_cpt || '')) ? String(nf.compte_cpt).padEnd(6, '0').slice(0, 8) : '625100';
    const parSalarie = (nf.payeur || 'salarie') === 'salarie';
    const lignes: Ligne[] = [{ compte: compteCharge, libCompte: nf.categorie || 'Frais', debit: ht, credit: 0 }];
    if (tva > 0) lignes.push({ compte: '445660', libCompte: 'TVA deductible sur biens et services', debit: tva, credit: 0 });
    lignes.push(parSalarie
      ? { compte: '421000', libCompte: 'Personnel remunerations dues', aux: codeClient(nf.employe || 'SALARIE').replace(/^C/, 'S'), libAux: nf.employe || 'Salarie', debit: 0, credit: ttc }
      : { compte: '512000', libCompte: 'Banque', debit: 0, credit: ttc });
    ecritures.push({ journal: 'AC', libJournal: JOURNAUX.AC, date: new Date(nf.date || nf.created_at || 0), piece: `NDF-${String(nf.date || '').slice(0, 10)}`, libelle: `Note de frais ${nf.marchand || nf.categorie || ''}`.trim(), lignes });
  }
  return ecritures;
}

const champ = (s: unknown) => String(s ?? '').replace(/[\t\r\n|]+/g, ' ').trim();
const montantFEC = (v: number) => arrondi(v).toFixed(2).replace('.', ',');
const dateFEC = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

export const ENTETE_FEC = ['JournalCode', 'JournalLib', 'EcritureNum', 'EcritureDate', 'CompteNum', 'CompteLib', 'CompAuxNum', 'CompAuxLib', 'PieceRef', 'PieceDate', 'EcritureLib', 'Debit', 'Credit', 'EcritureLet', 'DateLet', 'ValidDate', 'Montantdevise', 'Idevise'];

/** Contenu du FEC d'une annee civile + nom de fichier reglementaire. */
export function genererFEC(wallet: TxCompta[], factures: FactureCompta[], notes: NoteFraisCompta[], annee: number, siren?: string | null) {
  const debut = new Date(annee, 0, 1), fin = new Date(annee + 1, 0, 1);
  const ecritures = ecrituresFEC(wallet, factures, notes)
    .filter(e => !isNaN(e.date.getTime()) && e.date >= debut && e.date < fin)
    .map(e => ({ ...e, lignes: e.lignes.filter(l => arrondi(l.debit) !== 0 || arrondi(l.credit) !== 0) }))
    .filter(e => e.lignes.length >= 2)
    .sort((a, b) => a.date.getTime() - b.date.getTime());

  const lignes = [ENTETE_FEC.join('\t')];
  let desequilibres = 0;
  ecritures.forEach((e, i) => {
    const num = `${e.journal}${String(i + 1).padStart(6, '0')}`;
    const d = dateFEC(e.date);
    const totalD = arrondi(e.lignes.reduce((a, l) => a + l.debit, 0));
    const totalC = arrondi(e.lignes.reduce((a, l) => a + l.credit, 0));
    if (totalD !== totalC) desequilibres++;
    for (const l of e.lignes) {
      lignes.push([e.journal, e.libJournal, num, d, l.compte, l.libCompte, l.aux || '', l.libAux || '', e.piece, d, e.libelle, montantFEC(l.debit), montantFEC(l.credit), '', '', d, '', ''].map(champ).join('\t'));
    }
  });
  const sirenPropre = String(siren || '').replace(/\D/g, '').slice(0, 9);
  return {
    contenu: lignes.join('\r\n') + '\r\n',
    nomFichier: `${sirenPropre.length === 9 ? sirenPropre : '000000000'}FEC${annee}1231.txt`,
    nbEcritures: ecritures.length,
    desequilibres,
    sirenManquant: sirenPropre.length !== 9,
  };
}
