import { NextResponse } from 'next/server';
import { immosDuDossier, achatsDuDossier, ouvertureDuDossier, synchroniser, duDossier, type Sb, type Dossier } from './comptaEnregistree';
import { achatsEnDevise } from './comptabilite';
import { achatComptabilise } from './achats';
import { tauxDuJour, convertir } from './tauxChange';
import { comptesDuPlan } from './pays';
import { etatOuverture, compteOuvertureValide, debutCompta, MAX_LIGNES_OUVERTURE, type LigneOuverture } from './ouverture';

// Bilan d'ouverture (etape 3e) cote serveur : lecture et actions, communes a l'entreprise
// (app/api/ouverture) et a son cabinet (app/api/cabinet). Memes controles des deux cotes.
// Table bilans_ouverture : un bilan par dossier (RLS sans politique : serveur seul).

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
const err = (message: string, statut = 400) => NextResponse.json({ error: message }, { status: statut });
const court = (v: unknown, max: number) => (v == null ? '' : String(v).replace(/[<>\u0000-\u001f]/g, ' ').trim().slice(0, max));
const r2 = (v: number) => Math.round(v * 100) / 100;
const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const tableAbsente = (e: unknown) => { const x = e as { code?: string; message?: string }; return x?.code === '42P01' || x?.code === 'PGRST205' || /bilans_ouverture|amort_anterieur/.test(String(x?.message || '')); };
const BASE_A_JOUR = "La base de données doit être mise à jour (script SQL « bilan d'ouverture ») avant de saisir le bilan d'ouverture.";

async function contexte(sb: Sb, tenantId: string, dossier: Dossier) {
  const [ouverture, immos, achats, periodes] = await Promise.all([
    ouvertureDuDossier(sb, tenantId, dossier.companyId),
    immosDuDossier(sb, tenantId, dossier.companyId),
    achatsDuDossier(sb, tenantId, dossier.companyId),
    duDossier(sb.from('periodes_comptables').select('periode').eq('tenant_id', tenantId).eq('statut', 'verrouillee'), dossier.companyId).then((r: Ligne) => (r.data || []).map((p: Ligne) => String(p.periode))),
  ]);
  const { taux } = await tauxDuJour();
  const conv = achatsEnDevise(achats, { vers: dossier.devise, conv: (m: number, de: string, vers: string) => convertir(m, de, vers, taux) });
  const parId = new Map(conv.filter(a => a.id && achatComptabilise(a)).map(a => [String(a.id), a]));
  return { ouverture, immos, parId, verrous: periodes as string[] };
}

/** Bilan d'ouverture du dossier : lignes saisies, lignes des biens repris, totaux, equilibre. */
export async function lireOuverture(sb: Sb, tenantId: string, dossier: Dossier) {
  try {
    // Base pas encore a jour (script SQL) : l'ecran l'explique au lieu d'une erreur
    const { error: e0 } = await sb.from('bilans_ouverture').select('id').limit(1);
    if (e0 && tableAbsente(e0)) return NextResponse.json({ ouverture: null, base_a_jour: false, devise: dossier.devise, plan: dossier.plan, comptes: comptesProposes(dossier) });
    const { ouverture, immos, parId, verrous } = await contexte(sb, tenantId, dossier);
    const etat = etatOuverture(ouverture, immos, parId, dossier.plan);
    const debut = debutCompta(ouverture);
    return NextResponse.json({
      ouverture: ouverture ? { id: ouverture.id, date_debut: debut, lignes: ouverture.lignes || [], valide_le: ouverture.valide_le || null, valide_par_email: ouverture.valide_par_email || null, updated_at: ouverture.updated_at || null } : null,
      etat, base_a_jour: true, devise: dossier.devise, plan: dossier.plan, comptes: comptesProposes(dossier),
      fige: !!debut && verrous.includes(debut.slice(0, 7)),
      dernier_verrou: [...verrous].sort().pop() || null,
    });
  } catch (e) {
    if (tableAbsente(e)) return NextResponse.json({ ouverture: null, base_a_jour: false, devise: dossier.devise, plan: dossier.plan, comptes: comptesProposes(dossier) });
    console.error('ouverture GET', e);
    return err('Lecture impossible pour le moment', 500);
  }
}

