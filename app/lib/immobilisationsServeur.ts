import { NextResponse } from 'next/server';
import { immosDuDossier, achatsDuDossier, ouvertureDuDossier, UUID_RE, type Sb, type Dossier } from './comptaEnregistree';
import { debutCompta } from './ouverture';
import { achatsEnDevise } from './comptabilite';
import { achatComptabilise } from './achats';
import { tauxDuJour, convertir } from './tauxChange';
import {
  CATEGORIES_IMMO, categorieImmoValide, comptesDeCategorieImmo, comptesDuBien, compteImmoValide, compteAmortValide, compteDotationValide,
  dateValide, dureeValide, degressifPossible, repriseImmo, planAnnuel, baseImmo, immoActive, ressembleAUnBien,
} from './immobilisations';

// Immobilisations (etape 3d) cote serveur : registre et actions, communs a l'entreprise
// (app/api/immobilisations) et a son cabinet (app/api/cabinet). Memes controles des deux cotes.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ligne = Record<string, any>;
const err = (message: string, statut = 400) => NextResponse.json({ error: message }, { status: statut });
const court = (v: unknown, max: number) => (v == null ? null : String(v).replace(/[<>\u0000-\u001f]/g, ' ').trim().slice(0, max) || null);
const jour = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const r2 = (v: number) => Math.round(v * 100) / 100;
const tableAbsente = (e: unknown) => { const x = e as { code?: string; message?: string }; return x?.code === '42P01' || x?.code === 'PGRST205' || /immobilisations/.test(String(x?.message || '')); };
const BASE_A_JOUR = "La base de données doit être mise à jour (script SQL « immobilisations ») avant d’utiliser les immobilisations.";

async function achatsConvertis(sb: Sb, tenantId: string, dossier: Dossier) {
  const achats = await achatsDuDossier(sb, tenantId, dossier.companyId);
  const { taux } = await tauxDuJour();
  return achatsEnDevise(achats, { vers: dossier.devise, conv: (m: number, de: string, vers: string) => convertir(m, de, vers, taux) });
}

/** Registre : chaque bien avec sa base, son plan et sa situation a ce jour. */
function registre(immos: Ligne[], achats: Ligne[], dossier: Dossier, debut: string | null) {
  const parId = new Map(achats.map(a => [String(a.id), a]));
  const m = jour().slice(0, 7);
  return immos.map(i => {
    const achat = i.achat_id ? parId.get(String(i.achat_id)) : undefined;
    const enCompta = !i.achat_id || (!!achat && achatComptabilise(achat));
    const base = baseImmo(i, achat);
    // Bien achete avant le debut de la compta dans Xyra : amortissements deja passes repris (etape 3e)
    const rep = repriseImmo(i, base, dossier.plan, debut);
    const plan = rep.lignes;
    const c = comptesDuBien(i, dossier.plan);
    const passees = plan.filter(l => l.mois <= m);
    const cumul = passees.length ? passees[passees.length - 1].cumul : (rep.repris && (!debut || m >= debut.slice(0, 7)) ? rep.anterieur : 0);
    return {
      ...i, base, en_compta: enCompta && immoActive(i) && !rep.horsCompta,
      reprise: rep.repris ? { debut, anterieur: rep.anterieur, propose: rep.anterieurPropose, saisi: rep.anterieurSaisi, hors_compta: rep.horsCompta } : null,
      achat: achat ? { id: achat.id, numero: achat.numero, fournisseur_nom: achat.fournisseur_nom, date_facture: achat.date_facture, statut: achat.statut } : null,
      comptes: { immo: c.immo[0], amort: c.amort[0], dotation: c.dot[0] },
      situation: { cumul, vnc: r2(base - cumul), dotationMois: plan.find(l => l.mois === m)?.dotation || 0 }, plan_annuel: planAnnuel(plan),
      fin_plan: plan.length ? plan[plan.length - 1].mois : null,
    };
  });
}

