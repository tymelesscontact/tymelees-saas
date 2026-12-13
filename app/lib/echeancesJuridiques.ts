import { reglesPays } from './pays';

// Echeances juridiques annuelles d'une societe, calculees depuis sa date de cloture (MM-JJ) :
// - assemblee generale d'approbation des comptes : 6 mois apres la cloture
//   (France art. L223-26 / L225-100 C. com. ; OHADA AUSCGIE art. 140 ; Maroc lois 5-96 et 17-95) ;
// - depot des comptes au greffe : 1 mois apres l'approbation (France : 2 mois si depot en ligne ;
//   OHADA AUSCGIE art. 269 ; Maroc : 30 jours).
// Autres pays : seulement l'assemblee, delai usuel, a confirmer avec le comptable.

export type TypeObligation = 'ag' | 'depot';
export type Echeance = {
  type: TypeObligation; libelle: string; exercice: number; limite: string; base: string;
  fait_le: string | null; statut: 'fait' | 'en_retard' | 'bientot' | 'a_venir'; jours: number; aConfirmer: boolean;
};

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function plusMois(d: Date, mois: number) {
  const r = new Date(d.getFullYear(), d.getMonth() + mois, 1);
  const dernier = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(d.getDate(), dernier));
  return r;
}

/** Date de cloture du dernier exercice termine (au plus tard aujourd'hui). */
export function derniereCloture(dateCloture: string | null | undefined, aujourdhui = new Date()): Date {
  const [mm, jj] = String(dateCloture || '12-31').split('-').map(Number);
  const mois = mm >= 1 && mm <= 12 ? mm - 1 : 11;
  const fin = (a: number) => { const d = new Date(a, mois + 1, 0).getDate(); return new Date(a, mois, Math.min(jj || 31, d)); };
  const cetteAnnee = fin(aujourdhui.getFullYear());
  const jour = new Date(aujourdhui.getFullYear(), aujourdhui.getMonth(), aujourdhui.getDate());
  return cetteAnnee <= jour ? cetteAnnee : fin(aujourdhui.getFullYear() - 1);
}

/** Echeances du dernier exercice clos, avec ce qui est deja fait (table company_obligations). */
export function echeancesSociete(
  societe: { pays?: string | null; date_cloture?: string | null },
  faits: { type: string; exercice: number; fait_le: string | null }[],
  aujourdhui = new Date(),
): Echeance[] {
  const regles = reglesPays(societe.pays);
  const cloture = derniereCloture(societe.date_cloture, aujourdhui);
  const exercice = cloture.getFullYear();
  const jour = new Date(aujourdhui.getFullYear(), aujourdhui.getMonth(), aujourdhui.getDate());
  const fait = (t: TypeObligation) => faits.find(f => f.type === t && Number(f.exercice) === exercice)?.fait_le || null;
  const etat = (limite: Date, faitLe: string | null) => {
    const jours = Math.round((limite.getTime() - jour.getTime()) / 86400000);
    const statut: Echeance['statut'] = faitLe ? 'fait' : jours < 0 ? 'en_retard' : jours <= 30 ? 'bientot' : 'a_venir';
    return { jours, statut };
  };
  const connu = regles.code !== 'AUTRE' && regles.code !== 'AE';
  const agFaite = fait('ag');
  const limiteAg = plusMois(cloture, 6);
  const liste: Echeance[] = [{
    type: 'ag', libelle: "Assemblée générale d'approbation des comptes", exercice, limite: iso(limiteAg),
    base: `6 mois après la clôture du ${cloture.toLocaleDateString('fr-FR')}`, fait_le: agFaite, ...etat(limiteAg, agFaite), aConfirmer: !connu,
  }];
  if (connu) {
    // Le depot se compte depuis l'approbation reelle si elle est faite, sinon depuis la date limite de l'assemblee
    const depart = agFaite ? new Date(`${agFaite}T00:00:00`) : limiteAg;
    const limiteDepot = plusMois(depart, 1);
    const depotFait = fait('depot');
    liste.push({
      type: 'depot', libelle: 'Dépôt des comptes au greffe', exercice, limite: iso(limiteDepot),
      base: regles.code === 'FR' ? "1 mois après l'approbation (2 mois si dépôt en ligne)" : "1 mois après l'approbation",
      fait_le: depotFait, ...etat(limiteDepot, depotFait), aConfirmer: false,
    });
  }
  return liste;
}