/** Comptes les plus courants d'un bilan, dans le plan du pays : aide a la saisie. */
function comptesProposes(dossier: Dossier) {
  const K = comptesDuPlan(dossier.plan);
  const P: Record<string, [string, string][]> = {
    PCG: [['101300', 'Capital souscrit appelé versé'], ['106100', 'Réserve légale'], ['110000', 'Report à nouveau (créditeur)'], ['119000', 'Report à nouveau (débiteur)'], ['120000', "Résultat de l'exercice (bénéfice)"], ['129000', "Résultat de l'exercice (perte)"], ['164000', 'Emprunts auprès des établissements de crédit'], ['455000', 'Compte courant d’associé'], ['445510', 'TVA à décaisser'], ['445670', 'Crédit de TVA à reporter'], ['421000', 'Personnel — rémunérations dues'], ['431000', 'Sécurité sociale'], ['444000', 'État — impôt sur les bénéfices'], ['275000', 'Dépôts et cautionnements versés'], ['370000', 'Stocks de marchandises']],
    SYSCOHADA: [['101300', 'Capital souscrit, appelé, versé'], ['111000', 'Réserve légale'], ['121000', 'Report à nouveau créditeur'], ['129000', 'Report à nouveau débiteur'], ['131000', 'Résultat net : bénéfice'], ['139000', 'Résultat net : perte'], ['162000', 'Emprunts auprès des établissements de crédit'], ['462000', 'Associés, comptes courants'], ['443100', 'État, TVA facturée'], ['445100', 'État, TVA récupérable'], ['422000', 'Personnel, rémunérations dues'], ['275000', 'Dépôts et cautionnements versés'], ['311000', 'Marchandises']],
    CGNC: [['111900', 'Capital social'], ['114000', 'Réserve légale'], ['116100', 'Report à nouveau (solde créditeur)'], ['116900', 'Report à nouveau (solde débiteur)'], ['119100', 'Résultat net en instance d’affectation (créditeur)'], ['119900', 'Résultat net en instance d’affectation (débiteur)'], ['148100', 'Emprunts auprès des établissements de crédit'], ['446300', 'Comptes courants des associés'], ['445500', 'État — TVA facturée'], ['345500', 'État — TVA récupérable'], ['443200', 'Rémunérations dues au personnel'], ['248600', 'Dépôts et cautionnements versés'], ['311100', 'Marchandises']],
  };
  const base: [string, string][] = [[K.banque[0], 'Banque — Wallet Xyra'], [K.clients[0], 'Clients (factures non encore payées)'], [K.fournisseurs[0], 'Fournisseurs (factures non encore payées)']];
  return [...base, ...(P[dossier.plan] || P.PCG)].map(([compte, libelle]) => ({ compte, libelle }));
}

function lignesSaisies(brutes: unknown): { lignes: LigneOuverture[] } | { erreur: string } {
  if (!Array.isArray(brutes)) return { erreur: 'Lignes invalides' };
  if (brutes.length > MAX_LIGNES_OUVERTURE) return { erreur: `${MAX_LIGNES_OUVERTURE} lignes au plus` };
  const lignes: LigneOuverture[] = [];
  for (const [i, b] of brutes.entries()) {
    const l = (b || {}) as Ligne;
    const compte = court(l.compte, 8).replace(/\s/g, '');
    const debit = Number(String(l.debit ?? '').replace(',', '.')) || 0, credit = Number(String(l.credit ?? '').replace(',', '.')) || 0;
    if (!compte && !debit && !credit) continue; // ligne vide
    if (!compteOuvertureValide(compte)) return { erreur: `Ligne ${i + 1} : compte « ${compte || 'vide'} » invalide (un compte de bilan, classes 1 à 5, de 3 à 8 chiffres)` };
    if (!isFinite(debit) || !isFinite(credit) || debit < 0 || credit < 0 || debit > 1e12 || credit > 1e12) return { erreur: `Ligne ${i + 1} : montant invalide` };
    if (debit && credit) return { erreur: `Ligne ${i + 1} : un solde est soit au débit, soit au crédit` };
    if (!debit && !credit) return { erreur: `Ligne ${i + 1} : montant manquant` };
    lignes.push({ compte, libelle: court(l.libelle, 120) || null, aux: court(l.aux, 17).replace(/[^A-Za-z0-9_-]/g, '') || null, lib_aux: court(l.lib_aux, 80) || null, debit: r2(debit), credit: r2(credit) });
  }
  return { lignes };
}

