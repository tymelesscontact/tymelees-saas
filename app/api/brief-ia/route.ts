import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, getTenantIdFromRequest } from '../../lib/supabaseServer';
import { coutEmployeurMembre, chargesFixesMensuelles } from '../../lib/coutEquipe';
import { sommeFactures, montantFactureEn } from '../../lib/pays';
import { conversionPourFactures, conversionPourDevises } from '../../lib/tauxChange';

const sb = getAdminClient();

// Delai minimum entre deux generations du brief pour un meme tenant : chaque
// appel a l'IA coute de l'argent avec la cle Anthropic de Xyra.
const DELAI_MIN_MS = 60_000;
// Ancien texte enregistre par erreur quand l'IA echouait : ignore a la lecture.
const TEXTE_ECHEC = 'Analyse indisponible pour le moment.';

// Renvoie le texte genere, ou un texte vide accompagne de la raison exacte de l'echec
// (statut, type et message d'Anthropic -- jamais la cle).
async function askClaude(prompt: string, maxTokens = 300): Promise<{ texte: string; erreur: string | null }> {
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
    });
    const data = await res.json().catch(() => ({} as any));
    if (!res.ok) {
      const erreur = `Anthropic ${res.status} ${data?.error?.type || ''} : ${data?.error?.message || 'sans detail'}`;
      console.error('brief-ia :', erreur);
      return { texte: '', erreur };
    }
    const texte = data.content?.[0]?.text || '';
    return { texte, erreur: texte ? null : 'Anthropic a repondu sans texte' };
  } catch (e: any) {
    const erreur = `Anthropic injoignable : ${e?.message || 'erreur reseau'}`;
    console.error('brief-ia :', erreur);
    return { texte: '', erreur };
  }
}

// Signale la panne de l'IA dans erreurs_systeme (lue par le panneau d'administration).
// Une seule ligne non resolue par cause : le panneau n'est pas inonde si la panne dure.
async function signalerPanneIA(tenantId: string, detail: string) {
  try {
    const message = `Brief IA indisponible : ${detail}`.slice(0, 500);
    const { data: deja } = await sb.from('erreurs_systeme').select('id')
      .eq('route', '/api/brief-ia').eq('resolu', false).eq('message', message).limit(1);
    if (deja && deja.length > 0) return;
    const { data: tenant } = await sb.from('tenants').select('email').eq('id', tenantId).maybeSingle();
    await sb.from('erreurs_systeme').insert({ route: '/api/brief-ia', message, tenant_email: tenant?.email || null, gravite: 'erreur' });
  } catch (e: any) {
    console.error('brief-ia : impossible de signaler la panne', e?.message);
  }
}


async function calculerEmployesEnMargeNegative(tenantId: string) {
  const moisCourant = new Date().toISOString().slice(0, 7);
  const [{ data: membres }, { data: missions }, { data: devis }, { data: factures }] = await Promise.all([
    sb.from('equipe').select('id,nom,prenom,salaire,salaire_brut').eq('tenant_id', tenantId),
    sb.from('missions').select('id,employe_id,montant,statut,date_mission,devis_id').eq('tenant_id', tenantId).eq('statut', 'termine'),
    sb.from('devis').select('id,montant').eq('tenant_id', tenantId),
    sb.from('factures').select('devis_id,montant_ttc,statut,tenant_snapshot').eq('tenant_id', tenantId).not('devis_id', 'is', null),
  ]);
  const enNegatif: { nom: string; marge: number }[] = [];
  // Couts en euros : chaque facture est convertie depuis sa devise
  const versEur = await conversionPourFactures(factures || []);
  for (const m of membres || []) {
    const mesMissions = (missions || []).filter((ms: any) => ms.employe_id === m.id && String(ms.date_mission || '').slice(0, 7) === moisCourant);
    if (mesMissions.length === 0) continue;
    let caEncaisse = 0;
    for (const ms of mesMissions) {
      if (!ms.devis_id) continue;
      const facturesLiees = (factures || []).filter((f: any) => f.devis_id === ms.devis_id && f.statut === 'payée');
      caEncaisse += sommeFactures(facturesLiees, 'montant_ttc', 'EUR', versEur);
    }
    const coutTotal = coutEmployeurMembre(m);
    const marge = caEncaisse - coutTotal;
    if (marge < 0) enNegatif.push({ nom: `${m.prenom || ''} ${m.nom}`.trim(), marge: Math.round(marge) });
  }
  return enNegatif;
}

