// Regles par pays d'une societe du groupe (Multi-Societes) : devise, taux de TVA, numeros
// legaux a faire figurer sur les factures, plan comptable de l'export.
// Fichier sans dependance : utilisable cote navigateur et cote serveur.

export type CodePays = 'FR' | 'CI' | 'SN' | 'MA' | 'AE' | 'AUTRE';
export type PlanComptable = 'PCG' | 'SYSCOHADA' | 'CGNC' | 'LIBRE';

export type ReglesPays = {
  code: CodePays;
  nom: string;
  devise: string;
  tauxTva: { taux: number; libelle: string }[];
  tauxDefaut: number;
  /** Libelle du numero d'immatriculation (registre du commerce) */
  libelleImmatriculation: string;
  /** Libelle du numero fiscal / de TVA */
  libelleNumeroTva: string;
  /** Libelle du registre (ville du RCS en France) ; null si sans objet */
  libelleRegistre: string | null;
  planComptable: PlanComptable;
  /** Titre du document quand la societe facture la TVA */
  titreFacture: string;
};

export const PAYS: ReglesPays[] = [
  {
    code: 'FR', nom: 'France', devise: 'EUR',
    tauxTva: [{ taux: 20, libelle: 'Normal' }, { taux: 10, libelle: 'Intermédiaire' }, { taux: 5.5, libelle: 'Réduit' }, { taux: 2.1, libelle: 'Particulier' }, { taux: 0, libelle: 'Exonéré / franchise' }],
    tauxDefaut: 20, libelleImmatriculation: 'SIRET', libelleNumeroTva: 'TVA intracommunautaire', libelleRegistre: 'RCS',
    planComptable: 'PCG', titreFacture: 'Facture',
  },
  {
    code: 'CI', nom: "Côte d'Ivoire", devise: 'XOF',
    tauxTva: [{ taux: 18, libelle: 'Normal' }, { taux: 9, libelle: 'Réduit' }, { taux: 0, libelle: 'Exonéré' }],
    tauxDefaut: 18, libelleImmatriculation: 'RCCM', libelleNumeroTva: 'N° de compte contribuable (NCC)', libelleRegistre: null,
    planComptable: 'SYSCOHADA', titreFacture: 'Facture',
  },
  {
    code: 'SN', nom: 'Sénégal', devise: 'XOF',
    tauxTva: [{ taux: 18, libelle: 'Normal' }, { taux: 10, libelle: 'Réduit (tourisme)' }, { taux: 0, libelle: 'Exonéré' }],
    tauxDefaut: 18, libelleImmatriculation: 'RCCM', libelleNumeroTva: 'NINEA', libelleRegistre: null,
    planComptable: 'SYSCOHADA', titreFacture: 'Facture',
  },
  {
    code: 'MA', nom: 'Maroc', devise: 'MAD',
    tauxTva: [{ taux: 20, libelle: 'Normal' }, { taux: 14, libelle: 'Réduit' }, { taux: 10, libelle: 'Réduit' }, { taux: 7, libelle: 'Réduit' }, { taux: 0, libelle: 'Exonéré' }],
    tauxDefaut: 20, libelleImmatriculation: 'ICE', libelleNumeroTva: 'Identifiant fiscal (IF)', libelleRegistre: 'RC',
    planComptable: 'CGNC', titreFacture: 'Facture',
  },
  {
    code: 'AE', nom: 'Émirats arabes unis', devise: 'AED',
    tauxTva: [{ taux: 5, libelle: 'Standard' }, { taux: 0, libelle: 'Zéro / exonéré' }],
    tauxDefaut: 5, libelleImmatriculation: 'Trade licence', libelleNumeroTva: 'TRN', libelleRegistre: null,
    planComptable: 'LIBRE', titreFacture: 'Tax Invoice',
  },
  {
    code: 'AUTRE', nom: 'Autre pays', devise: 'EUR',
    tauxTva: [{ taux: 20, libelle: '' }, { taux: 18, libelle: '' }, { taux: 10, libelle: '' }, { taux: 5, libelle: '' }, { taux: 0, libelle: 'Exonéré' }],
    tauxDefaut: 0, libelleImmatriculation: "N° d'immatriculation", libelleNumeroTva: 'N° fiscal / TVA', libelleRegistre: null,
    planComptable: 'LIBRE', titreFacture: 'Facture',
  },
];

const sansAccents = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

