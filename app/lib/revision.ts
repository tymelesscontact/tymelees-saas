// Revision de la comptabilite enregistree (etape 2a « Xyra, ton propre comptable »).
// Fonctions pures sur les ecritures en base (ecritures_comptables + lignes_ecriture) et les documents
// d'origine (Wallet, factures, notes de frais) : controles du robot, nouveautes depuis la derniere
// revue, balance mois par mois, grand livre et FEC tire de la compta enregistree.
// Toutes les ecritures comptent (actives, remplacees, annulees) : une ecriture remplacee ou annulee
// dans un mois verrouille est compensee par sa contre-passation, les deux restent dans les livres.

import { comptesDuPlan, type PlanComptable } from './pays';
import { deviseTx } from './chiffreAffaires';
import { ENTETE_FEC } from './comptabilite';
import { lettrer, alertesLettrage, type LettrageManuel } from './lettrage';
import { ressembleAUnBien, immoActive, dateAchatImmo } from './immobilisations';
import type { BilanOuverture } from './ouverture';
import type { SuiviCharge } from './facturesAttendues';
import type { PeriodeEtat } from './tva';
import { comptesCloture, estCompteResultat, lignesANouveaux } from './cloture';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
export type EcritureBase = Ligne & { lignes_ecriture?: Ligne[] };

const r2 = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
const n = (v: unknown) => Number(v || 0);
const JOURNAUX: Record<string, string> = { VT: 'Ventes', BQ: 'Banque', AC: 'Achats', OD: 'Operations diverses', AN: 'A-nouveaux' };
const STATUTS_SORTIE_PAYEE = ['viré', 'confirmé'];
const lignesDe = (e: EcritureBase) => (e.lignes_ecriture || []) as Ligne[];

export type Niveau = 'bloquant' | 'a_verifier';
export type Element = { libelle: string; date?: string | null; montant?: number | null; ecritureId?: string | null; compte?: string | null };
export type Anomalie = { code: string; niveau: Niveau; titre: string; explication: string; nb: number; elements: Element[] };

export type EntreeControles = {
  ecritures: EcritureBase[];
  wallet: Ligne[]; factures: Ligne[]; notes: Ligne[];
  achats?: Ligne[]; // factures fournisseurs (etape 3a)
  clesCalculees: Set<string>;
  periodesVerrouillees: Set<string>;
  plan: PlanComptable;
  devise: string;
  aujourdhui: string; // AAAA-MM-JJ
  lettragesManuels?: LettrageManuel[]; // choix du cabinet sur le lettrage (etape 3c)
  immos?: Ligne[]; // immobilisations (etape 3d)
  ouverture?: BilanOuverture | null; // bilan d'ouverture (etape 3e)
  attendues?: SuiviCharge[]; // factures attendues des charges fixes (etape 3e)
  tva?: { confirme: boolean; regime: string; periodes: PeriodeEtat[]; verrous: Set<string> } | null; // declarations de TVA (etape 4a)
  cloture?: ControleCloture[] | null; // cloture des exercices (etape 4b)
};
/** Etat de la cloture d'un exercice, pour le robot (app/lib/clotureServeur.ts, etatsCloture). */
export type ControleCloture = { annee: number; termine: boolean; cloturee: boolean; impotRequis: boolean; impotSaisi: boolean; suggestions: number; resultatNet: number | null; affectee: boolean };

const MAX_ELEMENTS = 50;
function anomalie(code: string, niveau: Niveau, titre: string, explication: string, elements: Element[]): Anomalie | null {
  if (!elements.length) return null;
  return { code, niveau, titre, explication, nb: elements.length, elements: elements.slice(0, MAX_ELEMENTS) };
}

const totalDebit = (e: EcritureBase) => r2(lignesDe(e).reduce((a, l) => a + n(l.debit), 0));
const ajouterJours = (iso: string, j: number) => { const d = new Date(iso); d.setDate(d.getDate() + j); return d.toISOString().slice(0, 10); };
const ecartJours = (a: string, b: string) => Math.round((new Date(a).getTime() - new Date(b).getTime()) / 86400000);