/**
 * Actions : enregistrer (date de debut + lignes), valider / annuler_validation (cabinet),
 * supprimer. Refus si un mois du debut ou d'avant est deja verrouille dans Xyra.
 */
export async function actionOuverture(sb: Sb, tenantId: string, dossier: Dossier, body: Ligne, opts: { cabinet?: { email: string } | null } = {}) {
  try {
    const action = String(body.action || '');
    const { ouverture, verrous } = await contexte(sb, tenantId, dossier);
    const debutActuel = debutCompta(ouverture);
    // Mois du debut verrouille : les soldes de depart sont figes (une correction passerait par le mois en cours)
    if (debutActuel && verrous.includes(debutActuel.slice(0, 7)) && action !== 'valider' && action !== 'annuler_validation')
      return err("Le mois de début est verrouillé : le bilan d'ouverture ne peut plus changer. Passez une écriture de correction avec votre cabinet.", 409);

    if (action === 'enregistrer') {
      const debut = String(body.date_debut || '').slice(0, 10);
      if (!debutCompta({ date_debut: debut })) return err('Date de début invalide : choisissez le 1er jour d’un mois (en général le début de votre exercice)');
      if (debut > aujourdhui()) return err('La date de début ne peut pas être dans le futur');
      if (debut < '2000-01-01') return err('Date de début trop ancienne');
      // Des mois deja verrouilles avant ce debut, ou le mois du debut : leurs ecritures disparaitraient
      const bloques = verrous.filter(p => p <= debut.slice(0, 7)).sort();
      if (bloques.length) return err(`Des mois sont déjà verrouillés dans Xyra jusqu’à ${bloques[bloques.length - 1]} : la compta y est déjà tenue. Choisissez une date de début après ce mois.`, 409);
      const ls = lignesSaisies(body.lignes);
      if ('erreur' in ls) return err(ls.erreur);
      const maj = { date_debut: debut, lignes: ls.lignes, valide_le: null, valide_par_email: null, updated_at: new Date().toISOString() };
      if (ouverture?.id) {
        const { error } = await sb.from('bilans_ouverture').update(maj).eq('id', ouverture.id).eq('tenant_id', tenantId);
        if (error) throw error;
      } else {
        const { error } = await sb.from('bilans_ouverture').insert({ ...maj, tenant_id: tenantId, company_id: dossier.companyId });
        if (error) { if (error.code === '23505') return err('Un bilan d’ouverture existe déjà pour cette société : rechargez la page', 409); throw error; }
      }
      await synchroniser(sb, tenantId, dossier);
      return NextResponse.json({ success: true });
    }

    if (!ouverture?.id) return err("Aucun bilan d'ouverture", 404);

    if (action === 'valider' || action === 'annuler_validation') {
      if (!opts.cabinet) return err('Seul votre cabinet peut valider le bilan d’ouverture', 403);
      if (action === 'valider') {
        const { immos, parId } = await contexte(sb, tenantId, dossier);
        const e = etatOuverture(ouverture, immos, parId, dossier.plan);
        if (!e?.equilibre) return err('Bilan déséquilibré : impossible de le valider', 409);
      }
      const { error } = await sb.from('bilans_ouverture').update(action === 'valider'
        ? { valide_le: new Date().toISOString(), valide_par_email: opts.cabinet.email }
        : { valide_le: null, valide_par_email: null }).eq('id', ouverture.id).eq('tenant_id', tenantId);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (action === 'supprimer') {
      const { error } = await sb.from('bilans_ouverture').delete().eq('id', ouverture.id).eq('tenant_id', tenantId);
      if (error) throw error;
      await synchroniser(sb, tenantId, dossier);
      return NextResponse.json({ success: true });
    }
    return err('Action inconnue');
  } catch (e) {
    if (tableAbsente(e)) return err(BASE_A_JOUR, 503);
    console.error('ouverture POST', e);
    return err('Enregistrement impossible pour le moment', 500);
  }
}
