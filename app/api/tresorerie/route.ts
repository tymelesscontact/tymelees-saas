import { NextRequest, NextResponse } from 'next/server';
import { refsFacturesDansWallet } from '../../lib/chiffreAffaires';
import { createClient } from '@supabase/supabase-js';
import { getTenantIdFromRequest, verifierAccesModule } from '../../lib/supabaseServer';
import { alerterEntreprise } from '../../lib/rappels';
import { sommeSolde } from '../../lib/walletValidation';
import { coutEmployeurMembre, chargesFixesMensuelles } from '../../lib/coutEquipe';
import { sommeFactures, type Conversion } from '../../lib/pays';
import { conversionPourFactures, conversionPourDevises, lignesWalletEnEur } from '../../lib/tauxChange';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Service role : le tenant_id est deja verifie et impose dans chaque requete
// (scoped()/.eq('tenant_id', tenantId)) -- la clé anonyme ne marchait pas ici
// car ce client n'attache jamais le JWT de l'utilisateur, donc RLS le voit
// comme anon (auth.uid() toujours nul), ce qui bloquait silencieusement
// l'acces meme aux donnees du bon tenant.
const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

function startOfWeek(d: Date) {
  const date = new Date(d);
  const day = date.getDay();
  date.setDate(date.getDate() - day + (day === 0 ? -6 : 1));
  date.setHours(0, 0, 0, 0);
  return date;
}

// Solde de tresorerie, aligne sur le Wallet (sommeSolde = meme regle que calculerSolde) :
// - encaissements comptes nets de la commission Xyra ;
// - un paiement sortant "a_virer" est deja engage : il est deduit du solde disponible ;
// - une facture "payee" n'est ajoutee que si son encaissement n'est pas deja dans le Wallet
//   (paiement Stripe -> le webhook cree une entree wallet ref = numero de facture), sinon elle
//   etait comptee deux fois. Une facture passee "payee" a la main (virement recu hors Xyra) compte.
const STATUTS_SOLDE = ['confirmé', 'viré', 'à_virer'];
type TxSolde = { type: string; montant: number | string; commission?: number | string | null; statut?: string; methode?: string | null; libelle?: string | null; ref?: string | null };
type FactureSolde = { numero?: string | null; statut?: string; montant_ttc?: number | string | null; tenant_snapshot?: { devise?: string | null } | null };
// versEur : les factures sont ramenees en euros depuis leur propre devise avant d'etre ajoutees
function calculerSoldesTresorerie(wallet: TxSolde[], factures: FactureSolde[], versEur: Conversion) {
  const soldeWallet = sommeSolde(wallet.filter(t => STATUTS_SOLDE.includes(String(t.statut))));
  const engage = wallet.filter(t => t.type !== 'entree' && t.statut === 'à_virer').reduce((a, t) => a + Number(t.montant || 0), 0);
  const refs = refsFacturesDansWallet(wallet);
  const facturesHorsWallet = sommeFactures(factures
    .filter(f => f.statut === 'payée' && !(f.numero && refs.has(String(f.numero)))), 'montant_ttc', 'EUR', versEur);
  const soldeActuel = soldeWallet + facturesHorsWallet; // disponible (engagements deduits)
  return { soldeActuel, soldeBanque: soldeActuel + engage, engage };
}