/** Champs saisis, controles. existant : bien deja enregistre (modification). */
function champsSaisis(body: Ligne, existant: Ligne | null, depuisAchat: boolean): { maj: Ligne } | { erreur: string } {
  const c = (body.champs || {}) as Ligne;
  const maj: Ligne = {};
  const a = (k: string) => k in c;
  if (a('libelle')) { const v = court(c.libelle, 120); if (!v) return { erreur: 'Indiquez le nom du bien' }; maj.libelle = v; }
  if (a('categorie')) { if (!categorieImmoValide(c.categorie)) return { erreur: 'Type de bien inconnu' }; maj.categorie = c.categorie; }
  if (a('date_mise_en_service')) { if (!dateValide(c.date_mise_en_service)) return { erreur: 'Date de mise en service invalide' }; maj.date_mise_en_service = c.date_mise_en_service; }
  if (a('date_acquisition') && !depuisAchat) { if (c.date_acquisition && !dateValide(c.date_acquisition)) return { erreur: "Date d'achat invalide" }; maj.date_acquisition = c.date_acquisition || null; }
  if (a('duree_mois')) { if (!dureeValide(c.duree_mois)) return { erreur: 'Durée invalide (1 mois à 50 ans)' }; maj.duree_mois = Number(c.duree_mois); }
  if (a('mode')) { if (!['lineaire', 'degressif'].includes(String(c.mode))) return { erreur: 'Mode inconnu' }; maj.mode = c.mode; }
  if (a('valeur_ht') && !depuisAchat) {
    const v = Number(c.valeur_ht);
    if (!Number.isFinite(v) || v <= 0 || v > 1e10) return { erreur: 'Valeur HT invalide' };
    maj.valeur_ht = r2(v);
  }
  if (a('reference_piece')) maj.reference_piece = court(c.reference_piece, 40);
  // Deja amorti par l'ancien comptable (bien achete avant le debut de la compta dans Xyra) ; vide = calcule par Xyra
  if (a('amort_anterieur')) {
    const brut = String(c.amort_anterieur ?? '').replace(',', '.').trim();
    // Vide : effacer seulement si la colonne existe deja (base a jour) ; sinon rien a enregistrer
    if (!brut) { if (existant && 'amort_anterieur' in existant) maj.amort_anterieur = null; }
    else { const v = Number(brut); if (!Number.isFinite(v) || v < 0 || v > 1e10) return { erreur: 'Montant déjà amorti invalide' }; maj.amort_anterieur = r2(v); }
  }
  // Comptes : modifiables par le cabinet ; vide = compte propose pour le type de bien
  const compte = (k: string, valide: (v: unknown) => boolean, message: string) => {
    if (!a(k)) return null;
    const v = String(c[k] ?? '').trim();
    if (!v) { maj[k] = null; return null; }
    if (!valide(v)) return message;
    maj[k] = v;
    return null;
  };
  const e = compte('compte_immo', compteImmoValide, "Compte du bien invalide (classe 2, hors 28 et 29)")
    || compte('compte_amort', compteAmortValide, "Compte d'amortissement invalide (commence par 28)")
    || compte('compte_dotation', compteDotationValide, 'Compte de dotation invalide (classe 6)');
  if (e) return { erreur: e };
  // Coherence du bien complet
  const f = { ...(existant || {}), ...maj };
  if (!f.libelle) return { erreur: 'Indiquez le nom du bien' };
  if (!categorieImmoValide(f.categorie)) return { erreur: 'Choisissez le type de bien' };
  if (!dateValide(f.date_mise_en_service)) return { erreur: 'Indiquez la date de mise en service' };
  if (!dureeValide(f.duree_mois)) return { erreur: "Indiquez la durée d'utilisation" };
  if (f.date_acquisition && f.date_mise_en_service < f.date_acquisition) return { erreur: "La mise en service ne peut pas être avant l'achat" };
  const dansUnAn = `${Number(jour().slice(0, 4)) + 1}${jour().slice(4)}`;
  if (f.date_mise_en_service > dansUnAn) return { erreur: 'Mise en service trop lointaine (un an au plus)' };
  if (f.date_acquisition && f.date_acquisition > jour()) return { erreur: "La date d'achat ne peut pas être dans le futur" };
  if (f.mode === 'degressif' && !degressifPossible(f.duree_mois)) return { erreur: "Le dégressif suppose une durée d'au moins 3 ans, en années entières" };
  if (!depuisAchat && !f.achat_id && !(Number(f.valeur_ht) > 0)) return { erreur: 'Indiquez la valeur HT du bien' };
  if (f.date_sortie && f.date_sortie < f.date_mise_en_service) return { erreur: 'La sortie ne peut pas être avant la mise en service' };
  if (f.amort_anterieur != null && !f.achat_id && Number(f.valeur_ht) > 0 && Number(f.amort_anterieur) > Number(f.valeur_ht)) return { erreur: 'Le montant déjà amorti dépasse la valeur du bien' };
  return { maj };
}