/** Regles d'un pays a partir du texte saisi (« France », « Cote d'Ivoire », « Dubai »...) ou d'un code. */
export function reglesPays(pays: string | null | undefined): ReglesPays {
  const p = sansAccents(String(pays || 'France'));
  const code: CodePays =
    p === '' || p === 'fr' || p.startsWith('france') ? 'FR'
    : p === 'ci' || p.includes('ivoire') ? 'CI'
    : p === 'sn' || p.startsWith('senegal') ? 'SN'
    : p === 'ma' || p.startsWith('maroc') || p.startsWith('morocco') ? 'MA'
    : p === 'ae' || p.includes('emirat') || p.includes('dubai') || p.includes('abudhabi') || p === 'uae' ? 'AE'
    : 'AUTRE';
  return PAYS.find(x => x.code === code)!;
}

/** Montant lisible sur un PDF (polices standard : pas d'espace insecable fine, pas d'alphabet arabe). */
export function montantDevise(v: number | string | null | undefined, devise: string | null | undefined): string {
  const d = String(devise || 'EUR').toUpperCase();
  const decimales = d === 'XOF' || d === 'XAF' || d === 'JPY' ? 0 : 2;
  const texte = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales })
    .format(Number(v || 0)).replace(/[  ]/g, ' ');
  const symbole = d === 'EUR' ? '€' : d === 'XOF' || d === 'XAF' ? 'FCFA' : d;
  return `${texte} ${symbole}`;
}

// ── Totaux de factures de plusieurs devises ─────────────────────────────────
// La devise d'une facture est figee a l'emission dans tenant_snapshot.devise ;
// sans elle (factures d'avant le multi-devise), c'est l'euro.
export function deviseFacture(f: { tenant_snapshot?: { devise?: string | null } | null } | null | undefined): string {
  return String(f?.tenant_snapshot?.devise || 'EUR').toUpperCase();
}

// Devises sans centimes pour Stripe : le montant s'envoie tel quel, pas multiplie par 100
const DEVISES_SANS_CENTIMES = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];

/** Montant d'une facture au format Stripe : le client paie dans la devise de la facture. */
export function montantStripe(montant: number | string | null | undefined, devise: string): { currency: string; unit_amount: number } {
  const d = String(devise || 'EUR').toUpperCase();
  const m = Number(montant || 0);
  return { currency: d.toLowerCase(), unit_amount: DEVISES_SANS_CENTIMES.includes(d) ? Math.round(m) : Math.round(m * 100) };
}

/** Convertit un montant d'une devise vers une autre. */
export type Conversion = (montant: number, de: string, vers: string) => number;

/** Valeur d'une facture ramenee dans la devise voulue (inchangee si c'est deja la sienne). */
export function montantFactureEn(f: any, champ: 'montant_ht' | 'montant_ttc', vers: string, conv: Conversion): number { // eslint-disable-line @typescript-eslint/no-explicit-any
  const m = Number(f?.[champ] || 0);
  const de = deviseFacture(f);
  const v = String(vers || 'EUR').toUpperCase();
  return de === v ? m : conv(m, de, v);
}

/** Somme de factures dans la devise voulue : chaque facture est convertie depuis sa propre devise avant d'etre ajoutee. */
export function sommeFactures(factures: any[], champ: 'montant_ht' | 'montant_ttc', vers: string, conv: Conversion): number { // eslint-disable-line @typescript-eslint/no-explicit-any
  return (factures || []).reduce((a: number, f) => a + montantFactureEn(f, champ, vers, conv), 0);
}

// ── Plans comptables : numeros de comptes utilises par l'export ─────────────
// PCG (France), SYSCOHADA revise (Cote d'Ivoire, Senegal et zone OHADA), CGNC (Maroc).
export type CleCompte = 'clients' | 'ventes' | 'tvaCollectee' | 'tvaDeductible' | 'banque' | 'fraisEncaissement'
  | 'commissions' | 'achats' | 'rabais' | 'groupe' | 'personnel' | 'chargesDiverses' | 'fraisDefaut' | 'fournisseurs'
  // Banque (etape 3b) : mouvement pas encore explique, virement entre ses comptes, frais de la banque
  | 'attente' | 'virementsInternes' | 'fraisBancaires'
  // Declarations de TVA (etape 4a) : TVA a payer apres declaration, credit de TVA a reporter
  | 'tvaADecaisser' | 'creditTva'
  // Cloture (etape 4b) : impot sur les benefices du (acomptes et solde)
  | 'impotBenefices';

