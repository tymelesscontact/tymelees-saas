import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getTenantIdFromRequest, verifierAccesModule } from '../../lib/supabaseServer';
import { alerterEntreprise } from '../../lib/rappels';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);


async function askClaude(prompt: string) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 300, messages: [{ role: 'user', content: prompt }] }),
  });
  const data = await res.json();
  return data.content?.[0]?.text || '';
}

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, "cartes");
  if (!acces.ok) return acces.reponse;
  const tenantId = await getTenantIdFromRequest(req);
  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'cartes';
  const carteId = searchParams.get('carte_id');
  const companyId = searchParams.get('company_id');
  function scoped(q) {
    q = q.eq('tenant_id', tenantId);
    if (companyId && UUID_RE.test(companyId)) q = q.or(`company_id.eq.${companyId},company_id.is.null`);
    return q;
  }
  if (!tenantId) return NextResponse.json({ cartes: [], transactions: [], budgets: [] });

  if (action === 'cartes') {
    const { data } = await scoped(sb.from('cartes_virtuelles').select('*').order('created_at', { ascending: false }));
    return NextResponse.json({ cartes: data || [] });
  }

  if (action === 'transactions' && carteId) {
    const { data: carteVerif } = await sb.from('cartes_virtuelles').select('id').eq('id', carteId).eq('tenant_id', tenantId).maybeSingle();
    if (!carteVerif) return NextResponse.json({ transactions: [] });
    const { data } = await sb.from('cartes_transactions').select('*').eq('carte_id', carteId).order('date_transaction', { ascending: false }).limit(50);
    return NextResponse.json({ transactions: data || [] });
  }

  if (action === 'transactions_all') {
    const { data } = await scoped(sb.from('cartes_transactions').select('*, cartes_virtuelles(nom,couleur)').order('date_transaction', { ascending: false }).limit(100));
    return NextResponse.json({ transactions: data || [] });
  }

  if (action === 'budgets') {
    const { data } = await scoped(sb.from('cartes_budgets_projet').select('*'));
    return NextResponse.json({ budgets: data || [] });
  }

  if (action === 'en_attente') {
    const { data } = await scoped(sb.from('cartes_transactions').select('*, cartes_virtuelles(nom)').eq('statut', 'en_attente').order('created_at', { ascending: false }));
    return NextResponse.json({ transactions: data || [] });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, "cartes");
  if (!acces.ok) return acces.reponse;
  const tenantId = await getTenantIdFromRequest(req);
  const body = await req.json();
  const { action } = body;

  if (action === 'create') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { nom, limite, devise, couleur, type, collaborateur, projet, ephemere } = body;
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    const prefixes = ['4532', '5261', '4111'];
    const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
    const { data, error } = await sb.from('cartes_virtuelles').insert({
      nom, limite: Number(limite), devise: devise || 'EUR', couleur: couleur || '#4B7BFF',
      type: type || 'standard', collaborateur, projet,
      ephemere: ephemere || false,
      // La base n'accepte que active/bloquee/expiree/annulee : l'ephemere est porte par la colonne ephemere
      statut: 'active',
      numero: `${prefix} •••• •••• ${suffix}`,
      tenant_id: tenantId,
    }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true, carte: data });
  }

  if (action === 'toggle') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { id, statut_actuel } = body;
    const nouveau = statut_actuel === 'active' ? 'bloquée' : 'active';
    await sb.from('cartes_virtuelles').update({ statut: nouveau, updated_at: new Date().toISOString() }).eq('id', id).eq('tenant_id', tenantId);
    return NextResponse.json({ success: true, nouveau_statut: nouveau });
  }

  if (action === 'delete') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    await sb.from('cartes_virtuelles').delete().eq('id', body.id).eq('tenant_id', tenantId);
    return NextResponse.json({ success: true });
  }

  if (action === 'update_solde') {
    const { id, montant, sens } = body;
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { data: carte } = await sb.from('cartes_virtuelles').select('solde,limite,nom,ephemere').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (!carte) return NextResponse.json({ error: 'Carte introuvable' }, { status: 404 });
    const nouveau = sens === 'debit' ? Number(carte.solde) + Number(montant) : Math.max(0, Number(carte.solde) - Number(montant));
    const updates: any = { solde: nouveau, updated_at: new Date().toISOString() };
    if (carte.ephemere && sens === 'debit') updates.statut = 'expirée';
    await sb.from('cartes_virtuelles').update(updates).eq('id', id).eq('tenant_id', tenantId);
    // Alerte si > 80%
    const pct = (nouveau / Number(carte.limite)) * 100;
    if (pct >= 80) {
      await alerterEntreprise(tenantId, 'Carte proche du plafond', `Xyra Alerte carte : ${carte.nom} a utilise ${Math.round(pct)}% de son plafond (${nouveau}/${carte.limite})`);
    }
    return NextResponse.json({ success: true, nouveau_solde: nouveau });
  }

  if (action === 'ajouter_transaction') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { carte_id, libelle, montant, sens, categorie, approbation_requise } = body;
    const { data: carteVerif } = await sb.from('cartes_virtuelles').select('id').eq('id', carte_id).eq('tenant_id', tenantId).maybeSingle();
    if (!carteVerif) return NextResponse.json({ error: 'Carte introuvable' }, { status: 404 });
    const statut = approbation_requise ? 'en_attente' : 'approuvé';
    const { data, error } = await sb.from('cartes_transactions').insert({ carte_id, libelle, montant: Number(montant), sens: sens || 'debit', categorie: categorie || 'Autres', statut, tenant_id: tenantId }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (statut === 'approuvé') {
      // solde = montant deja utilise sur la carte : on l'augmente (avant : il etait remplace par le montant)
      const { data: carteSolde } = await sb.from('cartes_virtuelles').select('solde').eq('id', carte_id).eq('tenant_id', tenantId).maybeSingle();
      const base = Number(carteSolde?.solde || 0);
      const nouveauSolde = (sens || 'debit') === 'debit' ? base + Number(montant) : Math.max(0, base - Number(montant));
      await sb.from('cartes_virtuelles').update({ solde: nouveauSolde, updated_at: new Date().toISOString() }).eq('id', carte_id).eq('tenant_id', tenantId);
    }
    if (approbation_requise) {
      await alerterEntreprise(tenantId, 'Approbation de dépense requise', `Xyra Approbation requise : ${libelle} - ${montant}EUR sur carte. Repondez OUI pour approuver.`);
    }
    return NextResponse.json({ success: true, transaction: data });
  }

  if (action === 'approuver_transaction') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { id } = body;
    const { data: transaction } = await sb.from('cartes_transactions').select('id,carte_id,montant,sens,statut').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (!transaction) return NextResponse.json({ error: 'Transaction introuvable' }, { status: 404 });
    if (transaction.statut !== 'en_attente') return NextResponse.json({ error: 'Transaction deja traitee' }, { status: 400 });
    // cartes_transactions n'a pas de colonne updated_at : avec elle la mise a jour echouait, la transaction
    // restait en attente et chaque clic ajoutait encore le montant au solde de la carte.
    const { error: errStatut } = await sb.from('cartes_transactions').update({ statut: 'approuvé', approuve_par: 'Owner' }).eq('id', id).eq('tenant_id', tenantId);
    if (errStatut) return NextResponse.json({ error: errStatut.message }, { status: 500 });
    const { data: carte } = await sb.from('cartes_virtuelles').select('solde').eq('id', transaction.carte_id).eq('tenant_id', tenantId).maybeSingle();
    if (carte) {
      const base = Number(carte.solde || 0);
      const nouveauSolde = (transaction.sens || 'debit') === 'debit' ? base + Number(transaction.montant) : Math.max(0, base - Number(transaction.montant));
      await sb.from('cartes_virtuelles').update({ solde: nouveauSolde }).eq('id', transaction.carte_id).eq('tenant_id', tenantId);
    }
    return NextResponse.json({ success: true });
  }

  if (action === 'refuser_transaction') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { id } = body;
    const { data: transaction } = await sb.from('cartes_transactions').select('id,statut').eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (!transaction) return NextResponse.json({ error: 'Transaction introuvable' }, { status: 404 });
    if (transaction.statut !== 'en_attente') return NextResponse.json({ error: 'Transaction deja traitee' }, { status: 400 });
    // Refusee : le solde de la carte ne bouge pas
    const { error } = await sb.from('cartes_transactions').update({ statut: 'refusé', approuve_par: 'Owner' }).eq('id', id).eq('tenant_id', tenantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  if (action === 'analyser_ia') {
    const { cartes } = body;
    try {
      const resume = (cartes || []).map((c: any) => `${c.nom}: ${c.solde}/${c.limite} ${c.devise} (${Math.round(c.solde/c.limite*100)}%)`).join(', ');
      const analyse = await askClaude(`Analyse ces dépenses par carte virtuelle et identifie anomalies ou points d'attention (3 phrases max, français) : ${resume}. Donne 1 point fort et 1 recommandation.`);
      return NextResponse.json({ success: true, analyse });
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }

  if (action === 'create_budget') {
    if (!tenantId) return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
    const { projet, budget_total } = body;
    const { error } = await sb.from('cartes_budgets_projet').insert({ projet, budget_total: Number(budget_total), tenant_id: tenantId });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
}