async function askClaude(prompt: string, maxTokens = 400) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
  });
  const data = await res.json();
  return data.content?.[0]?.text || '';
}

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, "tresorerie");
  if (!acces.ok) return acces.reponse;
  const { searchParams } = new URL(req.url);
  const entiteId = searchParams.get('entite_id');
  const tenantId = await getTenantIdFromRequest(req);
  const companyId = searchParams.get('company_id');
  function scoped(q) {
    q = q.eq('tenant_id', tenantId);
    if (companyId && UUID_RE.test(companyId)) q = q.eq('company_id', companyId);
    return q;
  }
  if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
  const [walletRes, facturesRes, chargesRes, paramRes, stockRes, equipeRes, clientsRes, missionsRes, devisRes, lignesManuellesRes] = await Promise.all([
    scoped(sb.from('wallet_transactions').select('*')),
    scoped(sb.from('factures').select('*')),
    scoped(sb.from('charges').select('*')),
    scoped(sb.from('tresorerie_parametres').select('*')).limit(1).maybeSingle(),
    scoped(sb.from('stock').select('qte,prixu,prix_unitaire')),
    scoped(sb.from('equipe').select('salaire,salaire_brut,nom')),
    scoped(sb.from('clients').select('id,nom')),
    scoped(sb.from('factures').select('client_nom,montant_ttc,statut,date_emission,date_echeance')),
    scoped(sb.from('devis').select('id,montant,statut')),
    scoped(sb.from('tresorerie_lignes_manuelles').select('*')),
  ]);

  // La page affiche tout en euros : chaque ligne du Wallet est convertie depuis sa devise
  // (sinon, en vue globale, des FCFA etaient additionnes comme des euros)
  const walletBrut = walletRes.data || [];
  const wallet: any[] = lignesWalletEnEur(walletBrut as any[], await conversionPourDevises(walletBrut.map((t: any) => t.devise))); // eslint-disable-line @typescript-eslint/no-explicit-any
  const factures = facturesRes.data || [];
  const charges = chargesRes.data || [];
  const param = paramRes.data || { seuil_alerte_bas: 5000, seuil_alerte_critique: 2000, seuil_sortie_importante: 3000, placement_seuil: 20000 };
  const stock = stockRes.data || [];
  const equipe = equipeRes.data || [];
  const facturesList = missionsRes.data || [];
  const lignesManuelles = lignesManuellesRes.data || [];

  // Pipeline commercial reel : devis signes mais pas encore convertis en
  // facture (donc pas de date d'echeance connue -- expose a part, pas force
  // dans le calendrier semaine par semaine).
  const idsDevisFactures = new Set(factures.map((f: any) => f.devis_id).filter(Boolean));
  const devisSignesNonFactures = (devisRes.data || []).filter((d: any) => d.statut === 'signé' && !idsDevisFactures.has(d.id));
  const montantDevisSignesNonFactures = devisSignesNonFactures.reduce((a: number, d: any) => a + Number(d.montant || 0), 0);

  // ── SOLDE ACTUEL ─────────────────────────────────────────
  const versEur = await conversionPourFactures(factures);
  const { soldeActuel, soldeBanque, engage } = calculerSoldesTresorerie(wallet, factures, versEur);
  const refsFacturesWallet = refsFacturesDansWallet(wallet);

  // ── HISTORIQUE 8 SEMAINES ─────────────────────────────────
  const now = new Date();
  const evenements: any[] = [];
  wallet.forEach((t: any) => {
    if (t.type === 'entree' && t.statut === 'confirmé') evenements.push({ date: t.created_at, montant: Number(t.montant || 0) - Number(t.commission || 0), sens: 'entree', categorie: t.libelle?.toLowerCase().includes('airbnb') ? 'Airbnb' : t.libelle?.toLowerCase().includes('jet') || t.libelle?.toLowerCase().includes('yacht') ? 'Jet/Yacht' : t.libelle?.toLowerCase().includes('rapatri') ? 'Rapatriement' : t.type === 'commission' ? 'Partenaires' : 'Autres' });
    if (t.type !== 'entree' && t.statut === 'viré') evenements.push({ date: t.created_at, montant: Number(t.montant || 0), sens: 'sortie', categorie: t.type === 'commission' ? 'Commissions' : t.type === 'fournisseur' ? 'Fournisseurs' : 'Autres' });
  });
  factures.forEach((f: any) => { if (f.statut === 'payée' && !(f.numero && refsFacturesWallet.has(String(f.numero)))) evenements.push({ date: f.date_emission || f.created_at, montant: Number(f.montant_ttc || 0), sens: 'entree', categorie: 'Facturation' }); });
  evenements.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  const semaines: any[] = [];
  for (let i = 7; i >= 0; i--) {
    const debut = startOfWeek(new Date(now.getTime() - i * 7 * 24 * 60 * 60 * 1000));
    const fin = new Date(debut.getTime() + 7 * 24 * 60 * 60 * 1000);
    const evts = evenements.filter(e => { const d = new Date(e.date); return d >= debut && d < fin; });
    const entrees = evts.filter(e => e.sens === 'entree').reduce((a, e) => a + e.montant, 0);
    const sorties = evts.filter(e => e.sens === 'sortie').reduce((a, e) => a + e.montant, 0);
    semaines.push({ debut: debut.toISOString().slice(0, 10), entrees, sorties, net: entrees - sorties, pred: false });
  }
  // L'historique retrace l'argent reellement passe (virements faits) : il part du solde en banque,
  // pas du solde disponible (qui deduit des paiements pas encore executes).
  let runningSolde = soldeBanque;
  for (let i = semaines.length - 1; i >= 0; i--) { semaines[i].sol = runningSolde; runningSolde -= semaines[i].net; }

  // ── TENDANCE & SAISONNALITÉ ───────────────────────────────
  const dernieres4 = semaines.slice(-4);
  const moyEntrees = dernieres4.reduce((a, s) => a + s.entrees, 0) / Math.max(1, dernieres4.length);
  const moySorties = dernieres4.reduce((a, s) => a + s.sorties, 0) / Math.max(1, dernieres4.length);
  // Charges annuelles ramenees au mois (/12), ponctuelles exclues (avant : toutes comptees en entier chaque mois)
  // Trésorerie en euros : chaque charge ramenee en euros depuis sa devise (taux lus seulement si besoin)
  const chargesMensuelles = chargesFixesMensuelles(charges, { vers: 'EUR', conv: await conversionPourDevises(charges.map((c: { devise?: string | null }) => c.devise)) });
  // CA mensuel estime a partir des 4 dernieres semaines (sert a comparer au cout mensuel de l'equipe)
  const caMensuelEstime = Math.round(moyEntrees * 52 / 12);
  const chargesHebdo = chargesMensuelles / 4.33;

  // Détection saisonnalité simple (mois actuel vs même mois année précédente)
  const moisActuel = now.getMonth();
  const moisEteAirbnb = [5, 6, 7]; // juin, juillet, août
  const moisHiverRapatriement = [10, 11, 0]; // nov, déc, jan
  const facteurSaisonnier = moisEteAirbnb.includes(moisActuel) ? 1.15 : moisHiverRapatriement.includes(moisActuel) ? 1.1 : 1.0;

  // ── 3 SCÉNARIOS DE PRÉVISION ─────────────────────────────
  // La prevision melange desormais du connu (factures emises non payees,
  // avec leur vraie date d'echeance ; lignes ajoutees a la main) et une
  // estimation statistique pour le reste -- au lieu de tout extrapoler
  // depuis la moyenne des 4 dernieres semaines. Le connu ne varie pas
  // selon le scenario (ce sont des faits, pas des projections) ; seule
  // la partie estimee est ajustee par les facteurs optimiste/pessimiste.
  const facturesDues = factures.filter((f: any) => f.type_document !== 'avoir' && f.statut !== 'payée' && f.statut !== 'annulée' && f.date_echeance);
  // Factures fournisseurs validees a payer (etape 3a) : sortie connue a leur echeance (30 jours apres la facture
  // si l'echeance n'est pas indiquee ; une echeance depassee tombe la premiere semaine). Un virement deja prepare
  // dans le Wallet est deja deduit du solde disponible : il n'est pas compte une deuxieme fois.
  const { data: achatsData } = await scoped(sb.from('factures_achat').select('id,statut,montant_ttc,devise,date_facture,date_echeance,fournisseur_nom,numero').eq('statut', 'validee'));
  const achatsLies = new Set(walletBrut.filter((t: any) => t.facture_achat_id && ['à_virer', 'viré', 'confirmé'].includes(t.statut)).map((t: any) => String(t.facture_achat_id))); // eslint-disable-line @typescript-eslint/no-explicit-any
  const versEurAchats = await conversionPourDevises((achatsData || []).map((a: any) => a.devise)); // eslint-disable-line @typescript-eslint/no-explicit-any
  const achatsAPayer = (achatsData || []).filter((a: any) => Number(a.montant_ttc) > 0 && !achatsLies.has(String(a.id))).map((a: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const ech = a.date_echeance || (a.date_facture ? new Date(new Date(a.date_facture).getTime() + 30 * 86400000).toISOString().slice(0, 10) : null);
    const dev = String(a.devise || 'EUR').toUpperCase();
    return { fournisseur: a.fournisseur_nom, numero: a.numero, echeance: ech, montant: dev === 'EUR' ? Number(a.montant_ttc) : versEurAchats(Number(a.montant_ttc), dev, 'EUR') };
  });
  const premiereSemaine = startOfWeek(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000));
  const genererPrevisions = (facteurEntrees: number, facteurSorties: number) => {
    const prevs: any[] = [];
    let solde = soldeActuel;
    for (let i = 1; i <= 13; i++) {
      const debutSemaine = startOfWeek(new Date(now.getTime() + i * 7 * 24 * 60 * 60 * 1000));
      const finSemaine = new Date(debutSemaine.getTime() + 7 * 24 * 60 * 60 * 1000);
      const debut = debutSemaine.toISOString().slice(0, 10);

      const connuEntreesFactures = sommeFactures(facturesDues
        .filter((f: any) => { const d = new Date(f.date_echeance); return d >= debutSemaine && d < finSemaine; }), 'montant_ttc', 'EUR', versEur);
      const connuEntreesManuel = lignesManuelles
        .filter((l: any) => l.sens === 'entree' && (() => { const d = new Date(l.semaine); return d >= debutSemaine && d < finSemaine; })())
        .reduce((a: number, l: any) => a + Number(l.montant || 0), 0);
      const connuSortiesAchats = achatsAPayer
        .filter((a: any) => { const d = a.echeance ? new Date(a.echeance) : premiereSemaine; return i === 1 ? d < finSemaine : d >= debutSemaine && d < finSemaine; }) // eslint-disable-line @typescript-eslint/no-explicit-any
        .reduce((s: number, a: any) => s + a.montant, 0); // eslint-disable-line @typescript-eslint/no-explicit-any
      const connuSorties = lignesManuelles
        .filter((l: any) => l.sens === 'sortie' && (() => { const d = new Date(l.semaine); return d >= debutSemaine && d < finSemaine; })())
        .reduce((a: number, l: any) => a + Number(l.montant || 0), 0) + connuSortiesAchats;
      const connuEntrees = connuEntreesFactures + connuEntreesManuel;

      const estimEntrees = Math.round(moyEntrees * facteurEntrees * facteurSaisonnier);
      const estimSorties = Math.round(Math.max(moySorties * facteurSorties, chargesHebdo));

      const entrees = Math.round(connuEntrees) + estimEntrees;
      const sorties = Math.round(connuSorties) + estimSorties;
      solde += entrees - sorties;
      prevs.push({ debut, entrees, sorties, net: entrees - sorties, sol: Math.round(solde), pred: true, connu: connuEntrees > 0 || connuSorties > 0 });
    }
    return prevs;
  };
  const prevRealiste = genererPrevisions(1.0, 1.0);
  const prevOptimiste = genererPrevisions(1.2, 0.9);
  const prevPessimiste = genererPrevisions(0.8, 1.1);

  // ── SCORE DE SANTÉ 0-100 ──────────────────────────────────
  let scoreBase = 50;
  const couvertureEnSemaines = moySorties > 0 ? Math.floor(soldeActuel / moySorties) : 12;
  if (couvertureEnSemaines >= 8) scoreBase += 20; else if (couvertureEnSemaines >= 4) scoreBase += 10; else if (couvertureEnSemaines < 2) scoreBase -= 15;
  const tendanceNet = dernieres4.reduce((a, s) => a + s.net, 0);
  if (tendanceNet > 0) scoreBase += 15; else if (tendanceNet < -2000) scoreBase -= 10;
  const commissionsDues = wallet.filter((t: any) => t.type === 'commission' && t.statut === 'à_virer').reduce((a: number, t: any) => a + Number(t.montant || 0), 0);
  if (commissionsDues > soldeActuel * 0.3) scoreBase -= 10;
  if (soldeActuel < param.seuil_alerte_critique) scoreBase -= 20;
  const scoreFinancier = Math.max(0, Math.min(100, scoreBase));


  // ── BFR ──────────────────────────────────────────────────
  const facturesPayeesListe = facturesList.filter((f: any) => f.statut === 'payée' && f.date_emission && f.date_echeance);
  const delaiClientMoyen = facturesPayeesListe.length > 0
    ? Math.round(facturesPayeesListe.reduce((a: number, f: any) => {
        const emission = new Date(f.date_emission);
        const echeance = new Date(f.date_echeance);
        return a + (echeance.getTime() - emission.getTime()) / (1000 * 60 * 60 * 24);
      }, 0) / facturesPayeesListe.length)
    : 30;
  const stockImmobilise = stock.reduce((a: number, s: any) => a + Number(s.qte || 0) * Number(s.prixu || s.prix_unitaire || 0), 0);
  const bfr = Math.round((delaiClientMoyen / 30) * moyEntrees - (21 / 30) * moySorties + stockImmobilise);

  // ── CASHFLOW PAR COLLABORATEUR ────────────────────────────
  const cashflowEquipe = equipe.map((e: any) => {
    const salaire = Number(e.salaire || 0);
    const coutMensuel = coutEmployeurMembre(e);
    return { nom: e.nom, salaire, coutMensuel, coutHebdo: Math.round(coutMensuel / 4.33) };
  });
  const coutEquipeTotal = cashflowEquipe.reduce((a: number, e: any) => a + e.coutMensuel, 0);

  // ── POINT MORT HEBDOMADAIRE ───────────────────────────────
  // Ce qu'il faut encaisser chaque semaine pour couvrir les charges fixes et le cout de l'equipe.
  // Avant : on y ajoutait tout l'ecart entre le solde et le seuil d'alerte bas, d'ou ~5 000 €/semaine
  // affiches sur un compte vide. Cet ecart est maintenant renvoye a part (manqueSeuilBas).
  const pointMort = Math.round((chargesMensuelles + coutEquipeTotal) / 4.33);
  const manqueSeuilBas = soldeActuel < param.seuil_alerte_bas ? Math.round(param.seuil_alerte_bas - soldeActuel) : 0;

  // ── DÉCOMPOSITION PAR SOURCE ──────────────────────────────
  const sources: Record<string, number> = {};
  evenements.filter(e => e.sens === 'entree').forEach(e => {
    sources[e.categorie] = (sources[e.categorie] || 0) + e.montant;
  });

  // ── SCORING PRÉDICTIF CLIENTS ─────────────────────────────
  const clientsEnRetard = facturesList.filter((f: any) => {
    if (f.statut === 'payée' || !f.date_echeance) return false;
    const echeance = new Date(f.date_echeance);
    return echeance < now;
  }).map((f: any) => ({ client: f.client_nom, montant: Number(f.montant_ttc || 0), retardJours: Math.floor((now.getTime() - new Date(f.date_echeance).getTime()) / (1000 * 60 * 60 * 24)) }));

  // ── PLACEMENT EXCÉDENTS ───────────────────────────────────
  const seuilPlacement = Number(param.placement_seuil || 20000);
  const excedent = Math.max(0, soldeActuel - seuilPlacement);
  const suggestionsPlacement = excedent > 0 ? [
    { nom: 'Livret A', taux: '3%', rendementAnnuel: Math.round(excedent * 0.03), risque: 'Nul', liquidite: 'Immédiate' },
    { nom: 'Fonds monétaire', taux: '3.5%', rendementAnnuel: Math.round(excedent * 0.035), risque: 'Très faible', liquidite: '24-48h' },
    { nom: 'Compte à terme 3 mois', taux: '4%', rendementAnnuel: Math.round(excedent * 0.04), risque: 'Faible', liquidite: '3 mois' },
  ] : [];

  return NextResponse.json({
    soldeActuel,
    soldeBanque,
    engage,
    semaines,
    prevRealiste,
    prevOptimiste,
    prevPessimiste,
    scoreFinancier,
    pointMort,
    bfr,
    couvertureEnSemaines,
    cashflowEquipe,
    coutEquipeTotal,
    caMensuelEstime,
    manqueSeuilBas,
    sources,
    commissionsDues,
    facturesEnAttente: sommeFactures(factures.filter((f: any) => f.type_document !== 'avoir' && f.statut !== 'payée' && f.statut !== 'annulée'), 'montant_ttc', 'EUR', versEur),
    chargesMensuelles,
    clientsEnRetard,
    achatsAPayer: achatsAPayer.map((a: any) => ({ ...a, montant: Math.round(a.montant * 100) / 100 })), // eslint-disable-line @typescript-eslint/no-explicit-any
    suggestionsPlacement,
    excedent,
    seuilPlacement,
    parametres: param,
    devisSignesNonFactures: montantDevisSignesNonFactures,
    nbDevisSignesNonFactures: devisSignesNonFactures.length,
    soldeJ90: prevRealiste[prevRealiste.length - 1]?.sol ?? soldeActuel,
    soldeJ90Optimiste: prevOptimiste[prevOptimiste.length - 1]?.sol ?? soldeActuel,
    soldeJ90Pessimiste: prevPessimiste[prevPessimiste.length - 1]?.sol ?? soldeActuel,
  });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, "tresorerie");
  if (!acces.ok) return acces.reponse;
  const tenantId = await getTenantIdFromRequest(req);
  const body = await req.json();
  const { action } = body;

  // ── ANALYSE IA COMPLÈTE ──────────────────────────────────
  if (action === 'analyse_ia') {
    const { soldeActuel, soldeJ90, soldeJ90Optimiste, soldeJ90Pessimiste, commissionsDues, facturesEnAttente, chargesMensuelles, scoreFinancier, pointMort, bfr, clientsEnRetard, semaines, devisSignesNonFactures, nbDevisSignesNonFactures } = body;
    try {
      const prompt = `Tu es analyste financier expert, conseillant une PME sur sa tresorerie. Données réelles :

Solde actuel : ${soldeActuel}€
Score de santé financière : ${scoreFinancier}/100
Solde J+90 scénario réaliste : ${soldeJ90}€
Solde J+90 scénario optimiste : ${soldeJ90Optimiste}€
Solde J+90 scénario pessimiste : ${soldeJ90Pessimiste}€
Point mort hebdomadaire : ${pointMort}€ à encaisser cette semaine minimum
BFR : ${bfr}€ bloqués dans le cycle d'exploitation
Commissions partenaires dues : ${commissionsDues}€
Factures clients emises en attente de paiement : ${facturesEnAttente}€
Devis signés pas encore facturés (pipeline commercial, ${nbDevisSignesNonFactures || 0} devis) : ${devisSignesNonFactures || 0}€
Charges mensuelles fixes : ${chargesMensuelles}€
Clients en retard de paiement : ${(clientsEnRetard || []).length}

Donne une analyse en 4-5 phrases max, en français, avec :
1. Le point le plus urgent à traiter
2. Le risque principal sur 90 jours
3. Une recommandation concrète et chiffrée
Sois direct et précis.`;

      const analyse = await askClaude(prompt, 400);
      return NextResponse.json({ success: true, analyse });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  // ── ALERTES INTELLIGENTES ─────────────────────────────────
  if (action === 'alerte_intelligente') {
    const { soldeActuel, prevRealiste, param, commissionsDues, clientsEnRetard } = body;
    try {
      const semainesEnDanger = (prevRealiste || []).filter((p: any) => p.sol < (param?.seuil_alerte_bas || 5000));
      if (semainesEnDanger.length === 0) return NextResponse.json({ success: true, alerte: null });

      const prompt = `Génère une alerte trésorerie intelligente et contextuelle (2-3 phrases max, français) :
Solde actuel : ${soldeActuel}€
Première semaine critique : ${semainesEnDanger[0]?.debut} (solde prévu : ${semainesEnDanger[0]?.sol}€)
Commissions partenaires à virer : ${commissionsDues}€
Clients en retard : ${(clientsEnRetard || []).map((c: any) => c.client + ' (' + c.montant + '€)').join(', ')}

Explique POURQUOI le solde va baisser et donne 2 actions concrètes pour l'éviter. Sois précis et chiffré.`;

      const alerte = await askClaude(prompt, 250);
      return NextResponse.json({ success: true, alerte });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  // ── RAPPORT HEBDOMADAIRE WHATSAPP ─────────────────────────
  if (action === 'rapport_hebdo') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    // Le numero destinataire est celui du tenant lui-meme, jamais une valeur
    // globale -- sinon le rapport financier d'un tenant part chez un autre.
    const { data: tenantRow } = await sb.from('tenants').select('prenom,civilite').eq('id', tenantId).maybeSingle();
    const { soldeActuel, scoreFinancier, pointMort, clientsEnRetard, commissionsDues } = body;
    try {
      const prompt = `Génère un rapport trésorerie hebdomadaire WhatsApp (5-6 lignes max, français, emojis autorisés) :
Solde : ${soldeActuel}€ | Score santé : ${scoreFinancier}/100 | Point mort semaine : ${pointMort}€
Commissions partenaires à virer : ${commissionsDues}€ | Clients en retard : ${(clientsEnRetard || []).length}
Inclus : 1 chiffre clé, 1 risque, 1 priorité cette semaine. Commence par "Bonjour${tenantRow?.prenom ? ' ' + tenantRow.prenom : ''}"`;

      const message = await askClaude(prompt, 300);
      const canal = await alerterEntreprise(tenantId, 'Rapport trésorerie hebdomadaire', message);
      if (!canal) return NextResponse.json({ error: 'Aucun numero ni email configure pour ce compte (Parametres)' }, { status: 400 });
      return NextResponse.json({ success: true, canal });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  // ── ALERTE CRITIQUE WHATSAPP ──────────────────────────────
  if (action === 'alerte_critique_whatsapp') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    // Le solde et le seuil sont recalcules ici, cote serveur : on ne se fie pas aux chiffres
    // envoyes par la page. Et l'alerte part au plus une fois par 24 h, sauf si le solde a encore
    // baisse depuis la derniere alerte -- avant, chaque ouverture de la page renvoyait le meme email.
    try {
      const [walletR, facturesR, paramR] = await Promise.all([
        sb.from('wallet_transactions').select('type,montant,commission,statut,methode,libelle,ref,devise').eq('tenant_id', tenantId),
        sb.from('factures').select('numero,statut,montant_ttc,tenant_snapshot').eq('tenant_id', tenantId),
        sb.from('tresorerie_parametres').select('*').eq('tenant_id', tenantId).limit(1).maybeSingle(),
      ]);
      if (walletR.error || facturesR.error) return NextResponse.json({ error: 'lecture_impossible' }, { status: 500 });
      const walletEur = lignesWalletEnEur(walletR.data || [], await conversionPourDevises((walletR.data || []).map(t => t.devise)));
      const soldeActuel = Math.round(calculerSoldesTresorerie(walletEur, facturesR.data || [], await conversionPourFactures(facturesR.data || [])).soldeActuel);
      const p = paramR.data as { id?: string; seuil_alerte_critique?: number | null; derniere_alerte_le?: string | null; derniere_alerte_solde?: number | null } | null;
      const seuil = Number(p?.seuil_alerte_critique ?? 2000);
      if (soldeActuel >= seuil) return NextResponse.json({ success: true, envoye: false, raison: 'au_dessus_du_seuil' });
      const derniere = p?.derniere_alerte_le ? new Date(p.derniere_alerte_le).getTime() : 0;
      const recente = Date.now() - derniere < 24 * 60 * 60 * 1000;
      const aBaisse = p?.derniere_alerte_solde == null || soldeActuel < Number(p.derniere_alerte_solde);
      if (recente && !aBaisse) return NextResponse.json({ success: true, envoye: false, raison: 'deja_alerte' });

      const canal = await alerterEntreprise(tenantId, 'Alerte trésorerie', `Xyra ALERTE TRESORERIE - Solde actuel : ${soldeActuel}€ est passe sous le seuil critique de ${seuil}€. Action requise immediatement.`);
      if (!canal) return NextResponse.json({ error: 'Aucun numero ni email configure pour ce compte (Parametres)' }, { status: 400 });
      const trace = { derniere_alerte_le: new Date().toISOString(), derniere_alerte_solde: soldeActuel };
      const { error: errTrace } = p?.id
        ? await sb.from('tresorerie_parametres').update(trace).eq('id', p.id).eq('tenant_id', tenantId)
        : await sb.from('tresorerie_parametres').insert({ seuil_alerte_bas: 5000, seuil_alerte_critique: 2000, seuil_sortie_importante: 3000, placement_seuil: 20000, ...trace, tenant_id: tenantId });
      if (errTrace) console.error('Alerte tresorerie: trace non enregistree:', errTrace.message);
      return NextResponse.json({ success: true, envoye: true, canal });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  // ── RAPPORT EMAIL (envoi immediat, pas une programmation) ─
  if (action === 'rapport_email') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { data: tenantRow } = await sb.from('tenants').select('email,societe').eq('id', tenantId).maybeSingle();
    if (!tenantRow?.email) return NextResponse.json({ error: 'Aucun email configure pour ce compte' }, { status: 400 });
    const { soldeActuel, scoreFinancier, soldeJ90, pointMort, bfr, commissionsDues, facturesEnAttente, devisSignesNonFactures, clientsEnRetard } = body;
    try {
      const prompt = `Génère un rapport trésorerie (8-10 lignes, français, sans emojis, ton professionnel, format prêt pour un email) :
Solde actuel : ${soldeActuel}€ | Score santé : ${scoreFinancier}/100 | Solde projeté à 90 jours : ${soldeJ90}€
Point mort hebdomadaire : ${pointMort}€ | BFR : ${bfr}€
Commissions partenaires à virer : ${commissionsDues}€ | Factures emises en attente : ${facturesEnAttente}€ | Devis signés non facturés : ${devisSignesNonFactures || 0}€
Clients en retard : ${(clientsEnRetard || []).length}
Structure : un résumé de la situation, le point le plus urgent, une recommandation.`;
      const contenu = await askClaude(prompt, 500);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Xyra <notifications@xyraio.fr>',
          to: tenantRow.email,
          subject: `Rapport trésorerie — ${tenantRow.societe || 'votre entreprise'}`,
          html: `<div style="font-family:sans-serif;padding:24px;white-space:pre-wrap;line-height:1.7;">${contenu}</div>`,
        }),
      });
      if (!res.ok) return NextResponse.json({ error: 'Echec de l\'envoi' }, { status: 502 });
      return NextResponse.json({ success: true });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  // ── SCORING PRÉDICTIF CLIENTS ─────────────────────────────
  if (action === 'scoring_clients') {
    const { facturesList } = body;
    if (!facturesList?.length) return NextResponse.json({ success: true, predictions: [] });
    try {
      const prompt = `Analyse ces factures et prédit lesquelles risquent d'être payées en retard ce mois (réponds en JSON uniquement) :
${JSON.stringify(facturesList.slice(0, 10))}
Format : [{"client": "nom", "risque": "élevé|moyen|faible", "raison": "courte explication"}]`;

      const res = await askClaude(prompt, 400);
      const clean = res.replace(/```json|```/g, '').trim();
      const predictions = JSON.parse(clean);
      return NextResponse.json({ success: true, predictions });
    } catch (e: any) {
      return NextResponse.json({ success: true, predictions: [] });
    }
  }

  // ── SAUVEGARDER PARAMÈTRES ────────────────────────────────
  if (action === 'set_parametres') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { seuil_alerte_bas, seuil_alerte_critique, seuil_sortie_importante, placement_seuil } = body;
    const { data: existing } = await sb.from('tresorerie_parametres').select('id').eq('tenant_id', tenantId).limit(1).maybeSingle();
    if (existing) {
      await sb.from('tresorerie_parametres').update({ seuil_alerte_bas, seuil_alerte_critique, seuil_sortie_importante, placement_seuil, updated_at: new Date().toISOString() }).eq('id', existing.id).eq('tenant_id', tenantId);
    } else {
      await sb.from('tresorerie_parametres').insert({ seuil_alerte_bas, seuil_alerte_critique, seuil_sortie_importante, placement_seuil, tenant_id: tenantId });
    }
    return NextResponse.json({ success: true });
  }

  // ── AJOUTER LIGNE MANUELLE ────────────────────────────────
  if (action === 'ajouter_ligne_manuelle') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { libelle, montant, semaine, sens } = body;
    const { error } = await sb.from('tresorerie_lignes_manuelles').insert({ libelle, montant: Number(montant), semaine, sens, created_at: new Date().toISOString(), tenant_id: tenantId });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}