export const COMPTES: Record<Exclude<PlanComptable, 'LIBRE'>, Record<CleCompte, [string, string]>> = {
  PCG: {
    clients: ['411000', 'Clients'], ventes: ['706000', 'Prestations de services'], tvaCollectee: ['445710', 'TVA collectee'],
    tvaDeductible: ['445660', 'TVA deductible sur biens et services'], banque: ['512000', 'Banque'], fraisEncaissement: ['627800', 'Frais sur encaissements'],
    commissions: ['622200', 'Commissions et courtages'], achats: ['604000', 'Achats de prestations de services'], rabais: ['709000', 'Rabais remises ristournes accordes'],
    groupe: ['451000', 'Groupe - comptes courants'], personnel: ['421000', 'Personnel remunerations dues'], chargesDiverses: ['628000', 'Charges diverses'],
    fraisDefaut: ['625100', 'Voyages et deplacements'], fournisseurs: ['401000', 'Fournisseurs'],
    attente: ['471000', 'Compte d attente'], virementsInternes: ['580000', 'Virements internes'], fraisBancaires: ['627000', 'Services bancaires et assimiles'],
    tvaADecaisser: ['445510', 'TVA a decaisser'], creditTva: ['445670', 'Credit de TVA a reporter'],
    impotBenefices: ['444000', 'Etat - impots sur les benefices'],
  },
  SYSCOHADA: {
    clients: ['411000', 'Clients'], ventes: ['706000', 'Services vendus'], tvaCollectee: ['443200', 'TVA facturee sur prestations de services'],
    tvaDeductible: ['445400', 'TVA recuperable sur services exterieurs et autres charges'], banque: ['521000', 'Banques locales'], fraisEncaissement: ['631000', 'Frais bancaires'],
    commissions: ['632000', 'Remunerations d intermediaires et de conseils'], achats: ['605000', 'Autres achats'], rabais: ['709000', 'Rabais remises ristournes accordes'],
    groupe: ['466000', 'Groupe comptes courants'], personnel: ['422000', 'Personnel remunerations dues'], chargesDiverses: ['638000', 'Autres charges externes'],
    fraisDefaut: ['618100', 'Voyages et deplacements'], fournisseurs: ['401100', 'Fournisseurs'],
    attente: ['471000', 'Comptes d attente'], virementsInternes: ['585000', 'Virements de fonds'], fraisBancaires: ['631000', 'Frais bancaires'],
    tvaADecaisser: ['444100', 'Etat TVA due'], creditTva: ['444900', 'Etat credit de TVA a reporter'],
    impotBenefices: ['441000', 'Etat impot sur les benefices'],
  },
  CGNC: {
    clients: ['342100', 'Clients'], ventes: ['712400', 'Ventes de services produits au Maroc'], tvaCollectee: ['445500', 'Etat TVA facturee'],
    tvaDeductible: ['345520', 'Etat TVA recuperable sur charges'], banque: ['514100', 'Banques'], fraisEncaissement: ['614700', 'Services bancaires'],
    commissions: ['613600', 'Remunerations d intermediaires et honoraires'], achats: ['612600', 'Achats de travaux etudes et prestations de service'], rabais: ['712900', 'Rabais remises et ristournes accordes par l entreprise'],
    groupe: ['446300', 'Comptes courants des associes crediteurs'], personnel: ['443200', 'Remunerations dues au personnel'], chargesDiverses: ['614000', 'Autres charges externes'],
    fraisDefaut: ['614300', 'Deplacements missions et receptions'], fournisseurs: ['441100', 'Fournisseurs'],
    attente: ['350000', 'Comptes transitoires ou d attente'], virementsInternes: ['511500', 'Virements de fonds'], fraisBancaires: ['614700', 'Services bancaires'],
    tvaADecaisser: ['445600', 'Etat TVA due'], creditTva: ['345600', 'Etat credit de TVA'],
    impotBenefices: ['445300', 'Etat impots sur les resultats'],
  },
};

/** Plan comptable a utiliser pour l'export : le plan du pays, sinon le PCG (marque comme a transposer). */
export function comptesDuPlan(plan: PlanComptable) {
  return COMPTES[plan === 'LIBRE' ? 'PCG' : plan];
}

// ── Identite legale figee sur une facture ────────────────────────────────────
type Fiche = Record<string, unknown>;
const txt = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Une societe a sa propre identite legale des qu'une adresse ou un numero officiel est renseigne. */
export function aIdentiteLegale(societe: Fiche | null | undefined): boolean {
  if (!societe) return false;
  return !!(txt(societe.adresse) || txt(societe.immatriculation) || txt(societe.siret) || txt(societe.numero_tva));
}

/**
 * Fiche emetteur enregistree avec la facture (elle ne change plus ensuite).
 * Societe avec identite propre : ses informations seulement (jamais celles du compte, ce serait un faux emetteur).
 * Societe sans identite : identite du compte, comme avant (compte a une seule societe).
 * Devise et pays de la societe toujours ajoutes.
 */