/** Registre du dossier (lecture). */
export async function lireImmobilisations(sb: Sb, tenantId: string, dossier: Dossier) {
  try {
    const { error } = await sb.from('immobilisations').select('id').limit(1);
    if (error && tableAbsente(error)) return NextResponse.json({ immobilisations: [], categories: [], base_a_jour: false });
    const [immos, achats, ouverture] = await Promise.all([immosDuDossier(sb, tenantId, dossier.companyId), achatsConvertis(sb, tenantId, dossier), ouvertureDuDossier(sb, tenantId, dossier.companyId)]);
    const debut = debutCompta(ouverture);
    // Factures comptabilisees qui ressemblent a un bien durable, ou deja sur un compte 2 sans plan : a examiner
    const liees = new Set(immos.filter(i => i.achat_id).map(i => String(i.achat_id)));
    const brutes = new Map((await achatsDuDossier(sb, tenantId, dossier.companyId)).map(a => [String(a.id), a]));
    const aExaminer = achats.filter(a => achatComptabilise(a) && !liees.has(String(a.id)) && a.type_document !== 'avoir' && Number(a.montant_ttc) > 0)
      .map(a => ({ a, brute: brutes.get(String(a.id)) || a }))
      .filter(({ brute }) => /^2/.test(String(brute.compte_charge || '')) || ressembleAUnBien(brute))
      .map(({ a, brute }) => ({ id: a.id, numero: a.numero, fournisseur_nom: a.fournisseur_nom, date_facture: a.date_facture, montant_ht: a.montant_ht, categorie: a.categorie, compte_charge: a.compte_charge, raison: /^2/.test(String(brute.compte_charge || '')) ? 'compte_2' : 'gros_achat' }));
    return NextResponse.json({
      immobilisations: registre(immos, achats, dossier, debut), a_examiner: aExaminer, devise: dossier.devise, plan: dossier.plan, base_a_jour: true, debut_compta: debut,
      categories: CATEGORIES_IMMO.map(c => ({ ...c, comptes: comptesDeCategorieImmo(c.id, dossier.plan) })),
    });
  } catch (e) {
    console.error('immobilisations lecture', (e as Error)?.message);
    return err('Lecture impossible pour le moment', 500);
  }
}

