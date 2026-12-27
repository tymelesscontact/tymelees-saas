// Note de sante de la compta (etape 3e « Xyra, ton propre comptable »), sur 100.
// Fichier sans dependance : navigateur et serveur.
//
// Six points, chacun explique : ce qui fait perdre des points et ce qu'il faut faire pour les regagner.
//   Erreurs bloquantes 30 · Banque reliee 20 · Factures reliees a leur paiement 15 ·
//   Factures attendues recues 15 · Justificatifs 10 · Mois verrouilles a temps 10.

import type { Anomalie } from './revision';

export type PointSante = { id: string; titre: string; points: number; max: number; detail: string; action: string | null; onglet: string | null };
export type NoteSante = { note: number; niveau: 'excellente' | 'bonne' | 'a_ameliorer' | 'fragile'; libelle: string; points: PointSante[] };

export type EntreeSante = {
  anomalies: Anomalie[];
  mouvementsBanque: { total: number; aPointer: number };
  reglements: number;          // paiements de clients et de fournisseurs passes en comptabilite
  attendues: { echues: number; recues: number; chargesSuivies: number; chargesSansFournisseur: number };
  documents: number;           // factures d'achat, notes de frais et biens a justifier
};

const nb = (anomalies: Anomalie[], ...codes: string[]) => anomalies.filter(a => codes.includes(a.code)).reduce((s, a) => s + a.nb, 0);
const proportion = (max: number, manque: number, total: number) => (total > 0 ? Math.round(max * Math.max(0, 1 - manque / total)) : max);
const pluriel = (k: number, mot: string) => `${k} ${mot}${k > 1 && !/[sx]$/.test(mot) ? 's' : ''}`;

export function noteSante(x: EntreeSante): NoteSante {
  const a = x.anomalies || [];
  const points: PointSante[] = [];

  const bloquants = a.filter(z => z.niveau === 'bloquant').reduce((s, z) => s + z.nb, 0);
  points.push({ id: 'bloquants', titre: 'Erreurs bloquantes', max: 30, points: Math.max(0, 30 - 10 * bloquants),
    detail: bloquants ? `${pluriel(bloquants, 'erreur')} empêche${bloquants > 1 ? 'nt' : ''} la compta d'être juste (écriture déséquilibrée, document absent, banque différente du Wallet…).` : 'Aucune erreur bloquante.',
    action: bloquants ? 'Corrigez les points en rouge de la revue du robot (Comptabilité › Mon cabinet).' : null, onglet: bloquants ? 'cabinet' : null });

  const aPointer = x.mouvementsBanque.aPointer;
  points.push({ id: 'banque', titre: 'Banque reliée', max: 20, points: proportion(20, aPointer, x.mouvementsBanque.total),
    detail: x.mouvementsBanque.total ? (aPointer ? `${pluriel(aPointer, 'mouvement')} de banque sur ${x.mouvementsBanque.total} ne ${aPointer > 1 ? 'sont' : 'est'} relié${aPointer > 1 ? 's' : ''} à aucun document.` : 'Chaque mouvement de banque est relié à son document.') : 'Aucune banque connectée ou importée : seul le Wallet est suivi.',
    action: aPointer ? 'Comptabilité › Banque : reliez chaque mouvement à sa facture, ou indiquez pourquoi il n’en a pas.' : x.mouvementsBanque.total ? null : 'Connectez votre banque (Comptabilité › Banque) pour que tout soit vérifié.', onglet: aPointer || !x.mouvementsBanque.total ? 'banque' : null });

  const nonRelies = nb(a, 'encaissement_sans_facture', 'paiement_fournisseur_sans_facture', 'reglement_partiel_ancien');
  points.push({ id: 'lettrage', titre: 'Factures reliées à leur paiement', max: 15, points: proportion(15, nonRelies, Math.max(x.reglements, nonRelies)),
    detail: nonRelies ? `${pluriel(nonRelies, 'paiement')} sans facture en face, ou facture payée en partie depuis longtemps.` : 'Chaque paiement est relié à sa facture.',
    action: nonRelies ? 'Onglet Lettrage du cabinet, ou créez la facture qui manque.' : null, onglet: nonRelies ? 'cabinet' : null });

  const { echues, recues } = x.attendues;
  const manquantes = echues - recues;
  points.push({ id: 'attendues', titre: 'Factures attendues reçues', max: 15, points: proportion(15, manquantes, echues),
    detail: echues ? (manquantes ? `${pluriel(manquantes, 'facture')} de charges fixes (loyer, abonnements…) pas encore reçue${manquantes > 1 ? 's' : ''} sur ${echues}.` : (echues > 1 ? `Les ${echues} factures attendues sont arrivées.` : 'La facture attendue est arrivée.')) : (x.attendues.chargesSansFournisseur ? 'Aucune charge fixe n’est suivie : indiquez leur fournisseur pour que Xyra attende chaque facture.' : 'Aucune charge fixe à suivre pour l’instant.'),
    action: manquantes ? 'Comptabilité › Charges : demandez les factures en retard à vos fournisseurs.' : (!echues && x.attendues.chargesSansFournisseur ? 'Comptabilité › Charges : ajoutez le fournisseur de chaque charge.' : null), onglet: manquantes || (!echues && x.attendues.chargesSansFournisseur) ? 'charges' : null });

  const sansPiece = nb(a, 'justificatif_absent', 'immobilisation_sans_facture', 'piece_absente');
  points.push({ id: 'justificatifs', titre: 'Justificatifs', max: 10, points: proportion(10, sansPiece, Math.max(x.documents, sansPiece)),
    detail: sansPiece ? `${pluriel(sansPiece, 'dépense')} sans pièce justificative ou sans numéro de pièce.` : 'Chaque dépense a sa pièce.',
    action: sansPiece ? 'Ajoutez la photo du ticket ou la facture (notes de frais, immobilisations).' : null, onglet: sansPiece ? 'cabinet' : null });

  const ouverts = nb(a, 'mois_non_verrouille');
  points.push({ id: 'verrouillage', titre: 'Mois verrouillés à temps', max: 10, points: Math.max(0, 10 - 3 * ouverts),
    detail: ouverts ? `${pluriel(ouverts, 'mois')} terminé${ouverts > 1 ? 's' : ''} depuis plus d'un mois ${ouverts > 1 ? 'sont' : 'est'} encore modifiable${ouverts > 1 ? 's' : ''}.` : 'Les mois terminés sont verrouillés.',
    action: ouverts ? 'Comptabilité › Journal : verrouillez les mois vérifiés.' : null, onglet: ouverts ? 'journal' : null });

  const note = points.reduce((s, p) => s + p.points, 0);
  const niveau = note >= 90 ? 'excellente' : note >= 75 ? 'bonne' : note >= 50 ? 'a_ameliorer' : 'fragile';
  const libelle = { excellente: 'Excellente', bonne: 'Bonne', a_ameliorer: 'À améliorer', fragile: 'Fragile' }[niveau];
  return { note, niveau, libelle, points };
}