export function snapshotSociete(societe: Fiche | null, snapshotCompte: Fiche | null, regles: ReglesPays): Fiche | null {
  if (!societe) return snapshotCompte;
  const base: Fiche = { devise: txt(societe.devise) || regles.devise, pays_code: regles.code };
  if (!aIdentiteLegale(societe)) {
    // Meme pays que le compte : c'est l'entite du compte (cas d'une seule societe)
    if (reglesPays(String(snapshotCompte?.pays || '')).code === regles.code) return { ...(snapshotCompte || {}), ...base };
    // Autre pays : jamais les numeros officiels du compte, seulement le nom de la societe
    return { ...base, societe: txt(societe.nom), logo_url: snapshotCompte?.logo_url || null, couleur_primaire: snapshotCompte?.couleur_primaire || null, pays: txt(societe.pays) || regles.nom };
  }
  const immat = txt(societe.immatriculation) || txt(societe.siret);
  const chiffres = (immat || '').replace(/\s/g, '');
  return {
    ...base,
    societe: txt(societe.nom),
    logo_url: txt(societe.logo_url) || snapshotCompte?.logo_url || null,
    couleur_primaire: snapshotCompte?.couleur_primaire || null,
    adresse: txt(societe.adresse), code_postal: txt(societe.code_postal), ville: txt(societe.ville),
    pays: txt(societe.pays) || regles.nom,
    telephone_entreprise: txt(societe.telephone), email: txt(societe.email),
    forme_juridique: txt(societe.forme_juridique), capital_social: txt(societe.capital_social),
    rcs_ville: txt(societe.rcs_ville),
    immatriculation: immat, numero_tva: txt(societe.numero_tva),
    // Champs historiques lus par le PDF francais
    siret: regles.code === 'FR' ? chiffres || null : null,
    siren: regles.code === 'FR' && /^\d{9,14}$/.test(chiffres) ? chiffres.slice(0, 9) : null,
    tva_intracommunautaire: regles.code === 'FR' ? txt(societe.numero_tva) : null,
  };
}

/** Mentions legales de l'emetteur a partir de la fiche figee (devis et factures), selon son pays. */
export function mentionsEmetteur(ts: Fiche | null | undefined): string[] {
  const t = ts || {};
  const regles = reglesPays(String(t.pays_code || t.pays || ''));
  const devise = txt(t.devise) || regles.devise;
  const capital = txt(t.capital_social);
  const capitalTexte = capital ? `Capital social ${/^[\d\s.,]+$/.test(capital) ? montantDevise(capital.replace(/\s/g, '').replace(',', '.'), devise) : capital}` : null;
  if (regles.code === 'FR' || (!t.pays_code && !txt(t.immatriculation))) {
    return [
      txt(t.forme_juridique), capitalTexte,
      t.siret ? `SIRET ${t.siret}` : (t.siren ? `SIREN ${t.siren}` : null),
      t.rcs_ville ? `RCS ${t.rcs_ville}` : null,
      t.tva_intracommunautaire ? `TVA intracom. ${t.tva_intracommunautaire}` : null,
    ].filter((x): x is string => !!x);
  }
  return [
    txt(t.forme_juridique), capitalTexte,
    t.immatriculation ? `${regles.libelleImmatriculation} ${t.immatriculation}` : null,
    t.rcs_ville && regles.libelleRegistre ? `${regles.libelleRegistre} ${t.rcs_ville}` : null,
    t.numero_tva ? `${regles.libelleNumeroTva} ${t.numero_tva}` : null,
  ].filter((x): x is string => !!x);
}

/** Conditions generales du devis : article L441-10 seulement pour une societe francaise. */
export function conditionsDevis(ts: Fiche | null | undefined): string {
  const regles = reglesPays(String(ts?.pays_code || ts?.pays || ''));
  return regles.code === 'FR'
    ? "Conditions générales : règlement intégral à réception de facture, selon les moyens de paiement indiqués sur celle-ci. Tout retard de paiement entraîne de plein droit l'application de pénalités calculées au taux d'intérêt légal en vigueur, ainsi qu'une indemnité forfaitaire de 40 € pour frais de recouvrement (article L441-10 du Code de commerce). Aucun escompte n'est accordé pour paiement anticipé."
    : "Conditions générales : règlement intégral à réception de facture, selon les moyens de paiement indiqués sur celle-ci. Aucun escompte n'est accordé pour paiement anticipé.";
}
