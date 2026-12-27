import { createHash } from 'crypto';

// Mouvements bancaires : une seule forme, qu'ils viennent de la connexion a la banque (Enable Banking)
// ou d'un releve importe (CSV, OFX/QFX, CAMT.053). montant : positif = entree, negatif = sortie.

export type Mouvement = {
  date: string; // AAAA-MM-JJ
  dateValeur: string | null;
  montant: number;
  devise: string;
  libelle: string;
  contrepartie: string | null;
  reference: string | null;
  idBanque: string | null; // identifiant fourni par la banque, s'il existe
};

export type Releve = { iban: string | null; devise: string | null; mouvements: Mouvement[]; format: 'csv' | 'ofx' | 'camt' };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const r2 = (v: number) => Math.round(v * 100) / 100;
const propre = (v: unknown, max = 300) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const dateIso = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(v + 'T12:00:00Z').getTime()) ? v : null;

/** Date ecrite a la francaise (JJ/MM/AAAA, JJ-MM-AA...), ISO (AAAA-MM-JJ) ou compacte (AAAAMMJJ). */
export function lireDate(v: unknown): string | null {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return dateIso(`${m[1]}-${m[2]}-${m[3]}`);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) {
    const annee = m[3].length === 2 ? `20${m[3]}` : m[3];
    return dateIso(`${annee}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
  }
  m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return dateIso(`${m[1]}-${m[2]}-${m[3]}`);
  return null;
}

/** Montant ecrit « 1 234,56 », « -1234.56 », « 1.234,56 € », « (12,00) »... */
export function lireMontant(v: unknown): number | null {
  let s = String(v ?? '').replace(/[\s\u00a0\u202f€$£]|EUR|XOF|CFA/gi, '').trim();
  if (!s) return null;
  let negatif = false;
  if (/^\(.*\)$/.test(s)) { negatif = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { negatif = true; s = s.slice(0, -1); }
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('-')) { negatif = !negatif; s = s.slice(1); }
  const virgule = s.lastIndexOf(','), point = s.lastIndexOf('.');
  if (virgule > point) s = s.replace(/\./g, '').replace(',', '.');
  else if (point > virgule && virgule >= 0) s = s.replace(/,/g, '');
  else if (virgule < 0 && point >= 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? r2(negatif ? -n : n) : null;
}

/** Empreinte stable d'un mouvement : evite de l'enregistrer deux fois (releve reimporte, synchro repetee). */
export function empreinte(m: Mouvement, rang = 0): string {
  if (m.idBanque) return 'id:' + createHash('sha256').update(m.idBanque).digest('hex').slice(0, 40);
  const base = [m.date, m.montant.toFixed(2), m.libelle.toLowerCase().replace(/[^a-z0-9]/g, ''), m.reference || '', rang].join('|');
  return 'h:' + createHash('sha256').update(base).digest('hex').slice(0, 40);
}

/** Meme mouvement repete le meme jour (ex. deux paiements identiques) : chacun garde sa propre empreinte. */
export function empreintes(mouvements: Mouvement[]): string[] {
  const vus = new Map<string, number>();
  return mouvements.map(m => {
    if (m.idBanque) return empreinte(m);
    const cle = empreinte(m, 0);
    const rang = vus.get(cle) || 0;
    vus.set(cle, rang + 1);
    return empreinte(m, rang);
  });
}

// ─── Connexion bancaire (Enable Banking) ────────────────────────────────

export function mouvementEnableBanking(t: Json): Mouvement | null {
  const montantBrut = Number(t?.transaction_amount?.amount);
  const date = lireDate(t?.booking_date) || lireDate(t?.value_date) || lireDate(t?.transaction_date);
  if (!Number.isFinite(montantBrut) || !date) return null;
  const sortie = t.credit_debit_indicator === 'DBIT';
  const montant = r2(sortie ? -Math.abs(montantBrut) : Math.abs(montantBrut));
  const infos = Array.isArray(t.remittance_information) ? t.remittance_information.join(' ') : String(t.remittance_information || '');
  const contrepartie = propre(sortie ? t.creditor?.name : t.debtor?.name, 140) || null;
  const libelle = propre([infos, t.note, t.bank_transaction_code?.description].filter(Boolean).join(' ')) || contrepartie || (sortie ? 'Sortie' : 'Entrée');
  const id = t.entry_reference || t.transaction_id;
  return {
    date, dateValeur: lireDate(t.value_date), montant,
    devise: /^[A-Z]{3}$/.test(String(t.transaction_amount?.currency || '')) ? String(t.transaction_amount.currency) : 'EUR',
    libelle, contrepartie, reference: propre(t.reference_number, 80) || null, idBanque: id ? `eb:${String(id)}` : null,
  };
}

// ─── Releve CSV (export des banques francaises et autres) ──────────────

function decouperCsv(texte: string, sep: string): string[][] {
  const lignes: string[][] = [];
  let ligne: string[] = [], champ = '', guillemets = false;
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i];
    if (guillemets) {
      if (c === '"') { if (texte[i + 1] === '"') { champ += '"'; i++; } else guillemets = false; }
      else champ += c;
    } else if (c === '"') guillemets = true;
    else if (c === sep) { ligne.push(champ); champ = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texte[i + 1] === '\n') i++;
      ligne.push(champ); champ = '';
      if (ligne.some(x => x.trim())) lignes.push(ligne);
      ligne = [];
    } else champ += c;
  }
  ligne.push(champ);
  if (ligne.some(x => x.trim())) lignes.push(ligne);
  return lignes;
}

const sansAccent = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function colonne(entetes: string[], motifs: RegExp[]): number {
  for (const m of motifs) { const i = entetes.findIndex(e => m.test(e)); if (i >= 0) return i; }
  return -1;
}

export function lireCsv(texte: string): Releve {
  const brut = texte.replace(/^\uFEFF/, '');
  const premieres = brut.split(/\r?\n/).slice(0, 30).join('\n');
  const sep = [';', ',', '\t', '|'].map(s => [s, (premieres.match(new RegExp(s === '|' ? '\\|' : s, 'g')) || []).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const lignes = decouperCsv(brut, sep);
  // La ligne d'en-tete est la premiere qui nomme une date et un montant (les banques ajoutent souvent des lignes avant)
  let iEntete = -1;
  for (let i = 0; i < Math.min(lignes.length, 40); i++) {
    const e = lignes[i].map(sansAccent);
    if (e.some(x => /date/.test(x)) && e.some(x => /montant|debit|credit|amount|somme|valeur/.test(x))) { iEntete = i; break; }
  }
  if (iEntete < 0) throw new Error('En-têtes introuvables : le fichier doit avoir une colonne Date et une colonne Montant (ou Débit / Crédit)');
  const e = lignes[iEntete].map(sansAccent);
  const cDate = colonne(e, [/^date (d.)?op/, /^date comptable/, /^date de comptabilisation/, /^date$/, /booking/, /^date/]);
  const cValeur = colonne(e, [/^date (de )?valeur/, /value date/]);
  const cMontant = colonne(e, [/^montant/, /amount/, /^somme/]);
  const cDebit = colonne(e, [/^debit/, /sortie/]);
  const cCredit = colonne(e, [/^credit/, /entree/]);
  const cLib = colonne(e, [/^libelle/, /libelle/, /description/, /^operation/, /intitule/, /detail/, /^nature/]);
  const cInfo = colonne(e, [/information complementaire/, /complement/, /^memo/, /^note/]);
  const cTiers = colonne(e, [/beneficiaire|tiers|contrepartie|payee|emetteur/]);
  const cRef = colonne(e, [/^reference/, /^ref/]);
  const cDevise = colonne(e, [/^devise/, /currency/]);
  if (cDate < 0 || (cMontant < 0 && cDebit < 0 && cCredit < 0)) throw new Error('Colonnes Date et Montant introuvables');
  const mouvements: Mouvement[] = [];
  for (const l of lignes.slice(iEntete + 1)) {
    const date = lireDate(l[cDate]);
    if (!date) continue;
    let montant: number | null = null;
    if (cMontant >= 0 && String(l[cMontant] ?? '').trim()) montant = lireMontant(l[cMontant]);
    else {
      const d = cDebit >= 0 ? lireMontant(l[cDebit]) : null;
      const c = cCredit >= 0 ? lireMontant(l[cCredit]) : null;
      if (d != null && d !== 0) montant = -Math.abs(d);
      else if (c != null && c !== 0) montant = Math.abs(c);
    }
    if (montant == null || montant === 0) continue;
    const libelle = propre([cLib >= 0 ? l[cLib] : '', cInfo >= 0 ? l[cInfo] : ''].filter(Boolean).join(' ')) || 'Mouvement';
    const dev = cDevise >= 0 ? String(l[cDevise] || '').trim().toUpperCase() : '';
    mouvements.push({
      date, dateValeur: cValeur >= 0 ? lireDate(l[cValeur]) : null, montant, devise: /^[A-Z]{3}$/.test(dev) ? dev : 'EUR',
      libelle, contrepartie: cTiers >= 0 ? propre(l[cTiers], 140) || null : null, reference: cRef >= 0 ? propre(l[cRef], 80) || null : null, idBanque: null,
    });
  }
  const ibanTexte = brut.slice(0, 3000).split(/\r?\n/).map(l => l.replace(/[ \t]/g, '').match(/[A-Z]{2}\d{2}[A-Z0-9]{11,30}/)).find(Boolean);
  return { iban: ibanTexte ? ibanTexte[0] : null, devise: null, mouvements, format: 'csv' };
}

// ─── Releve OFX / QFX (SGML ou XML) ────────────────────────────────────

const balise = (bloc: string, nom: string) => {
  const m = bloc.match(new RegExp(`<${nom}>([^<\\r\\n]*)`, 'i'));
  return m ? m[1].trim() : '';
};

export function lireOfx(texte: string): Releve {
  const blocs = texte.split(/<STMTTRN>/i).slice(1).map(b => b.split(/<\/STMTTRN>/i)[0]);
  const devise = balise(texte, 'CURDEF').toUpperCase() || null;
  const mouvements: Mouvement[] = [];
  for (const b of blocs) {
    const date = lireDate(balise(b, 'DTPOSTED')) || lireDate(balise(b, 'DTUSER'));
    const montant = lireMontant(balise(b, 'TRNAMT'));
    if (!date || montant == null || montant === 0) continue;
    const nom = propre(balise(b, 'NAME'), 140);
    const memo = propre(balise(b, 'MEMO'));
    const id = balise(b, 'FITID');
    mouvements.push({
      date, dateValeur: null, montant, devise: devise && /^[A-Z]{3}$/.test(devise) ? devise : 'EUR',
      libelle: propre([nom, memo].filter(Boolean).join(' ')) || 'Mouvement', contrepartie: nom || null,
      reference: propre(balise(b, 'CHECKNUM') || balise(b, 'REFNUM'), 80) || null, idBanque: id ? `ofx:${id}` : null,
    });
  }
  const acct = balise(texte, 'ACCTID').replace(/\s/g, '').toUpperCase();
  return { iban: /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(acct) ? acct : null, devise, mouvements, format: 'ofx' };
}

// ─── Releve CAMT.053 (format XML europeen des banques) ─────────────────

const xmlTexte = (bloc: string, chemin: string[]): string => {
  let b = bloc;
  for (const nom of chemin) {
    const m = b.match(new RegExp(`<(?:\\w+:)?${nom}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nom}>`));
    if (!m) return '';
    b = m[1];
  }
  return b.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&quot;/g, '"').trim();
};

export function lireCamt(texte: string): Releve {
  const iban = xmlTexte(texte, ['Acct', 'Id', 'IBAN']).replace(/\s/g, '').toUpperCase() || null;
  const deviseCompte = xmlTexte(texte, ['Acct', 'Ccy']).toUpperCase() || null;
  const entrees = texte.match(/<(?:\w+:)?Ntry>[\s\S]*?<\/(?:\w+:)?Ntry>/g) || [];
  const mouvements: Mouvement[] = [];
  for (const n of entrees) {
    if (/<(?:\w+:)?Sts>[\s\S]*?(PDNG|INFO)/.test(n.split(/<(?:\w+:)?NtryDtls>/)[0])) continue; // en attente : pas encore passe
    const amtM = n.match(/<(?:\w+:)?Amt\s+Ccy="([A-Z]{3})"[^>]*>([^<]+)</);
    if (!amtM) continue;
    const brut = Number(amtM[2]);
    const sens = xmlTexte(n, ['CdtDbtInd']);
    const date = lireDate(xmlTexte(n, ['BookgDt', 'Dt']) || xmlTexte(n, ['BookgDt', 'DtTm']));
    if (!Number.isFinite(brut) || !date) continue;
    const sortie = sens === 'DBIT';
    const contrepartie = propre(sortie ? xmlTexte(n, ['RltdPties', 'Cdtr', 'Nm']) || xmlTexte(n, ['RltdPties', 'Cdtr', 'Pty', 'Nm']) : xmlTexte(n, ['RltdPties', 'Dbtr', 'Nm']) || xmlTexte(n, ['RltdPties', 'Dbtr', 'Pty', 'Nm']), 140) || null;
    const ustrd = (n.match(/<(?:\w+:)?Ustrd>([^<]*)</g) || []).map(x => x.replace(/<[^>]+>/g, '')).join(' ');
    const id = xmlTexte(n, ['AcctSvcrRef']) || xmlTexte(n, ['NtryRef']);
    mouvements.push({
      date, dateValeur: lireDate(xmlTexte(n, ['ValDt', 'Dt'])), montant: r2(sortie ? -Math.abs(brut) : Math.abs(brut)), devise: amtM[1],
      libelle: propre([ustrd, xmlTexte(n, ['AddtlNtryInf'])].filter(Boolean).join(' ')) || contrepartie || 'Mouvement', contrepartie,
      reference: propre(xmlTexte(n, ['RmtInf', 'Strd', 'CdtrRefInf', 'Ref']) || xmlTexte(n, ['EndToEndId']), 80) || null,
      idBanque: id ? `camt:${id}` : null,
    });
  }
  return { iban: iban && /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) ? iban : null, devise: deviseCompte, mouvements, format: 'camt' };
}

/** Lit un releve quel que soit son format (reconnu au contenu, pas seulement au nom). */
export function lireReleve(buffer: Buffer, nom = ''): Releve {
  let texte = buffer.toString('utf8');
  // Fichiers des banques francaises souvent en Windows-1252 / ISO-8859-1
  if (texte.includes('\uFFFD')) texte = buffer.toString('latin1');
  const debut = texte.slice(0, 4000);
  if (/<(?:\w+:)?BkToCstmrStmt|camt\.05[234]/i.test(debut)) return lireCamt(texte);
  if (/OFXHEADER|<OFX>/i.test(debut) || /\.(ofx|qfx)$/i.test(nom)) return lireOfx(texte);
  return lireCsv(texte);
}