async function collecterSignaux(tenantId: string) {
  const dans3j = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const dans7j = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const maintenant = new Date().toISOString();
  const debutMois = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const finMoisDernier = debutMois;
  const debutMoisDernier = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).toISOString();

  const [
    { data: devisExpirent },
    { data: facturesRetard },
    { data: stockArticles },
    { data: signalements },
    { data: contratsEnAttente },
    { data: evenementsAVenir },
    { data: facturesPayees },
    { data: charges },
    { data: leads },
  ] = await Promise.all([
    sb.from('devis').select('id,client_nom,montant,expire_le').eq('tenant_id', tenantId).eq('statut', 'envoyé').not('expire_le', 'is', null).lte('expire_le', dans3j).gte('expire_le', maintenant),
    sb.from('factures').select('id,client_nom,montant_ttc,tenant_snapshot').eq('tenant_id', tenantId).eq('statut', 'en_retard'),
    sb.from('stock').select('id,art,quantite,seuil_min,min').eq('tenant_id', tenantId),
    sb.from('signalements_mission').select('id,type,gravite,contenu').eq('tenant_id', tenantId).neq('statut', 'resolu'),
    sb.from('contrats').select('id,titre,nom_membre,lien_expire_le').eq('tenant_id', tenantId).eq('statut', 'envoye').gt('lien_expire_le', maintenant),
    sb.from('evenements').select('id,titre,date_evenement').eq('tenant_id', tenantId).gte('date_evenement', maintenant).lte('date_evenement', dans7j),
    sb.from('factures').select('montant_ttc,date_emission,created_at,tenant_snapshot').eq('tenant_id', tenantId).eq('statut', 'payée'),
    sb.from('charges').select('montant,frequence,devise').eq('tenant_id', tenantId),
    sb.from('crm_leads').select('id').eq('tenant_id', tenantId).eq('etape', 'Nouveau'),
  ]);
  const employesMargeNegative = await calculerEmployesEnMargeNegative(tenantId);

  const stockBas = (stockArticles || []).filter((a: any) => {
    const seuil = Number(a.seuil_min ?? a.min ?? 0);
    return seuil > 0 && Number(a.quantite || 0) < seuil;
  });

  let caMois = 0, caMoisDernier = 0;
  const versEur = await conversionPourFactures([...(facturesPayees || []), ...(facturesRetard || [])]);
  (facturesPayees || []).forEach((f: any) => {
    const d = new Date(f.date_emission || f.created_at);
    const m = montantFactureEn(f, 'montant_ttc', 'EUR', versEur);
    if (d.toISOString() >= debutMois) caMois += m;
    else if (d.toISOString() >= debutMoisDernier && d.toISOString() < finMoisDernier) caMoisDernier += m;
  });
  // Meme regle que partout (coutEquipe.ts), chaque charge ramenee en euros depuis sa devise
  const chargesMensuelles = chargesFixesMensuelles(charges || [], { vers: 'EUR', conv: await conversionPourDevises((charges || []).map((c: { devise?: string | null }) => c.devise)) });
  const marge = caMois > 0 ? Math.round(((caMois - chargesMensuelles) / caMois) * 100) : 0;

  return {
    devisExpirent: devisExpirent || [], facturesRetard: facturesRetard || [], stockBas,
    totalFacturesRetard: sommeFactures(facturesRetard || [], 'montant_ttc', 'EUR', versEur),
    signalements: signalements || [], contratsEnAttente: contratsEnAttente || [], evenementsAVenir: evenementsAVenir || [],
    caMois, caMoisDernier, marge, leads: (leads || []).length,
    employesMargeNegative,
  };
}

function construireAlertes(s: Awaited<ReturnType<typeof collecterSignaux>>) {
  const alertes: { icone: string; texte: string; page: string }[] = [];
  if (s.facturesRetard.length > 0) alertes.push({ icone: '🔴', texte: `${s.facturesRetard.length} facture${s.facturesRetard.length > 1 ? 's' : ''} en retard de paiement`, page: 'compta' });
  if (s.devisExpirent.length > 0) alertes.push({ icone: '🟠', texte: `${s.devisExpirent.length} devis expire${s.devisExpirent.length > 1 ? 'nt' : ''} sous 3 jours`, page: 'devis' });
  if (s.signalements.length > 0) alertes.push({ icone: '🚨', texte: `${s.signalements.length} signalement${s.signalements.length > 1 ? 's' : ''} d'équipe non traité${s.signalements.length > 1 ? 's' : ''}`, page: 'planning' });
  if (s.stockBas.length > 0) alertes.push({ icone: '📦', texte: `${s.stockBas.length} article${s.stockBas.length > 1 ? 's' : ''} sous le seuil de stock`, page: 'stock' });
  if (s.contratsEnAttente.length > 0) alertes.push({ icone: '✦', texte: `${s.contratsEnAttente.length} contrat${s.contratsEnAttente.length > 1 ? 's' : ''} en attente de signature`, page: 'signatures' });
  if (s.leads > 0) alertes.push({ icone: '🔵', texte: `${s.leads} lead${s.leads > 1 ? 's' : ''} CRM à traiter`, page: 'crm' });
  if (s.evenementsAVenir.length > 0) alertes.push({ icone: '📅', texte: `${s.evenementsAVenir.length} événement${s.evenementsAVenir.length > 1 ? 's' : ''} sous 7 jours`, page: 'evenements' });
  if (s.employesMargeNegative.length > 0) alertes.push({ icone: '💸', texte: `${s.employesMargeNegative.length} collaborateur${s.employesMargeNegative.length > 1 ? 's' : ''} en marge négative ce mois-ci`, page: 'equipe' });
  return alertes;
}