/** Action sur le registre : creer, ecarter, modifier, sortir, annuler_sortie, supprimer. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function actionImmobilisation(sb: Sb, tenantId: string, dossier: Dossier, body: Record<string, any>) {
  const action = String(body.action || '');
  const maintenant = new Date().toISOString();

  const duTenant = async (id: unknown): Promise<Ligne | null> => {
    if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
    let q = sb.from('immobilisations').select('*').eq('tenant_id', tenantId).eq('id', id);
    q = dossier.companyId ? q.eq('company_id', dossier.companyId) : q.is('company_id', null);
    const { data, error } = await q.maybeSingle();
    if (error) throw error;
    return data || null;
  };
  const achatDuDossier = async (id: unknown): Promise<Ligne | null> => {
    if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
    let q = sb.from('factures_achat').select('*').eq('tenant_id', tenantId).eq('id', id);
    q = dossier.companyId ? q.eq('company_id', dossier.companyId) : q.is('company_id', null);
    const { data } = await q.maybeSingle();
    return data || null;
  };
  const reponse = async (ligne: Ligne | null, extra: Ligne = {}) => {
    const achats = await achatsConvertis(sb, tenantId, dossier);
    const debut = debutCompta(await ouvertureDuDossier(sb, tenantId, dossier.companyId));
    return NextResponse.json({ success: true, immobilisation: ligne ? registre([ligne], achats, dossier, debut)[0] : null, ...extra });
  };

  try {
    if (action === 'creer' || action === 'ecarter') {
      const achat = body.achat_id ? await achatDuDossier(body.achat_id) : null;
      if (body.achat_id && !achat) return err('Facture introuvable', 404);
      if (achat) {
        if (!achatComptabilise(achat)) return err("Validez d'abord la facture : elle doit être comptabilisée", 409);
        if (achat.type_document === 'avoir' || Number(achat.montant_ttc) < 0) return err("Un avoir ne s'immobilise pas", 400);
        const { data: deja } = await sb.from('immobilisations').select('id,statut').eq('tenant_id', tenantId).eq('achat_id', achat.id).maybeSingle();
        if (deja) return err(deja.statut === 'ecartee' ? 'Cette facture est déjà marquée comme une charge' : 'Cette facture est déjà immobilisée', 409);
      } else if (action === 'ecarter') return err('Facture introuvable', 404);

      if (action === 'ecarter') {
        const { data, error } = await sb.from('immobilisations').insert({ tenant_id: tenantId, company_id: dossier.companyId, achat_id: achat!.id, statut: 'ecartee', libelle: court(`${achat!.fournisseur_nom || ''} ${achat!.numero || ''}`, 120) || 'Facture', created_at: maintenant, updated_at: maintenant }).select('*').single();
        if (error) throw error;
        return await reponse(data);
      }
      const proposition: Ligne = achat ? {
        libelle: court(`${achat.fournisseur_nom || 'Bien'}${achat.numero ? ' — ' + achat.numero : ''}`, 120),
        date_acquisition: achat.date_facture || null, date_mise_en_service: achat.date_facture || null, achat_id: achat.id,
      } : {};
      const champs = { ...proposition, ...(body.champs || {}) };
      if (champs.categorie && !champs.duree_mois) champs.duree_mois = comptesDeCategorieImmo(champs.categorie, dossier.plan).dureeMois;
      const v = champsSaisis({ champs }, proposition, !!achat);
      if ('erreur' in v) return err(v.erreur);
      const { data, error } = await sb.from('immobilisations').insert({
        ...v.maj, tenant_id: tenantId, company_id: dossier.companyId, achat_id: achat?.id || null,
        date_acquisition: achat ? (achat.date_facture || null) : (v.maj.date_acquisition ?? null),
        valeur_ht: achat ? r2(Number(achat.montant_ht ?? Number(achat.montant_ttc) - Number(achat.montant_tva))) : v.maj.valeur_ht,
        mode: v.maj.mode || 'lineaire', statut: 'en_service', created_at: maintenant, updated_at: maintenant,
      }).select('*').single();
      if (error) { if (error.code === '23505') return err('Cette facture est déjà immobilisée', 409); throw error; }
      return await reponse(data);
    }

    const ex = await duTenant(body.id);
    if (!ex) return err('Bien introuvable', 404);

    if (action === 'modifier') {
      if (ex.statut === 'ecartee') return err('Facture marquée comme une charge : rien à modifier', 409);
      const v = champsSaisis(body, ex, !!ex.achat_id);
      if ('erreur' in v) return err(v.erreur);
      const { data, error } = await sb.from('immobilisations').update({ ...v.maj, updated_at: maintenant }).eq('id', ex.id).eq('tenant_id', tenantId).select('*').single();
      if (error) throw error;
      return await reponse(data);
    }
    if (action === 'sortir') {
      if (ex.statut !== 'en_service') return err('Ce bien est déjà sorti', 409);
      const type = body.type === 'rebut' ? 'rebut' : 'cedee';
      if (!dateValide(body.date_sortie)) return err('Indiquez la date de vente ou de mise au rebut');
      if (body.date_sortie > jour()) return err('La date ne peut pas être dans le futur');
      if (body.date_sortie < ex.date_mise_en_service) return err('La sortie ne peut pas être avant la mise en service');
      const prix = type === 'rebut' ? 0 : Number(body.prix_cession || 0);
      if (!Number.isFinite(prix) || prix < 0 || prix > 1e10) return err('Prix de vente invalide');
      const { data, error } = await sb.from('immobilisations').update({ statut: type, date_sortie: body.date_sortie, prix_cession: r2(prix), updated_at: maintenant }).eq('id', ex.id).eq('tenant_id', tenantId).select('*').single();
      if (error) throw error;
      return await reponse(data);
    }
    if (action === 'annuler_sortie') {
      if (ex.statut !== 'cedee' && ex.statut !== 'rebut') return err("Ce bien n'est pas sorti", 409);
      const { data, error } = await sb.from('immobilisations').update({ statut: 'en_service', date_sortie: null, prix_cession: null, updated_at: maintenant }).eq('id', ex.id).eq('tenant_id', tenantId).select('*').single();
      if (error) throw error;
      return await reponse(data);
    }
    if (action === 'supprimer') {
      // Les ecritures du bien sont retirees (mois ouvert) ou contre-passees (mois verrouille) par la synchronisation
      const { error } = await sb.from('immobilisations').delete().eq('id', ex.id).eq('tenant_id', tenantId);
      if (error) throw error;
      return NextResponse.json({ success: true, supprime: ex.id });
    }
    return err('Action inconnue');
  } catch (e) {
    if (tableAbsente(e)) return err(BASE_A_JOUR, 503);
    console.error('immobilisations POST', (e as Error)?.message);
    return err('Action impossible pour le moment', 500);
  }
}
