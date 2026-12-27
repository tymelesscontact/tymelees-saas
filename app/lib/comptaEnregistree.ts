import { donneesEnDevise, achatsEnDevise, banqueEnDevise, ecrituresAEnregistrer, type BanqueCompta, type EcritureEnregistrable, type OuvertureCompta, type DeclarationTva, type ClotureCompta } from './comptabilite';
import { reglesPays, type PlanComptable } from './pays';
import { tauxDuJour, convertir } from './tauxChange';

// Comptabilite enregistree (etape 1 « Xyra, ton propre comptable »).
// Les ecritures sont calculees comme le FEC (app/lib/comptabilite.ts) puis enregistrees en base :
// - document nouveau : ecriture creee (dans le mois en cours si son mois est verrouille) ;
// - document modifie, mois ouvert : ecriture remplacee ;
// - document modifie ou disparu, mois verrouille : contre-passation dans le mois en cours (+ nouvelle
//   ecriture si le document existe encore). Un mois verrouille n'est jamais reecrit.
// - verrouillage : mois termine, mois precedents de l'annee deja verrouilles, ecritures equilibrees ;
//   numerotation definitive continue par exercice (annee civile) a ce moment-la.
// Tables : ecritures_comptables, lignes_ecriture, periodes_comptables (RLS sans politique : serveur seul).

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PERIODE_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
// Client Supabase serveur (cle service) ; type souple pour pouvoir le simuler dans les tests
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Sb = any;
export type Dossier = { companyId: string | null; devise: string; plan: PlanComptable };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;

const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const r2 = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;

// Toutes les lignes d'une requete (Supabase renvoie 1000 lignes au plus par appel)
export async function tout(construire: () => any, pas = 1000): Promise<Ligne[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res: Ligne[] = [];
  for (let debut = 0; ; debut += pas) {
    const { data, error } = await construire().range(debut, debut + pas - 1);
    if (error) throw error;
    res.push(...(data || []));
    if (!data || data.length < pas) return res;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const duDossier = (q: any, companyId: string | null) => (companyId ? q.eq('company_id', companyId) : q.is('company_id', null));

/**
 * Factures fournisseurs du dossier (etape 3a). Tant que le script SQL n'a pas cree la table
 * (base pas encore a jour), la comptabilite continue sans elles, comme avant.
 */
export async function achatsDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<Ligne[]> {
  try {
    return await tout(() => duDossier(sb.from('factures_achat').select('*').eq('tenant_id', tenantId), companyId).order('created_at'));
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err?.code === '42P01' || err?.code === 'PGRST205' || /factures_achat/.test(String(err?.message || ''))) return [];
    throw e;
  }
}

/**
 * Immobilisations du dossier (etape 3d). Tant que le script SQL n'a pas cree la table,
 * la comptabilite continue sans elles, comme avant.
 */
export async function immosDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<Ligne[]> {
  try {
    return await tout(() => duDossier(sb.from('immobilisations').select('*').eq('tenant_id', tenantId), companyId).order('date_mise_en_service').order('id'));
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err?.code === '42P01' || err?.code === 'PGRST205' || /immobilisations/.test(String(err?.message || ''))) return [];
    throw e;
  }
}

/**
 * Bilan d'ouverture du dossier (etape 3e). Tant que le script SQL n'a pas cree la table,
 * la comptabilite continue sans, comme avant (tout est recalcule depuis le debut).
 */
export async function ouvertureDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<OuvertureCompta> {
  const { data, error } = await duDossier(sb.from('bilans_ouverture').select('*').eq('tenant_id', tenantId), companyId).maybeSingle();
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205' || /bilans_ouverture/.test(String(error.message || ''))) return null;
    throw error;
  }
  return data || null;
}

/**
 * Declarations de TVA du dossier (etape 4a). Tant que le script SQL n'a pas cree la table,
 * la comptabilite continue sans, comme avant.
 */
