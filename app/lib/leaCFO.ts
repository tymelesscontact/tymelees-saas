import { convertir } from './tauxChange';

// Lea, directrice financiere du groupe : calculs fixes (aucune IA, aucun cout), rien n'est execute sans clic.
// Prevision a 30 jours de chaque societe = tresorerie actuelle + factures a encaisser dans les 30 jours
// (pas encore en retard) - charges fixes du mois - cout employeur du mois.
// Une societe qui passerait sous le seuil critique recoit une proposition d'avance en compte courant
// de la societe qui a le plus de marge au-dessus du seuil de confort, sans jamais la faire passer dessous.

export type SocieteLea = {
  id: string; nom: string; devise?: string | null;
  solde_local: number; charges_local: number; equipe_local: number; a_encaisser_30j_local: number;
};
export type AnalyseLea = { id: string; nom: string; devise: string; prevision: number; seuil_critique: number; seuil_confort: number; etat: 'tendu' | 'a_surveiller' | 'confortable' };
export type PropositionLea = {
  from_company_id: string; to_company_id: string; de: string; vers: string;
  montant: number; devise: string; montant_recu: number; devise_recue: string; echeance: string; raison: string;
};

const arrondiHaut = (v: number, devise: string) => {
  const pas = devise === 'XOF' || devise === 'XAF' || devise === 'JPY' ? 10000 : 100;
  return Math.ceil(v / pas) * pas;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

export function analyseLea(
  societes: SocieteLea[], seuilsEur: { critique: number; bas: number }, taux: Record<string, number>, aujourdhui = new Date(),
): { analyse: AnalyseLea[]; propositions: PropositionLea[] } {
  const analyse: AnalyseLea[] = societes.map(s => {
    const devise = s.devise || 'EUR';
    const prevision = r2(Number(s.solde_local || 0) + Number(s.a_encaisser_30j_local || 0) - Number(s.charges_local || 0) - Number(s.equipe_local || 0));
    const critique = r2(convertir(seuilsEur.critique, 'EUR', devise, taux));
    const confort = r2(convertir(seuilsEur.bas, 'EUR', devise, taux));
    return { id: s.id, nom: s.nom, devise, prevision, seuil_critique: critique, seuil_confort: confort,
      etat: prevision < critique ? 'tendu' : prevision < confort ? 'a_surveiller' : 'confortable' };
  });

  // Besoins (en euros pour comparer) : remonter au seuil de confort
  const besoins = analyse.filter(a => a.etat === 'tendu')
    .map(a => ({ a, besoinEur: convertir(a.seuil_confort - a.prevision, a.devise, 'EUR', taux) }))
    .sort((x, y) => y.besoinEur - x.besoinEur);
  // Marges des preteuses : au-dessus du seuil de confort, et jamais plus que la tresorerie disponible aujourd'hui
  const marges = new Map(analyse.filter(a => a.etat === 'confortable').map(a => {
    const s = societes.find(x => x.id === a.id)!;
    const dispo = Math.min(a.prevision - a.seuil_confort, Number(s.solde_local || 0));
    return [a.id, Math.max(0, convertir(dispo, a.devise, 'EUR', taux))];
  }));

  const echeance = new Date(aujourdhui.getTime() + 90 * 86400000).toISOString().slice(0, 10);
  const propositions: PropositionLea[] = [];
  for (const { a, besoinEur } of besoins) {
    let reste = besoinEur;
    const preteuses = [...marges.entries()].filter(([, m]) => m > 0).sort((x, y) => y[1] - x[1]);
    for (const [pid, margeEur] of preteuses) {
      if (reste <= 0) break;
      const p = analyse.find(x => x.id === pid)!;
      // Montant dans la devise de la preteuse, arrondi au-dessus, plafonne a sa marge
      const margeLocale = convertir(margeEur, 'EUR', p.devise, taux);
      let montant = arrondiHaut(convertir(Math.min(reste, margeEur), 'EUR', p.devise, taux), p.devise);
      if (montant > margeLocale) montant = Math.floor(margeLocale);
      if (montant <= 0) continue;
      const montantEur = convertir(montant, p.devise, 'EUR', taux);
      marges.set(pid, margeEur - montantEur);
      reste -= montantEur;
      propositions.push({
        from_company_id: pid, to_company_id: a.id, de: p.nom, vers: a.nom,
        montant, devise: p.devise, montant_recu: r2(convertir(montant, p.devise, a.devise, taux)), devise_recue: a.devise, echeance,
        raison: `${a.nom} passerait à ${a.prevision.toLocaleString('fr-FR')} ${a.devise} dans 30 jours, sous le seuil critique de ${a.seuil_critique.toLocaleString('fr-FR')} ${a.devise}.`,
      });
    }
  }
  return { analyse, propositions };
}