export async function GET(req: NextRequest) {
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ texte: null, alertes: [] });
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const { data } = await sb.from('brief_quotidien').select('texte,alertes').eq('tenant_id', tenantId).eq('date', aujourdhui).maybeSingle();
  const texte = data?.texte && data.texte !== TEXTE_ECHEC ? data.texte : null;
  return NextResponse.json({ texte, alertes: texte ? (data?.alertes || []) : [] });
}

export async function POST(req: NextRequest) {
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
  const body = await req.json();
  if (body.action !== 'generer') return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });

  const aujourdhui = new Date().toISOString().slice(0, 10);
  const { data: existant } = await sb.from('brief_quotidien').select('created_at').eq('tenant_id', tenantId).eq('date', aujourdhui).maybeSingle();
  if (existant?.created_at && Date.now() - new Date(existant.created_at).getTime() < DELAI_MIN_MS) {
    return NextResponse.json({ error: 'trop_rapide' }, { status: 429 });
  }

  try {
    const signaux = await collecterSignaux(tenantId);
    const alertes = construireAlertes(signaux);

    const faits = [
      `CA ce mois : ${Math.round(signaux.caMois)}€ (mois dernier : ${Math.round(signaux.caMoisDernier)}€)`,
      `Marge estimée : ${signaux.marge}%`,
      `Leads CRM nouveaux : ${signaux.leads}`,
      signaux.facturesRetard.length > 0 ? `${signaux.facturesRetard.length} facture(s) en retard, total ${Math.round(signaux.totalFacturesRetard)}€` : null,
      signaux.devisExpirent.length > 0 ? `${signaux.devisExpirent.length} devis expire(nt) sous 3 jours, total ${Math.round(signaux.devisExpirent.reduce((a: number, d: any) => a + Number(d.montant || 0), 0))}€` : null,
      signaux.stockBas.length > 0 ? `${signaux.stockBas.length} article(s) sous le seuil de stock : ${signaux.stockBas.slice(0, 3).map((a: any) => a.art).join(', ')}` : null,
      signaux.signalements.length > 0 ? `${signaux.signalements.length} signalement(s) d'équipe non traité(s)` : null,
      signaux.contratsEnAttente.length > 0 ? `${signaux.contratsEnAttente.length} contrat(s) en attente de signature` : null,
      signaux.evenementsAVenir.length > 0 ? `${signaux.evenementsAVenir.length} événement(s) sous 7 jours` : null,
      // Seul le nombre est donne a l'IA : le texte du brief est lu par tous les membres du tenant,
      // il ne doit donc jamais contenir le nom ni la marge (deduite du salaire) d'un collaborateur.
      signaux.employesMargeNegative.length > 0 ? `${signaux.employesMargeNegative.length} collaborateur(s) en marge négative ce mois-ci` : null,
    ].filter(Boolean).join('\n- ');

    const prompt = `Tu es l'assistant business d'un patron d'entreprise de services premium. Voici sa vraie situation ce matin :
- ${faits}

Rédige un brief matinal (3-4 phrases max, français, direct et actionnable). Commence par le sujet le plus urgent/important parmi ces faits (pas forcément le CA). Si rien n'est urgent, dis simplement que tout est sous contrôle et donne un point positif réel parmi les chiffres. N'invente aucun chiffre en dehors de ceux donnés ci-dessus.`;

    const { texte, erreur } = await askClaude(prompt);
    // Un echec de l'IA n'est pas enregistre dans le brief (le prochain chargement reessaiera), mais il est
    // signale a Xyra, et les alertes -- calculees sans l'IA -- sont quand meme renvoyees.
    if (!texte) {
      await signalerPanneIA(tenantId, erreur || 'raison inconnue');
      return NextResponse.json({ error: 'ia_indisponible', alertes }, { status: 502 });
    }

    const { error } = await sb.from('brief_quotidien').upsert(
      { tenant_id: tenantId, date: aujourdhui, texte, alertes, created_at: new Date().toISOString() },
      { onConflict: 'tenant_id,date' }
    );
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ texte, alertes });
  } catch (e: any) {
    return NextResponse.json({ error: e.message || 'Erreur génération brief' }, { status: 500 });
  }
}