export async function declarationsDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<DeclarationTva[]> {
  const { data, error } = await duDossier(sb.from('declarations_tva').select('*').eq('tenant_id', tenantId), companyId).order('periode_debut');
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205' || /declarations_tva/.test(String(error.message || ''))) return [];
    throw error;
  }
  return (data || []) as DeclarationTva[];
}

/**
 * Clotures d'exercice (etape 4b) : inventaire, impot et affectation du resultat. Tant que le script SQL
 * n'a pas cree la table, la comptabilite continue sans, comme avant.
 */
export async function cloturesDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<ClotureCompta[]> {
  const { data, error } = await duDossier(sb.from('clotures_exercice').select('*').eq('tenant_id', tenantId), companyId).order('annee');
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205' || /clotures_exercice/.test(String(error.message || ''))) return [];
    throw error;
  }
  return (data || []) as ClotureCompta[];
}

/** Charges fixes du dossier (loyer, assurance, abonnements...), y compris les anciennes sans societe. */
export async function chargesDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<Ligne[]> {
  let q = sb.from('charges').select('*').eq('tenant_id', tenantId);
  q = companyId ? q.or(`company_id.eq.${companyId},company_id.is.null`) : q.is('company_id', null);
  const { data, error } = await q.order('created_at');
  if (error) return [];
  return data || [];
}

/**
 * Comptes bancaires et mouvements de banque du dossier (etape 3b). Tant que le script SQL n'a pas
 * cree les tables, la comptabilite continue sans eux, comme avant.
 */
export async function banqueDuDossier(sb: Sb, tenantId: string, companyId: string | null): Promise<BanqueCompta> {
  try {
    const comptes = await tout(() => duDossier(sb.from('wallet_ibans').select('*').eq('tenant_id', tenantId), companyId).order('created_at'));
    const ids = comptes.map(c => c.id).filter(Boolean);
    if (!ids.length) return { comptes, lignes: [] };
    const lignes = await tout(() => sb.from('banque_lignes').select('id,compte_id,date_operation,montant,devise,libelle,contrepartie,reference,statut,pointe_type,pointe_id,note').eq('tenant_id', tenantId).in('compte_id', ids).order('date_operation').order('id'));
    return { comptes, lignes };
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err?.code === '42P01' || err?.code === 'PGRST205' || err?.code === '42703' || /banque_lignes|company_id|column .* does not exist/.test(String(err?.message || ''))) return { comptes: [], lignes: [] };
    throw e;
  }
}

export async function lireDossier(sb: Sb, tenantId: string, companyIdBrut: unknown): Promise<Dossier | null> {
  const companyId = typeof companyIdBrut === 'string' && UUID_RE.test(companyIdBrut) ? companyIdBrut : null;
  if (!companyId) return { companyId: null, devise: 'EUR', plan: 'PCG' };
  const { data: soc } = await sb.from('companies').select('id,devise,pays').eq('id', companyId).eq('tenant_id', tenantId).maybeSingle();
  if (!soc) return null; // societe d'un autre compte
  const regles = reglesPays(soc.pays);
  return {
    companyId,
    devise: String(soc.devise || regles.devise || 'EUR').toUpperCase(),
    plan: regles.planComptable === 'LIBRE' ? 'PCG' : regles.planComptable,
  };
}

async function periodesVerrouillees(sb: Sb, tenantId: string, companyId: string | null) {
  const { data } = await duDossier(sb.from('periodes_comptables').select('periode').eq('tenant_id', tenantId).eq('statut', 'verrouillee'), companyId);
  return new Set<string>((data || []).map((p: Ligne) => String(p.periode)));
}

function lignesPourBase(ecritureId: string, tenantId: string, lignes: EcritureEnregistrable['lignes']) {
  return lignes.map((l, i) => ({
    ecriture_id: ecritureId, tenant_id: tenantId, ordre: i + 1,
    compte: l.compte, lib_compte: l.libCompte, compte_aux: l.aux, lib_aux: l.libAux,
    debit: l.debit, credit: l.credit, montant_devise: l.montantDevise, devise_origine: l.deviseOrigine,
  }));
}