/** Controles du robot : bloquants (rouge) et a verifier (orange). */
export function controler(x: EntreeControles): Anomalie[] {
  const K = comptesDuPlan(x.plan);
  const banque = K.banque[0], clients = K.clients[0], personnel = K.personnel[0];
  // Wallet (512000) et chaque banque connectee ou importee (512100, 512200... etape 3b)
  const estBanque = (c: unknown) => String(c || '').startsWith(banque.slice(0, 3));
  const actives = x.ecritures.filter(e => e.statut === 'active');
  const actNormales = actives.filter(e => e.source_type !== 'contrepassation');
  const res: (Anomalie | null)[] = [];

  // ── Bloquants ──
  res.push(anomalie('desequilibre', 'bloquant', 'Écriture déséquilibrée',
    'Le total des débits doit être égal au total des crédits. Une écriture déséquilibrée fausse toute la comptabilité.',
    x.ecritures.filter(e => Math.abs(r2(lignesDe(e).reduce((a, l) => a + n(l.debit) - n(l.credit), 0))) >= 0.01)
      .map(e => ({ libelle: String(e.libelle || ''), date: e.date_ecriture, montant: totalDebit(e), ecritureId: e.id }))));

  res.push(anomalie('compte_invalide', 'bloquant', 'Compte hors du plan comptable',
    'Chaque ligne doit être imputée sur un compte numérique du plan comptable (classes 1 à 8).',
    x.ecritures.flatMap(e => lignesDe(e).filter(l => !/^[1-8]\d{2,}$/.test(String(l.compte || '')))
      .map(l => ({ libelle: `${l.compte || '(vide)'} — ${e.libelle || ''}`, date: e.date_ecriture, montant: r2(n(l.debit) || n(l.credit)), compte: String(l.compte || '') })))));

  const clesEnBase = new Set(actNormales.map(e => String(e.cle)));
  res.push(anomalie('non_enregistre', 'bloquant', 'Document absent de la comptabilité',
    "Un document comptable (facture, paiement, note de frais) n'a pas d'écriture enregistrée.",
    [...x.clesCalculees].filter(c => !clesEnBase.has(c)).map(c => ({ libelle: c }))));

  // Banque de la compta comparee au Wallet, au centime, devise par devise (sans conversion)
  const parId = new Map(x.ecritures.map(e => [String(e.id), e]));
  const origine = (e: EcritureBase): string => (e.source_type === 'contrepassation' ? String(parId.get(String(e.source_id))?.source_type || '') : String(e.source_type || ''));
  const compta = new Map<string, number>();
  for (const e of x.ecritures) {
    if (!['encaissement', 'paiement', 'transfert'].includes(origine(e))) continue;
    for (const l of lignesDe(e)) {
      if (!estBanque(l.compte)) continue;
      const signe = n(l.debit) - n(l.credit) >= 0 ? 1 : -1;
      const [dev, mt] = l.devise_origine && l.montant_devise != null ? [String(l.devise_origine).toUpperCase(), signe * Math.abs(n(l.montant_devise))] : [x.devise, n(l.debit) - n(l.credit)];
      compta.set(dev, r2((compta.get(dev) || 0) + mt));
    }
  }
  const reel = new Map<string, number>();
  const debut = x.ouverture?.debut || null;
  for (const t of x.wallet) {
    // Avant le debut de la compta dans Xyra : le solde du Wallet est dans le bilan d'ouverture
    if (debut && String(t.created_at || '').slice(0, 10) < debut) continue;
    const d = deviseTx(t);
    let mt = 0;
    if (t.type === 'entree') { if (t.statut === 'confirmé') mt = n(t.montant) - n(t.commission); }
    else if (STATUTS_SORTIE_PAYEE.includes(String(t.statut))) mt = t.type === 'transfert_entrant' ? n(t.montant) : -n(t.montant);
    if (mt) reel.set(d, r2((reel.get(d) || 0) + mt));
  }
  const ecartsBanque: Element[] = [];
  for (const dev of new Set([...compta.keys(), ...reel.keys()])) {
    const ec = r2((compta.get(dev) || 0) - (reel.get(dev) || 0));
    if (Math.abs(ec) >= 0.01) ecartsBanque.push({ libelle: `${dev} : compta ${r2(compta.get(dev) || 0)} / Wallet ${r2(reel.get(dev) || 0)} (écart ${ec})`, montant: ec });
  }
  res.push(anomalie('ecart_banque', 'bloquant', 'Banque de la compta différente du Wallet',
    'Le compte banque de la comptabilité doit correspondre au centime près aux mouvements réels du Wallet.', ecartsBanque));

  // ── A verifier ──
  // Mouvements de banque pas encore relies a un document : sur le compte d'attente
  res.push(anomalie('banque_a_pointer', 'a_verifier', 'Mouvement de banque en attente',
    "Ce mouvement est sur le compte d'attente : reliez-le à sa facture ou à son paiement (Comptabilité › Banque), ou indiquez pourquoi il n'a pas de document.",
    actNormales.filter(e => e.source_type === 'banque' && lignesDe(e).some(l => String(l.compte) === K.attente[0]))
      .map(e => ({ libelle: String(e.libelle || ''), date: e.date_ecriture, montant: totalDebit(e), ecritureId: e.id }))));
  res.push(anomalie('justificatif_absent', 'a_verifier', 'Note de frais sans justificatif',
    "Une dépense sans pièce justificative peut être refusée en cas de contrôle (TVA non récupérable, charge rejetée).",
    x.notes.filter(nf => (nf.statut === 'validé' || nf.statut === 'remboursé') && !nf.justificatif_chemin && !String(nf.justificatif || '').trim())
      .map(nf => ({ libelle: `Note de frais ${nf.marchand || nf.categorie || ''}${nf.employe ? ' (' + nf.employe + ')' : ''}`.trim(), date: nf.date || nf.created_at, montant: r2(nf.montant) }))));

  const groupes = new Map<string, EcritureBase[]>();
  for (const e of actNormales) {
    const tiers = lignesDe(e).map(l => l.compte_aux).find(Boolean) || String(e.libelle || '').trim().toLowerCase();
    // Ventes : chaque facture a son propre numero (numerotation legale) ; deux numeros differents
    // ne sont jamais un doublon. Achats et banque : meme date, meme tiers, meme montant.
    const k = [e.journal, e.date_piece || e.date_ecriture, tiers, totalDebit(e), e.journal === 'VT' ? String(e.piece_ref || '') : ''].join('|');
    groupes.set(k, [...(groupes.get(k) || []), e]);
  }
  res.push(anomalie('doublon', 'a_verifier', 'Doublon possible',
    'Même journal, même date, même tiers et même montant : vérifiez que la dépense ou la recette n’a pas été saisie deux fois.',
    [...groupes.values()].filter(g => g.length > 1 && new Set(g.map(e => e.source_id)).size > 1)
      .flatMap(g => g.map(e => ({ libelle: String(e.libelle || ''), date: e.date_ecriture, montant: totalDebit(e), ecritureId: e.id })))));

  res.push(anomalie('libelle_court', 'a_verifier', 'Libellé absent ou trop court',
    "Le libellé doit permettre de comprendre l'opération sans ouvrir la pièce.",
    actNormales.filter(e => String(e.libelle || '').trim().length < 3).map(e => ({ libelle: `(${e.journal}) ${e.libelle || 'sans libellé'}`, date: e.date_ecriture, montant: totalDebit(e), ecritureId: e.id }))));

  res.push(anomalie('piece_absente', 'a_verifier', 'Numéro de pièce absent',
    'Les écritures de ventes et d’achats doivent indiquer la référence de leur pièce.',
    actNormales.filter(e => ['VT', 'AC'].includes(String(e.journal)) && !String(e.piece_ref || '').trim()).map(e => ({ libelle: String(e.libelle || ''), date: e.date_ecriture, montant: totalDebit(e), ecritureId: e.id }))));

  const enCours = x.factures.filter(f => f.statut !== 'brouillon' && f.numero && !['payée', 'annulée'].includes(String(f.statut)) && f.type_document !== 'avoir' && n(f.montant_ttc) > 0);
  res.push(anomalie('echeance_absente', 'a_verifier', "Facture impayée sans date d'échéance",
    "Sans échéance, impossible de suivre le retard de paiement du client.",
    enCours.filter(f => !f.date_echeance).map(f => ({ libelle: `Facture ${f.numero} ${f.client_nom || ''}`.trim(), date: f.date_emission || f.created_at, montant: r2(f.montant_ttc) }))));

  res.push(anomalie('creance_ancienne', 'a_verifier', 'Créance de plus de 90 jours',
    'Facture impayée plus de 90 jours après son échéance : relance, ou provision pour créance douteuse à envisager.',
    enCours.filter(f => {
      const echeance = String(f.date_echeance || ajouterJours(String(f.date_emission || f.created_at || x.aujourdhui).slice(0, 10), 30)).slice(0, 10);
      return ecartJours(x.aujourdhui, echeance) > 90;
    }).map(f => ({ libelle: `Facture ${f.numero} ${f.client_nom || ''}`.trim(), date: f.date_echeance || f.date_emission, montant: r2(f.montant_ttc) }))));

  res.push(anomalie('reglement_hors_wallet', 'a_verifier', 'Facture marquée payée hors Wallet',
    "Le paiement n'est pas passé par le Wallet : à pointer avec le relevé bancaire.",
    actNormales.filter(e => e.source_type === 'reglement').map(e => ({ libelle: String(e.libelle || ''), date: e.date_ecriture, montant: totalDebit(e), ecritureId: e.id }))));

  res.push(anomalie('reglement_achat_hors_wallet', 'a_verifier', 'Facture fournisseur marquée payée hors Wallet',
    "Le paiement n'est pas passé par le Wallet : à pointer avec le relevé bancaire.",
    actNormales.filter(e => e.source_type === 'reglement_achat').map(e => ({ libelle: String(e.libelle || ''), date: e.date_ecriture, montant: totalDebit(e), ecritureId: e.id }))));

  // Lettrage (etape 3c) : reglements sans facture en face, factures payees en partie depuis longtemps
  const al = alertesLettrage(lettrer(x.ecritures, x.plan, x.lettragesManuels || []), x.aujourdhui);
  res.push(anomalie('encaissement_sans_facture', 'a_verifier', 'Paiement client sans facture en face',
    "Ce paiement reçu d'un client n'est relié à aucune facture : facture à créer, avoir, ou paiement à relier dans l'onglet Lettrage.",
    al.encaissementsSansFacture.map(l => ({ libelle: `${l.libAux || l.aux || 'Client'} — ${l.libelle}`, date: l.date, montant: Math.abs(l.montant), ecritureId: l.ecritureId, compte: l.compte }))));
  res.push(anomalie('paiement_fournisseur_sans_facture', 'a_verifier', 'Paiement fournisseur sans facture en face',
    "Ce paiement à un fournisseur n'est relié à aucune facture d'achat : demandez la facture, ou reliez le paiement dans l'onglet Lettrage.",
    al.paiementsSansFacture.map(l => ({ libelle: `${l.libAux || l.aux || 'Fournisseur'} — ${l.libelle}`, date: l.date, montant: Math.abs(l.montant), ecritureId: l.ecritureId, compte: l.compte }))));
  res.push(anomalie('reglement_partiel_ancien', 'a_verifier', 'Facture payée en partie depuis plus de 30 jours',
    'Il reste un montant dû sur cette facture : relancer le tiers, ou passer un avoir ou un escompte.',
    al.partielsAnciens.map(p => { const doc = p.lettre.lignes.find(l => ['VT', 'AC'].includes(l.journal)) || p.lettre.lignes[0]; return { libelle: `${p.tiers.libelle || p.tiers.aux || p.tiers.compte} — ${doc.libelle} (reste ${Math.abs(p.lettre.reste)})`, date: doc.date, montant: Math.abs(p.lettre.reste), ecritureId: doc.ecritureId, compte: p.tiers.compte }; })));

  res.push(anomalie('achat_a_verifier', 'a_verifier', 'Facture fournisseur à vérifier',
    "Le robot n'a pas pu valider seul cette facture (lecture incertaine, doublon possible ou nouveau fournisseur) : elle n'est pas encore en comptabilité.",
    (x.achats || []).filter(a => a.statut === 'a_verifier')
      .map(a => ({ libelle: `Facture ${a.numero || '(sans numéro)'} ${a.fournisseur_nom || ''}`.trim(), date: a.date_facture || a.created_at, montant: r2(a.montant_ttc) }))));

  // Immobilisations (etape 3d) : gros achat passe en charge, bien sans plan d'amortissement, bien sans piece
  const immos = x.immos || [];
  const liees = new Set(immos.filter(i => i.achat_id).map(i => String(i.achat_id)));
  const comptabilises = (x.achats || []).filter(a => (a.statut === 'validee' || a.statut === 'payee') && !liees.has(String(a.id)));
  const libAchat = (a: Ligne) => `Facture ${a.numero || '(sans numéro)'} ${a.fournisseur_nom || ''}`.trim();
  res.push(anomalie('achat_a_immobiliser', 'a_verifier', 'Gros achat passé en charge : bien durable ?',
    "Un bien durable (ordinateur, mobilier, machine, véhicule) de plus de 500 € HT s'immobilise et s'amortit sur plusieurs années. Immobilisez-le (Achats › la facture › Immobiliser), ou indiquez que c'est bien une charge.",
    comptabilises.filter(a => ressembleAUnBien(a)).map(a => ({ libelle: libAchat(a), date: a.date_facture || a.created_at, montant: r2(a.montant_ht ?? n(a.montant_ttc) - n(a.montant_tva)) }))));
  res.push(anomalie('immobilisation_sans_plan', 'a_verifier', "Bien à l'actif sans plan d'amortissement",
    "Cette facture est sur un compte d'immobilisation (classe 2) mais aucun plan d'amortissement n'existe : le bien n'est jamais amorti. Immobilisez-le depuis la facture pour fixer sa durée.",
    comptabilises.filter(a => /^2/.test(String(a.compte_charge || '')) && a.type_document !== 'avoir').map(a => ({ libelle: libAchat(a), date: a.date_facture || a.created_at, montant: r2(a.montant_ht ?? n(a.montant_ttc) - n(a.montant_tva)) }))));
  res.push(anomalie('immobilisation_sans_facture', 'a_verifier', 'Bien sans facture',
    "Ce bien a été ajouté à la main, sans facture d'achat ni numéro de pièce : gardez la facture d'origine (contrôle fiscal) et indiquez son numéro.",
    immos.filter(i => ['en_service', 'cedee', 'rebut'].includes(String(i.statut || 'en_service')) && !i.achat_id && !String(i.reference_piece || '').trim())
      .map(i => ({ libelle: String(i.libelle || 'Bien'), date: i.date_acquisition || i.date_mise_en_service, montant: r2(i.valeur_ht) }))));

  // Bilan d'ouverture (etape 3e) : equilibre, validation du cabinet, comptes comptes deux fois
  const ouv = x.ouverture;
  if (ouv) {
    res.push(anomalie('ouverture_desequilibree', 'bloquant', "Bilan d'ouverture déséquilibré",
      "Le total des débits doit être égal au total des crédits : tant qu'il ne l'est pas, les soldes de départ ne sont pas passés en comptabilité. Vérifiez les montants recopiés du dernier bilan (souvent : capitaux propres ou résultat de l'année d'avant).",
      ouv.equilibre ? [] : [{ libelle: `Débit ${ouv.totalDebit} / crédit ${ouv.totalCredit} (écart ${ouv.ecart})`, date: ouv.debut, montant: ouv.ecart }]));
    res.push(anomalie('ouverture_a_valider', 'a_verifier', "Bilan d'ouverture à valider par le cabinet",
      "Les soldes de départ viennent du dernier bilan de l'ancien comptable : le cabinet les compare à ce bilan puis les valide.",
      !ouv.valide && ouv.equilibre ? [{ libelle: `Soldes repris au ${ouv.debut}`, date: ouv.debut, montant: ouv.totalDebit }] : []));
    res.push(anomalie('ouverture_compte_double', 'a_verifier', "Bien compté deux fois dans le bilan d'ouverture ?",
      "Ce compte est saisi à la main alors que Xyra y met déjà les biens du registre des immobilisations : retirez la ligne saisie, ou le bien du registre.",
      ouv.comptesEnDouble.map(c => ({ libelle: `Compte ${c}`, date: ouv.debut, compte: c }))));
    res.push(anomalie('amortissements_anterieurs', 'a_verifier', 'Amortissements déjà passés à confirmer',
      "Ce bien a été acheté avant le début de la compta dans Xyra : Xyra a repris le chiffre de son plan. Recopiez celui du dernier bilan de l'ancien comptable (Immobilisations › le bien › Déjà amorti).",
      immos.filter(i => immoActive(i) && dateAchatImmo(i) < ouv.debut && String(i.date_mise_en_service) < ouv.debut && (i.amort_anterieur == null || String(i.amort_anterieur).trim() === '') && !((i.statut === 'cedee' || i.statut === 'rebut') && String(i.date_sortie || '') < ouv.debut))
        .map(i => ({ libelle: String(i.libelle || 'Bien'), date: i.date_mise_en_service, montant: r2(i.valeur_ht) }))));
  }

  // Factures attendues (etape 3e) : charge fixe dont la facture n'est pas arrivee
  const attendues = x.attendues || [];
  const occ = (statut: string) => attendues.flatMap(c => c.occurrences.filter(o => o.statut === statut).map(o => ({ c, o })));
  res.push(anomalie('facture_attendue_manquante', 'a_verifier', 'Facture attendue pas reçue',
    "Cette charge fixe revient à chaque échéance, mais sa facture n'est pas arrivée dans Achats plus de 7 jours après : demandez-la au fournisseur (ou transférez son e-mail à l'adresse Achats).",
    occ('en_retard').map(({ c, o }) => ({ libelle: `${c.fournisseur} — ${c.libelle} (échéance du ${o.echeance})`, date: o.echeance, montant: c.montant }))));
  res.push(anomalie('facture_attendue_payee_sans_facture', 'a_verifier', 'Charge payée sans sa facture',
    "Le paiement à ce fournisseur est passé à la banque, mais sa facture manque : sans elle, la TVA n'est pas récupérable et la charge peut être refusée en contrôle.",
    occ('payee_sans_facture').map(({ c, o }) => ({ libelle: `${c.fournisseur} — payé le ${o.paiement?.date} (échéance du ${o.echeance})`, date: o.paiement?.date || o.echeance, montant: o.paiement?.montant ?? c.montant }))));

  // Declarations de TVA (etape 4a)
  if (x.tva) {
    const t = x.tva;
    const fmtM = (v: number) => v.toFixed(2).replace('.', ',');
    res.push(anomalie('tva_reglages_a_confirmer', 'a_verifier', 'Réglages fiscaux à confirmer',
      "Xyra a choisi par défaut une déclaration de TVA chaque mois, sur les encaissements. Confirmez le régime de la société (Comptabilité › TVA › Réglages fiscaux) : les échéances et les montants en dépendent.",
      t.confirme ? [] : [{ libelle: 'Régime de TVA, impôt et date limite à confirmer' }]));
    const dues = t.periodes.filter(p => p.type !== 'acompte' || p.calcul.aPayer > 0);
    res.push(anomalie('tva_declaration_en_retard', 'a_verifier', 'Déclaration de TVA en retard',
      "La date limite est passée et la déclaration n'est pas marquée déposée dans Xyra. Si elle a été faite sur impots.gouv, marquez-la déposée ; sinon, déposez-la vite (majoration de retard).",
      dues.filter(p => p.statut === 'en_retard').map(p => ({ libelle: `${p.libelle} — limite le ${p.limite}`, date: p.limite, montant: p.calcul.aPayer || null }))));
    res.push(anomalie('tva_declaration_a_corriger', 'a_verifier', 'Déclaration de TVA à corriger',
      "Des pièces de la période ont été ajoutées ou modifiées après le dépôt : la TVA déclarée ne correspond plus à la compta. Régularisez sur la déclaration suivante (ligne saisie à la main) ou par une déclaration rectificative.",
      t.periodes.filter(p => p.ecart && (p.statut === 'deposee' || p.statut === 'validee')).map(p => ({ libelle: `${p.libelle} : déclaré ${fmtM(p.calcul.collectee)} collectée / ${fmtM(p.calcul.deductibleBiensServices + p.calcul.deductibleImmos)} déductible, maintenant ${fmtM(p.recalcul.collectee)} / ${fmtM(p.recalcul.deductibleBiensServices + p.recalcul.deductibleImmos)}`, date: p.fin, montant: p.ecart }))));
    const moisDe = (p: PeriodeEtat) => { const res: string[] = []; let [a, m] = p.debut.split('-').map(Number); while (`${a}-${String(m).padStart(2, '0')}` <= p.fin.slice(0, 7)) { res.push(`${a}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; a++; } } return res; };
    res.push(anomalie('tva_mois_non_verrouilles', 'a_verifier', 'TVA déclarée sur des mois encore ouverts',
      "La déclaration est déposée mais ses mois ne sont pas verrouillés : une pièce peut encore changer et rendre la déclaration fausse. Verrouillez les mois déclarés.",
      t.periodes.filter(p => p.type !== 'acompte' && (p.statut === 'deposee' || p.statut === 'validee')).flatMap(p => moisDe(p).filter(m => !t.verrous.has(m)).length ? [{ libelle: `${p.libelle} : ${moisDe(p).filter(m => !t.verrous.has(m)).join(', ')} pas verrouillé(s)`, date: p.fin }] : [])));
    res.push(anomalie('tva_ligne_manuelle', 'a_verifier', 'Ligne de TVA saisie à la main',
      "Une ligne de la déclaration a été saisie à la main (TVA due ou déductible en plus) : elle est passée en compte d'attente. Le cabinet vérifie la pièce et la classe dans le bon compte.",
      t.periodes.filter(p => (p.statut === 'deposee' || p.statut === 'validee') && (p.calcul.autreDue || p.calcul.autreDeductible)).map(p => ({ libelle: `${p.libelle}${p.declaration?.ajustements?.motif ? ` : ${p.declaration.ajustements.motif}` : ''}`, date: p.fin, montant: r2(p.calcul.autreDue - p.calcul.autreDeductible) }))));
    res.push(anomalie('tva_declaration_a_valider', 'a_verifier', 'Déclaration de TVA à valider par le cabinet',
      "La déclaration est déposée : le cabinet compare les montants aux pièces puis la valide.",
      t.periodes.filter(p => p.statut === 'deposee').map(p => ({ libelle: p.libelle, date: p.fin, montant: p.calcul.aPayer || null }))));
  }

  // Cloture des exercices (etape 4b)
  if (x.cloture?.length) {
    const fmtM = (v: number) => v.toFixed(2).replace('.', ',');
    const aCloturer = x.cloture.filter(c => c.termine && !c.cloturee);
    res.push(anomalie('cloture_a_faire', 'a_verifier', 'Exercice terminé à clôturer',
      "L'exercice est terminé : passez les écritures d'inventaire, calculez l'impôt puis clôturez-le (Comptabilité › Clôture). La clôture verrouille décembre ; la liasse fiscale est due début mai.",
      aCloturer.map(c => ({ libelle: `Exercice ${c.annee}`, date: `${c.annee}-12-31` }))));
    res.push(anomalie('cloture_inventaire_propose', 'a_verifier', "Écritures d'inventaire proposées par le robot",
      "Factures attendues jamais reçues, charges payées d'avance, clients impayés depuis plus de 6 mois ou stock : le robot propose des écritures d'inventaire. Ajoutez-les ou écartez-les avant la clôture.",
      aCloturer.filter(c => c.suggestions > 0).map(c => ({ libelle: `Exercice ${c.annee} : ${c.suggestions} proposition(s)`, date: `${c.annee}-12-31` }))));
    res.push(anomalie('cloture_impot_a_calculer', 'a_verifier', 'Impôt sur les sociétés à calculer',
      "Le calcul de l'impôt de l'exercice n'est pas encore enregistré (réintégrations, déficits, taux réduit PME) : il est nécessaire pour clôturer.",
      aCloturer.filter(c => c.impotRequis && !c.impotSaisi).map(c => ({ libelle: `Exercice ${c.annee}`, date: `${c.annee}-12-31` }))));
    res.push(anomalie('resultat_a_affecter', 'a_verifier', 'Résultat à affecter',
      "L'assemblée doit approuver les comptes dans les 6 mois après la clôture et décider de l'affectation du résultat (réserves, dividendes, report à nouveau). Saisissez sa décision dans Comptabilité › Clôture.",
      x.cloture.filter(c => c.cloturee && !c.affectee && c.resultatNet && x.aujourdhui > `${c.annee + 1}-06-30`).map(c => ({ libelle: `Résultat ${c.annee} : ${fmtM(c.resultatNet as number)}`, date: `${c.annee + 1}-06-30`, montant: c.resultatNet }))));
  }

  // Sens des comptes (soldes a ce jour)
  const soldes = new Map<string, { compte: string; aux: string; lib: string; solde: number }>();
  for (const e of x.ecritures) for (const l of lignesDe(e)) {
    const k = `${l.compte}|${l.compte_aux || ''}`;
    const s = soldes.get(k) || { compte: String(l.compte), aux: String(l.compte_aux || ''), lib: String(l.lib_aux || l.lib_compte || ''), solde: 0 };
    s.solde = r2(s.solde + n(l.debit) - n(l.credit));
    soldes.set(k, s);
  }
  const sens: Element[] = [];
  for (const s of soldes.values()) {
    if (s.compte === banque && s.solde <= -0.01) sens.push({ libelle: `Banque ${s.compte} créditrice (découvert ?)`, montant: s.solde, compte: s.compte });
    if (s.compte === clients && s.solde <= -0.01) sens.push({ libelle: `Client ${s.lib} créditeur : trop-perçu ou avoir à rembourser`, montant: s.solde, compte: s.compte });
    if (s.compte === personnel && s.solde >= 0.01) sens.push({ libelle: `Salarié ${s.lib} débiteur : remboursement supérieur à ses notes de frais`, montant: s.solde, compte: s.compte });
    if ((x.plan === 'PCG' || x.plan === 'SYSCOHADA') && /^47/.test(s.compte) && !(x.plan === 'SYSCOHADA' && /^47[67]/.test(s.compte)) && Math.abs(s.solde) >= 0.01) sens.push({ libelle: `Compte d'attente ${s.compte} non soldé`, montant: s.solde, compte: s.compte });
  }
  res.push(anomalie('sens_anormal', 'a_verifier', 'Compte dans un sens inhabituel',
    "Le solde de ces comptes est dans le sens contraire de l'habitude : à expliquer ou corriger.", sens));

  const moisCourant = x.aujourdhui.slice(0, 7);
  const d = new Date(`${moisCourant}-01T00:00:00`); d.setMonth(d.getMonth() - 1);
  const moisPrecedent = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const ouverts = [...new Set(x.ecritures.map(e => String(e.periode)))].filter(p => p < moisPrecedent && !x.periodesVerrouillees.has(p)).sort();
  res.push(anomalie('mois_non_verrouille', 'a_verifier', 'Mois terminé non verrouillé',
    'Un mois terminé depuis plus d’un mois peut encore changer. Verrouillez-le une fois vérifié.',
    ouverts.map(p => ({ libelle: p }))));

  return res.filter((a): a is Anomalie => !!a);
}

export function resumeControles(anomalies: Anomalie[]) {
  const bloquants = anomalies.filter(a => a.niveau === 'bloquant').reduce((s, a) => s + a.nb, 0);
  const aVerifier = anomalies.filter(a => a.niveau === 'a_verifier').reduce((s, a) => s + a.nb, 0);
  const ecartBanque = anomalies.some(a => a.code === 'ecart_banque');
  const piecesManquantes = anomalies.find(a => a.code === 'justificatif_absent')?.nb || 0;
  return { bloquants, aVerifier, ecartBanque, piecesManquantes, statut: bloquants > 0 ? 'bloque' : 'pre_revise' as 'bloque' | 'pre_revise' };
}

/** Avancement de l'exercice en cours : mois termines verrouilles. */
export function avancement(periodesVerrouillees: Set<string>, aujourdhui: string) {
  const annee = aujourdhui.slice(0, 4), moisCourant = Number(aujourdhui.slice(5, 7));
  const termines = Array.from({ length: moisCourant - 1 }, (_, i) => `${annee}-${String(i + 1).padStart(2, '0')}`);
  const verrouilles = termines.filter(p => periodesVerrouillees.has(p)).length;
  return { annee: Number(annee), termines: termines.length, verrouilles, pourcent: termines.length ? Math.round((verrouilles / termines.length) * 100) : null, cloture: `${annee}-12-31` };
}

/** Ce qui a change depuis la derniere revue (toutes les ecritures si jamais revu). */
export function nouveautes(ecritures: EcritureBase[], periodes: Ligne[], depuis: string | null) {
  const apres = (v: unknown) => !depuis || (!!v && String(v) > depuis);
  const elements: { type: 'nouvelle' | 'modifiee' | 'contrepassation'; ecriture: EcritureBase }[] = [];
  for (const e of ecritures) {
    if (apres(e.created_at)) elements.push({ type: e.source_type === 'contrepassation' ? 'contrepassation' : 'nouvelle', ecriture: e });
    else if (apres(e.updated_at) && String(e.updated_at) !== String(e.created_at)) elements.push({ type: 'modifiee', ecriture: e });
  }
  elements.sort((a, b) => String(b.ecriture.updated_at || b.ecriture.created_at).localeCompare(String(a.ecriture.updated_at || a.ecriture.created_at)));
  const moisVerrouilles = periodes.filter(p => p.statut === 'verrouillee' && apres(p.verrouillee_le)).map(p => String(p.periode)).sort();
  return {
    depuis,
    nb: elements.length,
    nouvelles: elements.filter(x => x.type === 'nouvelle').length,
    modifiees: elements.filter(x => x.type === 'modifiee').length,
    contrepassations: elements.filter(x => x.type === 'contrepassation').length,
    moisVerrouilles,
    elements: elements.slice(0, 200).map(x => ({ type: x.type, id: x.ecriture.id, date: x.ecriture.date_ecriture, journal: x.ecriture.journal, libelle: x.ecriture.libelle, montant: totalDebit(x.ecriture), statut: x.ecriture.statut })),
  };
}

const estCompteDeBilan = (compte: string) => /^[1-5]/.test(compte);

/** Balance de l'annee, mois par mois (mouvement debit - credit), avec report des comptes de bilan. */
export function balanceMensuelle(ecritures: EcritureBase[], annee: number, plan: PlanComptable = 'PCG') {
  const a = String(annee);
  const comptes = new Map<string, { compte: string; libelle: string; report: number; mois: number[]; debit: number; credit: number; solde: number }>();
  const resultats = new Map<string, number>();
  for (const e of ecritures) {
    const p = String(e.periode || '');
    if (p.slice(0, 4) > a) continue;
    for (const l of lignesDe(e)) {
      const c = String(l.compte);
      const avant = p.slice(0, 4) < a;
      // Annee passee : resultat reporte au compte de resultat (benefice / perte) jusqu'a son affectation (etape 4b)
      if (avant && !estCompteDeBilan(c)) { if (estCompteResultat(c, plan)) resultats.set(p.slice(0, 4), r2((resultats.get(p.slice(0, 4)) || 0) + n(l.credit) - n(l.debit))); continue; }
      const ligne = comptes.get(c) || { compte: c, libelle: String(l.lib_compte || ''), report: 0, mois: Array(12).fill(0), debit: 0, credit: 0, solde: 0 };
      const mvt = n(l.debit) - n(l.credit);
      if (avant) ligne.report = r2(ligne.report + mvt);
      else {
        const m = Number(p.slice(5, 7)) - 1;
        ligne.mois[m] = r2(ligne.mois[m] + mvt);
        ligne.debit = r2(ligne.debit + n(l.debit));
        ligne.credit = r2(ligne.credit + n(l.credit));
      }
      comptes.set(c, ligne);
    }
  }
  for (const [c, lib, mvt] of reportResultats(resultats, plan)) {
    const ligne = comptes.get(c) || { compte: c, libelle: lib, report: 0, mois: Array(12).fill(0), debit: 0, credit: 0, solde: 0 };
    ligne.report = r2(ligne.report + mvt);
    comptes.set(c, ligne);
  }
  const lignes = [...comptes.values()].map(l => ({ ...l, solde: r2(l.report + l.debit - l.credit) }))
    .filter(l => l.report !== 0 || l.debit !== 0 || l.credit !== 0).sort((x, y) => x.compte.localeCompare(y.compte));
  const totaux = { debit: r2(lignes.reduce((s, l) => s + l.debit, 0)), credit: r2(lignes.reduce((s, l) => s + l.credit, 0)), mois: Array.from({ length: 12 }, (_, i) => r2(lignes.reduce((s, l) => s + l.mois[i], 0))) };
  return { annee, lignes, totaux };
}

/** Resultat des annees passees, en a-nouveaux : [compte, libelle, mouvement debit - credit]. */
function reportResultats(resultats: Map<string, number>, plan: PlanComptable): [string, string, number][] {
  const K = comptesCloture(plan);
  let benefice = 0, perte = 0;
  for (const r of resultats.values()) { if (r > 0) benefice = r2(benefice + r); else perte = r2(perte - r); }
  const res: [string, string, number][] = [];
  if (benefice >= 0.005) res.push([K.benefice[0], K.benefice[1], -benefice]);
  if (perte >= 0.005) res.push([K.perte[0], K.perte[1], perte]);
  return res;
}

/** Grand livre d'un compte (ou de tous) sur l'annee, avec solde cumule. */
export function grandLivre(ecritures: EcritureBase[], annee: number, compte?: string | null, plan: PlanComptable = 'PCG') {
  const a = String(annee);
  const parCompte = new Map<string, { compte: string; libelle: string; report: number; lignes: Ligne[] }>();
  const resultats = new Map<string, number>();
  const tri = [...ecritures].sort((x, y) => String(x.date_ecriture).localeCompare(String(y.date_ecriture)) || String(x.created_at).localeCompare(String(y.created_at)));
  for (const e of tri) {
    const p = String(e.periode || '');
    if (p.slice(0, 4) > a) continue;
    for (const l of lignesDe(e)) {
      const c = String(l.compte);
      if (compte && c !== compte) continue;
      const avant = p.slice(0, 4) < a;
      if (avant && !estCompteDeBilan(c)) { if (estCompteResultat(c, plan)) resultats.set(p.slice(0, 4), r2((resultats.get(p.slice(0, 4)) || 0) + n(l.credit) - n(l.debit))); continue; }
      const g = parCompte.get(c) || { compte: c, libelle: String(l.lib_compte || ''), report: 0, lignes: [] };
      if (avant) g.report = r2(g.report + n(l.debit) - n(l.credit));
      else g.lignes.push({ ecritureId: e.id, date: e.date_ecriture, journal: e.journal, numero: e.numero || null, piece: e.piece_ref, libelle: e.libelle, aux: l.compte_aux ? `${l.compte_aux} ${l.lib_aux || ''}`.trim() : '', debit: r2(l.debit), credit: r2(l.credit) });
      parCompte.set(c, g);
    }
  }
  // Les comptes de resultat (filtre compte) ne sont pas lus avant : le report se calcule sur toutes les lignes
  for (const [c, lib, mvt] of reportResultats(compte ? resultatsAvant(ecritures, a, plan) : resultats, plan)) {
    if (compte && c !== compte) continue;
    const g = parCompte.get(c) || { compte: c, libelle: lib, report: 0, lignes: [] };
    g.report = r2(g.report + mvt);
    parCompte.set(c, g);
  }
  return [...parCompte.values()].sort((x, y) => x.compte.localeCompare(y.compte)).map(g => {
    let solde = g.report;
    const lignes = g.lignes.map(l => { solde = r2(solde + n(l.debit) - n(l.credit)); return { ...l, solde } as Ligne; });
    return { compte: g.compte, libelle: g.libelle, report: g.report, lignes, debit: r2(lignes.reduce((s, l) => s + l.debit, 0)), credit: r2(lignes.reduce((s, l) => s + l.credit, 0)), solde };
  });
}

function resultatsAvant(ecritures: EcritureBase[], a: string, plan: PlanComptable) {
  const res = new Map<string, number>();
  for (const e of ecritures) {
    const y = String(e.periode || '').slice(0, 4);
    if (!(y < a)) continue;
    for (const l of lignesDe(e)) if (estCompteResultat(l.compte, plan)) res.set(y, r2((res.get(y) || 0) + n(l.credit) - n(l.debit)));
  }
  return res;
}

const champ = (s: unknown) => String(s ?? '').replace(/[\t\r\n|]+/g, ' ').trim();
const montantFEC = (v: unknown) => r2(v).toFixed(2).replace('.', ',');
const dateFEC = (iso: unknown) => String(iso || '').slice(0, 10).replace(/-/g, '');

/**
 * FEC tire de la compta enregistree. Mois verrouilles : numeros definitifs ; mois ouverts : numeros
 * provisoires a la suite (ils changeront si une ecriture du mois est modifiee avant le verrouillage).
 */
export function fecDepuisBase(ecritures: EcritureBase[], annee: number, verrouilleesLe: Map<string, string>, siren: string | null, plan: PlanComptable, nomSociete?: string | null, lettragesManuels: LettrageManuel[] = []) {
  const a = String(annee);
  // Lettrage (etape 3c) : colonnes EcritureLet / DateLet (date seulement pour un lettrage complet)
  const lettres = lettrer(ecritures, plan, lettragesManuels).parLigne;
  const duMois = ecritures.filter(e => String(e.periode || '').slice(0, 4) === a && lignesDe(e).length >= 2)
    .sort((x, y) => String(x.date_ecriture).localeCompare(String(y.date_ecriture)) || String(x.created_at).localeCompare(String(y.created_at)));
  let dernier = duMois.map(e => Number(String(e.numero || '').slice(6)) || 0).reduce((s, v) => Math.max(s, v), 0);
  let provisoires = 0;
  const lignes = [ENTETE_FEC.join('\t')];
  const numeros = new Map<string, string>();
  // A-nouveaux (etape 4b) : soldes de bilan au 31/12 precedent et resultats des annees passees, en tete du fichier
  const an = lignesANouveaux(ecritures.filter(e => String(e.periode || '').slice(0, 4) < a).flatMap(e => lignesDe(e).map(l => ({ annee: Number(String(e.periode).slice(0, 4)), compte: String(l.compte), libCompte: l.lib_compte, aux: l.compte_aux, libAux: l.lib_aux, debit: n(l.debit), credit: n(l.credit) }))), annee, plan);
  if (an.length >= 2) {
    const d = `${a}0101`, valid = dateFEC(verrouilleesLe.get(`${annee - 1}-12`) || `${a}-01-01`);
    for (const l of an) lignes.push(['AN', JOURNAUX.AN, `AN${a}000001`, d, l.compte, l.libCompte, l.aux || '', l.libAux || '', `AN-${a}`, d, `A-nouveaux au 01/01/${a}`, montantFEC(l.debit), montantFEC(l.credit), '', '', valid, '', ''].map(champ).join('\t'));
  }
  for (const e of duMois) {
    let num = e.numero ? String(e.numero) : '';
    if (!num) { dernier++; provisoires++; num = `EC${a}${String(dernier).padStart(6, '0')}`; }
    numeros.set(String(e.id), num);
    const valid = verrouilleesLe.get(String(e.periode)) || e.date_ecriture;
    for (const l of [...lignesDe(e)].sort((x, y) => n(x.ordre) - n(y.ordre))) {
      lignes.push([e.journal, JOURNAUX[e.journal] || e.journal, num, dateFEC(e.date_ecriture), l.compte, l.lib_compte, l.compte_aux || '', l.lib_aux || '', e.piece_ref || '', dateFEC(e.date_piece || e.date_ecriture), e.libelle, montantFEC(l.debit), montantFEC(l.credit), lettres.get(String(l.id))?.lettre || '', dateFEC(lettres.get(String(l.id))?.date || ''), dateFEC(valid), l.montant_devise != null && l.devise_origine ? montantFEC(l.montant_devise) : '', l.devise_origine || ''].map(champ).join('\t'));
    }
  }
  const sirenPropre = String(siren || '').replace(/\D/g, '').slice(0, 9);
  return {
    contenu: lignes.join('\r\n') + '\r\n',
    nomFichier: plan === 'PCG'
      ? `${sirenPropre.length === 9 ? sirenPropre : '000000000'}FEC${annee}1231.txt`
      : `Journal-${plan}-${String(nomSociete || 'societe').normalize('NFD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'societe'}-${annee}.txt`,
    nbEcritures: duMois.length + (an.length >= 2 ? 1 : 0), provisoires, numeros,
  };
}

// ── Revision par blocs (etape 2b) ───────────────────────────────────────────
// Les comptes sont regroupes en blocs (cycles de revision). Un bloc sans mouvement ni anomalie
// n'apparait pas (pas de stock = pas de bloc stock). Statut d'un bloc :
// bloque (anomalie bloquante) / pre_revise (robot) / revise (collaborateur) / supervise (expert)
// / a_revoir (valide puis modifie : ses comptes ont bouge depuis la validation).

export type CycleId = 'tresorerie' | 'ventes' | 'achats' | 'personnel' | 'etat' | 'groupe' | 'capitaux' | 'autres';
export const NOMS_CYCLES: Record<CycleId, string> = {
  tresorerie: 'Trésorerie', ventes: 'Ventes et clients', achats: 'Achats et charges', personnel: 'Personnel',
  etat: 'TVA et impôts', groupe: 'Groupe et associés', capitaux: 'Capitaux et immobilisations', autres: 'Autres comptes',
};
const PREFIXES: Record<string, Partial<Record<CycleId, string[]>>> = {
  PCG: { tresorerie: ['5'], ventes: ['41', '7'], achats: ['40', '6'], personnel: ['42', '43', '64'], etat: ['44', '63', '69'], groupe: ['45'], capitaux: ['1', '2', '3'] },
  SYSCOHADA: { tresorerie: ['5'], ventes: ['41', '7'], achats: ['40', '6'], personnel: ['42', '43', '66'], etat: ['44', '64', '89'], groupe: ['45', '46'], capitaux: ['1', '2', '3'] },
  CGNC: { tresorerie: ['5'], ventes: ['34', '7'], achats: ['44', '6'], personnel: ['443', '617'], etat: ['345', '445'], groupe: ['446'], capitaux: ['1', '2', '3'] },
};
const ORDRE_CYCLES: CycleId[] = ['tresorerie', 'ventes', 'achats', 'personnel', 'etat', 'groupe', 'capitaux', 'autres'];

/** Bloc d'un compte : le prefixe le plus long l'emporte (ex. CGNC 443 personnel avant 44 achats). */
export function cycleDuCompte(compte: string, plan: PlanComptable): CycleId {
  const table = PREFIXES[plan] || PREFIXES.PCG;
  let meilleur: CycleId = 'autres', long = 0;
  for (const [cycle, prefixes] of Object.entries(table) as [CycleId, string[]][]) {
    for (const p of prefixes) if (String(compte).startsWith(p) && p.length > long) { meilleur = cycle; long = p.length; }
  }
  return meilleur;
}

// Bloc des anomalies qui ne portent pas sur une ecriture ou un compte precis
const CYCLE_ANOMALIE: Record<string, CycleId> = { ecart_banque: 'tresorerie', banque_a_pointer: 'tresorerie', encaissement_sans_facture: 'ventes', reglement_partiel_ancien: 'ventes', paiement_fournisseur_sans_facture: 'achats', reglement_hors_wallet: 'tresorerie', reglement_achat_hors_wallet: 'tresorerie', achat_a_immobiliser: 'capitaux', immobilisation_sans_plan: 'capitaux', immobilisation_sans_facture: 'capitaux', ouverture_desequilibree: 'capitaux', ouverture_a_valider: 'capitaux', ouverture_compte_double: 'capitaux', amortissements_anterieurs: 'capitaux', facture_attendue_manquante: 'achats', facture_attendue_payee_sans_facture: 'achats', tva_reglages_a_confirmer: 'etat', tva_declaration_en_retard: 'etat', tva_declaration_a_corriger: 'etat', tva_mois_non_verrouilles: 'etat', tva_ligne_manuelle: 'etat', tva_declaration_a_valider: 'etat', cloture_a_faire: 'capitaux', cloture_inventaire_propose: 'capitaux', cloture_impot_a_calculer: 'etat', resultat_a_affecter: 'capitaux', achat_a_verifier: 'achats', justificatif_absent: 'achats', echeance_absente: 'ventes', creance_ancienne: 'ventes' };
// Anomalies qui concernent tout le dossier : elles bloquent tous les blocs
const ANOMALIES_GLOBALES = ['non_enregistre', 'mois_non_verrouille'];

/** Instantane d'un bloc sur l'exercice : empreinte (change si une ligne bouge) et soldes par compte. */
export function instantaneCycle(ecritures: EcritureBase[], annee: number, cycle: CycleId, plan: PlanComptable) {
  const a = String(annee);
  const parts: string[] = [];
  const soldes: Record<string, number> = {};
  for (const e of ecritures) {
    if (String(e.periode || '').slice(0, 4) !== a) continue;
    for (const l of lignesDe(e)) {
      const c = String(l.compte);
      if (cycleDuCompte(c, plan) !== cycle) continue;
      parts.push([e.id, c, l.compte_aux || '', r2(l.debit), r2(l.credit)].join(':'));
      soldes[c] = r2((soldes[c] || 0) + n(l.debit) - n(l.credit));
    }
  }
  parts.sort();
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0; }
  return { empreinte: `${parts.length}-${h1.toString(16)}${h2.toString(16)}`, soldes };
}

export type Validation = Ligne & { cycle: string; statut: 'revise' | 'supervise'; empreinte: string; soldes?: Record<string, number> | null; revise_le?: string | null; supervise_le?: string | null };
export type StatutCycle = 'bloque' | 'pre_revise' | 'revise' | 'supervise' | 'a_revoir';

/**
 * Etat de chaque bloc de l'exercice. mode : 'solo' (robot puis expert) ou 'equipe'
 * (robot, collaborateur, puis expert). Les droits d'action dependent du role de la personne.
 */
export function etatCycles(x: { ecritures: EcritureBase[]; anomalies: Anomalie[]; validations: Validation[]; annee: number; plan: PlanComptable; mode: 'solo' | 'equipe'; role?: 'expert' | 'collaborateur' | null; userId?: string | null }) {
  const parId = new Map(x.ecritures.map(e => [String(e.id), e]));
  const balN = balanceMensuelle(x.ecritures, x.annee, x.plan), balN1 = balanceMensuelle(x.ecritures, x.annee - 1, x.plan);
  const soldeN1 = new Map(balN1.lignes.map(l => [l.compte, l.solde]));
  // Anomalies rangees par bloc
  const parCycle = new Map<CycleId, { bloquants: number; aVerifier: number; liste: { code: string; titre: string; niveau: Niveau; element: Element }[] }>();
  const ajouter = (c: CycleId, a: Anomalie, el: Element) => {
    const v = parCycle.get(c) || { bloquants: 0, aVerifier: 0, liste: [] };
    if (a.niveau === 'bloquant') v.bloquants++; else v.aVerifier++;
    v.liste.push({ code: a.code, titre: a.titre, niveau: a.niveau, element: el });
    parCycle.set(c, v);
  };
  let bloquantsGlobaux = 0;
  for (const a of x.anomalies) {
    if (ANOMALIES_GLOBALES.includes(a.code)) { if (a.niveau === 'bloquant') bloquantsGlobaux += a.nb; continue; }
    for (const el of a.elements) {
      const cycles = new Set<CycleId>();
      if (el.compte) cycles.add(cycleDuCompte(el.compte, x.plan));
      else if (el.ecritureId && parId.has(String(el.ecritureId))) lignesDe(parId.get(String(el.ecritureId))!).forEach(l => cycles.add(cycleDuCompte(String(l.compte), x.plan)));
      else cycles.add(CYCLE_ANOMALIE[a.code] || 'autres');
      cycles.forEach(c => ajouter(c, a, el));
    }
  }
  const a = String(x.annee);
  return ORDRE_CYCLES.map(id => {
    const comptes = balN.lignes.filter(l => cycleDuCompte(l.compte, x.plan) === id);
    const anomalies = parCycle.get(id) || { bloquants: 0, aVerifier: 0, liste: [] };
    const val = x.validations.find(v => v.cycle === id) || null;
    if (!comptes.length && !anomalies.liste.length && !val) return null;
    const inst = instantaneCycle(x.ecritures, x.annee, id, x.plan);
    const change = !!val && val.empreinte !== inst.empreinte;
    const dateVisa = val ? String(val.supervise_le || val.revise_le || '') : '';
    // Comptes et ecritures qui ont bouge depuis la validation
    const comptesModifies = change ? [...new Set([...Object.keys(inst.soldes), ...Object.keys(val?.soldes || {})])].filter(c => r2(inst.soldes[c] || 0) !== r2(val?.soldes?.[c] || 0)) : [];
    const ecrituresModifiees = change ? x.ecritures.filter(e => String(e.periode || '').slice(0, 4) === a && (String(e.created_at) > dateVisa || String(e.updated_at) > dateVisa) && lignesDe(e).some(l => cycleDuCompte(String(l.compte), x.plan) === id))
      .slice(0, 100).map(e => ({ id: e.id, date: e.date_ecriture, journal: e.journal, libelle: e.libelle, montant: totalDebit(e), statut: e.statut })) : [];
    const bloque = anomalies.bloquants + bloquantsGlobaux > 0;
    const statut: StatutCycle = change ? 'a_revoir' : val ? val.statut : bloque ? 'bloque' : 'pre_revise';
    // Droits : rien tant qu'une anomalie bloquante reste ; en equipe, revision puis supervision par une autre personne
    const role = x.role || null;
    const pret = !bloque && (statut === 'pre_revise' || statut === 'a_revoir');
    const peutReviser = x.mode === 'equipe' && !!role && pret;
    const peutSuperviser = role === 'expert' && !bloque && (x.mode === 'solo' ? pret || statut === 'revise' : statut === 'revise' && val?.revise_par !== x.userId);
    return {
      id, nom: NOMS_CYCLES[id], statut, bloque, bloquantsGlobaux,
      anomalies: { bloquants: anomalies.bloquants, aVerifier: anomalies.aVerifier, liste: anomalies.liste.slice(0, 100) },
      comptes: comptes.map(l => ({ compte: l.compte, libelle: l.libelle, solde: l.solde, soldeN1: r2(soldeN1.get(l.compte) || 0), variation: r2(l.solde - (soldeN1.get(l.compte) || 0)), modifie: comptesModifies.includes(l.compte) })),
      validation: val ? { statut: val.statut, revise_par: val.revise_par_email || null, revise_le: val.revise_le || null, supervise_par: val.supervise_par_email || null, supervise_le: val.supervise_le || null } : null,
      comptesModifies, ecrituresModifiees,
      peutReviser, peutSuperviser, peutAnnuler: role === 'expert' && !!val,
      instantane: inst,
    };
  }).filter((c): c is NonNullable<typeof c> => !!c);
}

export function resumeCycles(cycles: { statut: StatutCycle }[]) {
  return { total: cycles.length, supervises: cycles.filter(c => c.statut === 'supervise').length, revises: cycles.filter(c => c.statut === 'revise').length, aRevoir: cycles.filter(c => c.statut === 'a_revoir').length, bloques: cycles.filter(c => c.statut === 'bloque').length };
}

/** Revue guidee d'un mois : 5 etapes, chacune avec son resultat. */
export function revueDuMois(x: { ecritures: EcritureBase[]; anomalies: Anomalie[]; periode: string; plan: PlanComptable; periodesVerrouillees: Set<string> }) {
  const { periode } = x;
  const duMois = x.ecritures.filter(e => String(e.periode) === periode);
  const dansLeMois = (el: Element) => (el.date ? String(el.date).slice(0, 7) === periode : el.ecritureId ? duMois.some(e => e.id === el.ecritureId) : false);
  const anomaliesMois = x.anomalies.filter(a => a.code !== 'mois_non_verrouille' && a.code !== 'ecart_banque' && a.code !== 'sens_anormal')
    .map(a => ({ ...a, elements: a.elements.filter(dansLeMois) })).filter(a => a.elements.length).map(a => ({ ...a, nb: a.elements.length }));
  const banque = comptesDuPlan(x.plan).banque[0];
  let entrees = 0, sorties = 0, nbBanque = 0;
  const prefixeBanque = banque.slice(0, 3);
  for (const e of duMois) for (const l of lignesDe(e)) if (String(l.compte).startsWith(prefixeBanque)) { entrees = r2(entrees + n(l.debit)); sorties = r2(sorties + n(l.credit)); nbBanque++; }
  // Variations inhabituelles : charges et produits du mois a plus de 2 fois leur moyenne des 3 mois precedents
  const mvt = (p: string) => { const m = new Map<string, { lib: string; v: number }>(); for (const e of x.ecritures) if (String(e.periode) === p) for (const l of lignesDe(e)) { const c = String(l.compte); if (!/^[67]/.test(c)) continue; const v = m.get(c) || { lib: String(l.lib_compte || ''), v: 0 }; v.v = r2(v.v + Math.abs(n(l.debit) - n(l.credit))); m.set(c, v); } return m; };
  const precedents = [1, 2, 3].map(k => { const d = new Date(`${periode}-01T00:00:00`); d.setMonth(d.getMonth() - k); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  const actuel = mvt(periode), avant = precedents.map(mvt);
  const variations = [...actuel.entries()].map(([c, { lib, v }]) => { const moy = r2(avant.reduce((s, m) => s + (m.get(c)?.v || 0), 0) / 3); return { compte: c, libelle: lib, mois: v, moyenne: moy }; })
    .filter(x2 => x2.moyenne > 0 && x2.mois > 2 * x2.moyenne && x2.mois - x2.moyenne >= 50).sort((p, q) => (q.mois - q.moyenne) - (p.mois - p.moyenne));
  const bloquants = anomaliesMois.filter(a => a.niveau === 'bloquant').reduce((s, a) => s + a.nb, 0);
  const ecartBanque = x.anomalies.find(a => a.code === 'ecart_banque') || null;
  const sens = x.anomalies.find(a => a.code === 'sens_anormal') || null;
  const verrouille = x.periodesVerrouillees.has(periode);
  return {
    periode, nbEcritures: duMois.length,
    etapes: [
      { id: 'a_jour', titre: 'Comptabilité à jour', ok: true, detail: `${duMois.length} écriture(s) ce mois-ci, enregistrées depuis les documents à l'ouverture du dossier.` },
      { id: 'operations', titre: 'Opérations à vérifier', ok: anomaliesMois.length === 0, detail: anomaliesMois.length ? `${anomaliesMois.reduce((s, a) => s + a.nb, 0)} point(s) dont ${bloquants} bloquant(s).` : 'Aucun point sur les écritures du mois.', anomalies: anomaliesMois },
      { id: 'banque', titre: 'Banque', ok: !ecartBanque, entrees, sorties, detail: `${nbBanque} mouvement(s) sur le compte de banque. ${ecartBanque ? 'Écart entre la compta et le Wallet : voir les contrôles.' : 'Compta = Wallet au centime (sur tout le dossier).'}` },
      { id: 'soldes', titre: 'Soldes et variations inhabituels', ok: !variations.length && !sens, detail: `${variations.length} variation(s) de plus du double de la moyenne des 3 mois précédents${sens ? `, ${sens.nb} compte(s) dans un sens inhabituel` : ''}.`, variations, sens: sens?.elements || [] },
      { id: 'cloture', titre: 'Clôture du mois', ok: verrouille, detail: verrouille ? 'Mois verrouillé par l’entreprise : il ne peut plus changer.' : 'Mois encore ouvert : l’entreprise le verrouille dans Comptabilité (bouton « Verrouiller le mois ») une fois la revue faite.' },
    ],
  };
}

// ── Validation du mois, visa du bilan, reciprocite du groupe (etape 2c) ─────────────────────────

/** Empreinte de toutes les lignes d'une periode ('2026-11' ou '2026') : change si une ligne bouge. */
export function empreintePeriode(ecritures: EcritureBase[], prefixe: string) {
  const parts: string[] = [];
  for (const e of ecritures) {
    if (!String(e.periode || '').startsWith(prefixe)) continue;
    for (const l of lignesDe(e)) parts.push([e.id, e.statut, l.compte, l.compte_aux || '', r2(l.debit), r2(l.credit)].join(':'));
  }
  parts.sort();
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0; }
  return `${parts.length}-${h1.toString(16)}${h2.toString(16)}`;
}

export type Visa = Ligne & { type: 'mois' | 'bilan'; periode: string; empreinte: string; valide_le: string; valide_par_email?: string | null };

/** Ecritures d'une periode ajoutees ou modifiees apres une date (visa). */
function modifieesDepuis(ecritures: EcritureBase[], prefixe: string, depuis: string) {
  return ecritures.filter(e => String(e.periode || '').startsWith(prefixe) && (String(e.created_at) > depuis || String(e.updated_at) > depuis))
    .slice(0, 100).map(e => ({ id: e.id, date: e.date_ecriture, journal: e.journal, libelle: e.libelle, montant: totalDebit(e), statut: e.statut }));
}

/**
 * Validation d'un mois par le cabinet : seulement si l'entreprise l'a verrouille et qu'il ne reste
 * aucune anomalie bloquante sur ce mois. Valide puis modifie : « a revoir ».
 */
export function etatMois(x: { ecritures: EcritureBase[]; anomalies: Anomalie[]; periode: string; plan: PlanComptable; periodesVerrouillees: Set<string>; visa?: Visa | null }) {
  const revue = revueDuMois({ ecritures: x.ecritures, anomalies: x.anomalies, periode: x.periode, plan: x.plan, periodesVerrouillees: x.periodesVerrouillees });
  const bloquants = (revue.etapes[1].anomalies || []).filter(a => a.niveau === 'bloquant').reduce((s, a) => s + a.nb, 0);
  const verrouille = x.periodesVerrouillees.has(x.periode);
  const raisons: string[] = [];
  if (!verrouille) raisons.push("Le mois n'est pas encore verrouillé par l'entreprise.");
  if (bloquants) raisons.push(`${bloquants} anomalie(s) bloquante(s) sur ce mois.`);
  if (x.anomalies.some(a => a.code === 'ecart_banque' && a.niveau === 'bloquant')) raisons.push('La comptabilité ne correspond pas au Wallet : voir les contrôles.');
  const empreinte = empreintePeriode(x.ecritures, x.periode);
  const v = x.visa || null;
  const change = !!v && v.empreinte !== empreinte;
  return {
    periode: x.periode, statut: !v ? 'non_valide' : change ? 'a_revoir' : 'valide',
    validation: v ? { par: v.valide_par_email || null, le: v.valide_le } : null,
    peutValider: !raisons.length && (!v || change), raisons, empreinte,
    ecrituresModifiees: change ? modifieesDepuis(x.ecritures, x.periode, String(v!.valide_le)) : [],
  };
}

/**
 * Visa du bilan : conditions verifiees par le robot. Le visa enregistre l'empreinte de l'exercice ;
 * toute ecriture ajoutee ou modifiee ensuite est signalee (« modifie apres visa »).
 */
export function etatBilan(x: { ecritures: EcritureBase[]; anomalies: Anomalie[]; annee: number; aujourdhui: string; periodesVerrouillees: Set<string>; cycles: { statut: StatutCycle; nom: string }[]; visa?: Visa | null; demandesOuvertes?: number; cloturee?: boolean | null }) {
  const a = String(x.annee);
  const termine = x.aujourdhui > `${a}-12-31`;
  const nonVerrouilles = Array.from({ length: 12 }, (_, i) => `${a}-${String(i + 1).padStart(2, '0')}`).filter(p => !x.periodesVerrouillees.has(p));
  const bloquants = x.anomalies.filter(an => an.niveau === 'bloquant').reduce((s, an) => s + an.nb, 0);
  const nonSupervises = x.cycles.filter(c => c.statut !== 'supervise');
  const conditions = [
    { id: 'termine', libelle: "L'exercice est terminé", ok: termine, detail: termine ? `Clos le 31/12/${a}.` : `L'exercice se termine le 31/12/${a}.` },
    { id: 'verrouille', libelle: 'Les 12 mois sont verrouillés par l’entreprise', ok: !nonVerrouilles.length, detail: nonVerrouilles.length ? `${nonVerrouilles.length} mois encore ouvert(s).` : 'Tous les mois sont verrouillés.' },
    { id: 'bloquants', libelle: 'Aucune anomalie bloquante', ok: !bloquants, detail: bloquants ? `${bloquants} anomalie(s) bloquante(s) : voir les contrôles.` : 'Le robot ne trouve rien de bloquant.' },
    ...(x.cloturee == null ? [] : [{ id: 'cloture', libelle: 'L’exercice est clôturé dans Xyra (inventaire et impôt passés)', ok: !!x.cloturee, detail: x.cloturee ? 'Clôture faite.' : 'À faire dans l’onglet Clôture.' }]),
    { id: 'blocs', libelle: 'Tous les blocs sont supervisés', ok: x.cycles.length > 0 && !nonSupervises.length, detail: !x.cycles.length ? 'Aucune écriture sur cet exercice.' : nonSupervises.length ? `À superviser : ${nonSupervises.map(c => c.nom).join(', ')}.` : 'Tous les blocs sont supervisés.' },
  ];
  const empreinte = empreintePeriode(x.ecritures, a);
  const v = x.visa || null;
  const change = !!v && v.empreinte !== empreinte;
  return {
    annee: x.annee, statut: !v ? 'non_vise' : change ? 'modifie_apres_visa' : 'vise',
    visa: v ? { par: v.valide_par_email || null, le: v.valide_le } : null,
    conditions, peutViser: conditions.every(c => c.ok) && (!v || change), empreinte,
    avertissements: x.demandesOuvertes ? [`${x.demandesOuvertes} demande(s) à l'entreprise encore ouverte(s).`] : [],
    ecrituresModifiees: change ? modifieesDepuis(x.ecritures, a, String(v!.valide_le)) : [],
  };
}

/**
 * Reciprocite du groupe : chaque transfert entre societes porte la meme reference des deux cotes
 * (INTERCO-...). Le robot rapproche les deux comptabilites sur le compte courant de groupe :
 * contrepartie absente, ou montants differents (meme devise).
 */
export function reciprociteGroupe(societes: { companyId: string; nom: string; devise: string; plan: PlanComptable; ecritures: EcritureBase[] }[], annee: number) {
  const a = String(annee);
  const parRef = new Map<string, { companyId: string; nom: string; devise: string; montant: number; date: string; libelle: string }[]>();
  const soldes: { companyId: string; nom: string; devise: string; solde: number }[] = [];
  for (const s of societes) {
    const groupe = comptesDuPlan(s.plan).groupe[0];
    let solde = 0;
    for (const e of s.ecritures) {
      if (e.statut !== 'active' || String(e.periode || '').slice(0, 4) > a) continue;
      const mt = r2(lignesDe(e).filter(l => String(l.compte) === groupe).reduce((t, l) => t + n(l.debit) - n(l.credit), 0));
      solde = r2(solde + mt);
      const ref = String(e.piece_ref || '');
      if (!ref.startsWith('INTERCO-') || String(e.periode || '').slice(0, 4) !== a || !mt) continue;
      const liste = parRef.get(ref) || [];
      liste.push({ companyId: s.companyId, nom: s.nom, devise: s.devise, montant: mt, date: String(e.date_ecriture || ''), libelle: String(e.libelle || '') });
      parRef.set(ref, liste);
    }
    soldes.push({ companyId: s.companyId, nom: s.nom, devise: s.devise, solde });
  }
  const ecarts: { ref: string; type: 'contrepartie_absente' | 'montant_different'; libelle: string; date: string; cotes: { nom: string; montant: number; devise: string }[]; ecart: number | null }[] = [];
  let rapproches = 0;
  for (const [ref, cotes] of parRef) {
    const c = cotes.map(x2 => ({ nom: x2.nom, montant: x2.montant, devise: x2.devise }));
    if (cotes.length < 2) { ecarts.push({ ref, type: 'contrepartie_absente', libelle: cotes[0].libelle, date: cotes[0].date, cotes: c, ecart: null }); continue; }
    const [p, q] = cotes;
    if (p.devise === q.devise && Math.abs(r2(p.montant + q.montant)) >= 0.01) { ecarts.push({ ref, type: 'montant_different', libelle: p.libelle, date: p.date, cotes: c, ecart: r2(p.montant + q.montant) }); continue; }
    rapproches++;
  }
  ecarts.sort((x2, y) => y.date.localeCompare(x2.date));
  return { annee, societes: soldes, nbTransferts: parRef.size, rapproches, ecarts };
}