export async function synchroniser(sb: Sb, tenantId: string, dossier: Dossier) {
  const { companyId, devise, plan } = dossier;
  // Documents du dossier (une societe ou, sans societe, la societe principale)
  const [wallet, factures, notes, achats, banque, immos] = await Promise.all([
    tout(() => duDossier(sb.from('wallet_transactions').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    tout(() => duDossier(sb.from('factures').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    tout(() => duDossier(sb.from('notes_frais').select('*').eq('tenant_id', tenantId), companyId).order('created_at')),
    achatsDuDossier(sb, tenantId, companyId),
    banqueDuDossier(sb, tenantId, companyId),
    immosDuDossier(sb, tenantId, companyId),
  ]);
  const [ouverture, declarations, clotures] = await Promise.all([ouvertureDuDossier(sb, tenantId, companyId), declarationsDuDossier(sb, tenantId, companyId), cloturesDuDossier(sb, tenantId, companyId)]);
  const { taux } = await tauxDuJour();
  const cible = { vers: devise, conv: (m: number, de: string, vers: string) => convertir(m, de, vers, taux) };
  const cd = donneesEnDevise(wallet, factures, notes, cible);
  const calculees = new Map(ecrituresAEnregistrer(cd.wallet, cd.factures, cd.notes, plan, achatsEnDevise(achats, cible), banqueEnDevise(banque, cible), immos, undefined, ouverture, declarations, clotures).map(e => [e.cle, e]));

  const verrous = await periodesVerrouillees(sb, tenantId, companyId);
  // Un mois est fige s'il est verrouille ou anterieur au dernier mois verrouille de la meme annee
  // (numerotation chronologique de l'exercice). L'annee precedente reste ouverte tant qu'elle n'est pas verrouillee.
  const fige = (p: unknown) => {
    const m = String(p);
    return verrous.has(m) || [...verrous].some(v => v.slice(0, 4) === m.slice(0, 4) && m <= v);
  };
  const jour = aujourdhui(), moisCourant = jour.slice(0, 7);
  const existantes = await tout(() => duDossier(sb.from('ecritures_comptables').select('id,cle,periode,empreinte,journal,piece_ref,libelle').eq('tenant_id', tenantId).eq('statut', 'active').neq('source_type', 'contrepassation'), companyId));
  const parCle = new Map(existantes.map(e => [String(e.cle), e]));
  const bilan = { creees: 0, remplacees: 0, contrepassees: 0, supprimees: 0 };

  const inserer = async (e: EcritureEnregistrable, corrigeId: string | null = null) => {
    const verrouille = fige(e.periode);
    // Mois verrouille : l'ecriture entre dans le mois en cours, avec la date de sa piece dans le libelle
    const date = verrouille ? jour : e.date;
    const libelle = verrouille ? `${e.libelle} (piece du ${e.date})`.slice(0, 200) : e.libelle;
    const { data, error } = await sb.from('ecritures_comptables').insert({
      tenant_id: tenantId, company_id: companyId, cle: e.cle, source_type: e.sourceType, source_id: e.sourceId,
      journal: e.journal, date_ecriture: date, periode: date.slice(0, 7), date_piece: e.date, piece_ref: e.piece,
      libelle, devise, empreinte: e.empreinte, statut: 'active', corrige_id: corrigeId,
    }).select('id').single();
    if (error) {
      if (error.code === '23505') return false; // deja creee par un enregistrement simultane
      throw error;
    }
    const { error: errL } = await sb.from('lignes_ecriture').insert(lignesPourBase(data.id, tenantId, e.lignes));
    if (errL) { await sb.from('ecritures_comptables').delete().eq('id', data.id); throw errL; }
    return true;
  };

  const contrePasser = async (ex: Ligne) => {
    const { data: lignes } = await sb.from('lignes_ecriture').select('*').eq('ecriture_id', ex.id).order('ordre');
    const { data, error } = await sb.from('ecritures_comptables').insert({
      tenant_id: tenantId, company_id: companyId, cle: `ANNUL:${ex.id}`, source_type: 'contrepassation', source_id: String(ex.id),
      journal: ex.journal, date_ecriture: jour, periode: moisCourant, date_piece: jour, piece_ref: ex.piece_ref,
      libelle: `Annulation : ${ex.libelle}`.slice(0, 200), devise, empreinte: '-', statut: 'active', corrige_id: ex.id,
    }).select('id').single();
    if (error) {
      if (error.code === '23505') return false;
      throw error;
    }
    const inverse = (lignes || []).map((l: Ligne, i: number) => ({
      ecriture_id: data.id, tenant_id: tenantId, ordre: i + 1, compte: l.compte, lib_compte: l.lib_compte,
      compte_aux: l.compte_aux, lib_aux: l.lib_aux, debit: r2(l.credit), credit: r2(l.debit),
      montant_devise: l.montant_devise, devise_origine: l.devise_origine,
    }));
    const { error: errL } = await sb.from('lignes_ecriture').insert(inverse);
    if (errL) { await sb.from('ecritures_comptables').delete().eq('id', data.id); throw errL; }
    return true;
  };

  for (const e of calculees.values()) {
    const ex = parCle.get(e.cle);
    if (!ex) { if (await inserer(e)) bilan.creees++; continue; }
    if (ex.empreinte === e.empreinte) continue;
    if (!fige(ex.periode)) {
      // Mois ouvert : l'ecriture est simplement remplacee
      const { error } = await sb.from('ecritures_comptables').update({
        journal: e.journal, date_ecriture: e.date, periode: e.periode, date_piece: e.date, piece_ref: e.piece,
        libelle: e.libelle, devise, empreinte: e.empreinte, updated_at: new Date().toISOString(),
      }).eq('id', ex.id).eq('tenant_id', tenantId);
      if (error) throw error;
      await sb.from('lignes_ecriture').delete().eq('ecriture_id', ex.id);
      const { error: errL } = await sb.from('lignes_ecriture').insert(lignesPourBase(ex.id, tenantId, e.lignes));
      if (errL) throw errL;
      bilan.remplacees++;
    } else {
      // Mois verrouille : on annule l'ancienne ecriture dans le mois en cours et on passe la nouvelle
      if (!(await contrePasser(ex))) continue;
      await sb.from('ecritures_comptables').update({ statut: 'remplacee', updated_at: new Date().toISOString() }).eq('id', ex.id).eq('tenant_id', tenantId);
      await inserer(e, ex.id);
      bilan.contrepassees++;
    }
  }

  // Ecritures dont le document n'est plus comptable (supprime, annule, repasse en brouillon...)
  for (const ex of existantes) {
    if (calculees.has(String(ex.cle))) continue;
    if (!fige(ex.periode)) {
      await sb.from('ecritures_comptables').delete().eq('id', ex.id).eq('tenant_id', tenantId);
      bilan.supprimees++;
    } else if (await contrePasser(ex)) {
      await sb.from('ecritures_comptables').update({ statut: 'annulee', updated_at: new Date().toISOString() }).eq('id', ex.id).eq('tenant_id', tenantId);
      bilan.contrepassees++;
    }
  }
  return bilan;
}

// Ecart debit - credit de chaque ecriture (0 = equilibree)
async function ecartsParEcriture(sb: Sb, tenantId: string, ids: string[]) {
  const sommes = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb.from('lignes_ecriture').select('ecriture_id,debit,credit').eq('tenant_id', tenantId).in('ecriture_id', ids.slice(i, i + 200));
    if (error) throw error;
    for (const l of data || []) sommes.set(String(l.ecriture_id), r2((sommes.get(String(l.ecriture_id)) || 0) + Number(l.debit) - Number(l.credit)));
  }
  return sommes;
}

export async function etat(sb: Sb, tenantId: string, companyId: string | null) {
  const ecritures = await tout(() => duDossier(sb.from('ecritures_comptables').select('id,periode,statut').eq('tenant_id', tenantId), companyId));
  const actives = ecritures.filter(e => e.statut === 'active');
  const ids = ecritures.map(e => String(e.id));
  // Equilibre de chaque ecriture (debit = credit), controle par le serveur
  const sommes = await ecartsParEcriture(sb, tenantId, ids);
  const desequilibrees = [...sommes.values()].filter(v => Math.abs(v) >= 0.01).length;
  const verrous = [...await periodesVerrouillees(sb, tenantId, companyId)].sort();
  return { nbEcritures: actives.length, desequilibrees, periodesVerrouillees: verrous };
}


export async function verrouillerPeriode(sb: Sb, tenantId: string, dossier: Dossier, periode: string, userId: string | null)
  : Promise<{ erreur: string; statut: number; moisAVerrouiller?: string[] } | { periode: string; numerotees: number; deja?: boolean }> {
  if (!PERIODE_RE.test(periode)) return { erreur: 'Periode invalide (AAAA-MM)', statut: 400 };
  if (periode >= aujourdhui().slice(0, 7)) return { erreur: 'Seul un mois termine peut etre verrouille', statut: 400 };
  const verrous = await periodesVerrouillees(sb, tenantId, dossier.companyId);
  if (verrous.has(periode)) return { periode, numerotees: 0, deja: true };

  // Compta a jour avant de figer le mois
  await synchroniser(sb, tenantId, dossier);
  const annee = periode.slice(0, 4);
  const toutes = await tout(() => duDossier(sb.from('ecritures_comptables').select('id,periode,numero,date_ecriture,created_at').eq('tenant_id', tenantId).gte('periode', `${annee}-01`).lte('periode', periode), dossier.companyId));
  const avantOuverts = [...new Set(toutes.filter(e => e.periode < periode && !verrous.has(String(e.periode))).map(e => String(e.periode)))].sort();
  if (avantOuverts.length) return { erreur: `Verrouille d'abord ${avantOuverts.join(', ')}`, statut: 409, moisAVerrouiller: avantOuverts };

  const duMois = toutes.filter(e => e.periode === periode)
    .sort((a, b) => String(a.date_ecriture).localeCompare(String(b.date_ecriture)) || String(a.created_at).localeCompare(String(b.created_at)));
  // Ecritures equilibrees uniquement
  const ecarts = await ecartsParEcriture(sb, tenantId, duMois.map(e => String(e.id)));
  if ([...ecarts.values()].some(v => Math.abs(v) >= 0.01)) return { erreur: 'Une ecriture du mois est desequilibree : verrouillage bloque, contactez le support', statut: 409 };

  // Numerotation definitive, continue sur l'exercice (annee civile)
  const dernier = toutes.map(e => Number(String(e.numero || '').slice(6)) || 0).reduce((a, b) => Math.max(a, b), 0);
  let suivant = dernier;
  for (const e of duMois) {
    if (e.numero) continue;
    suivant++;
    const { error } = await sb.from('ecritures_comptables').update({ numero: `EC${annee}${String(suivant).padStart(6, '0')}` }).eq('id', e.id).eq('tenant_id', tenantId);
    if (error) throw error;
  }
  const { error } = await sb.from('periodes_comptables').insert({
    tenant_id: tenantId, company_id: dossier.companyId, periode, statut: 'verrouillee',
    verrouillee_le: new Date().toISOString(), verrouillee_par: userId,
  });
  if (error && error.code !== '23505') throw error;
  return { periode, numerotees: suivant - dernier };
}
