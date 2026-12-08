import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getTenantIdFromRequest } from '../../lib/supabaseServer';
export const dynamic = 'force-dynamic';

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createClient(url, key);
}

async function estOwner(req: NextRequest, sb: ReturnType<typeof getAdminClient>): Promise<boolean> {
  const token = req.cookies.get('sb-access-token')?.value;
  const ownerEmail = process.env.OWNER_EMAIL;
  if (!token || !ownerEmail) return false;
  try {
    const { data } = await sb.auth.getUser(token);
    return data?.user?.email?.toLowerCase() === ownerEmail.toLowerCase();
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest) {
  const tenantId = await getTenantIdFromRequest(req);
  if (!tenantId) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });

  const sb = getAdminClient();

  const { data: tenant } = await sb.from('tenants').select('societe, email').eq('id', tenantId).single();
  if (!tenant) return NextResponse.json({ error: 'Tenant introuvable' }, { status: 404 });

  // ?tous=1 : tableau de bord editeur -> les abonnements de TOUS les clients. Reserve au proprietaire
  // de la plateforme (meme regle que /api/deploiement) ; pour tout autre compte, le parametre est ignore.
  const tous = req.nextUrl.searchParams.get('tous') === '1' && (await estOwner(req, sb));
  let requeteAbos = sb.from('abonnements_paiements').select('*').order('created_at', { ascending: false });
  if (!tous) requeteAbos = requeteAbos.eq('tenant_email', tenant.email);
  const { data: abosData } = await requeteAbos;

  const { data: businessData } = await sb
    .from('paiements')
    .select('*')
    .eq('tenant_id', tenantId)
    .order('date_transaction', { ascending: false });

  const abonnements = (abosData || []).map((p: any) => ({
    date: p.created_at,
    categorie: 'Abonnement Xyra',
    entite: p.societe || p.tenant_email || '—',
    montant: p.montant,
    devise: p.devise,
    methode: p.provider,
    statut: 'confirmé',
    reference: p.reference,
  }));
  const business = (businessData || []).map((p: any) => ({
    date: p.date_transaction || p.created_at,
    categorie: 'Activité tenant',
    entite: tenant.societe || p.libelle || '—',
    montant: p.montant,
    devise: p.devise,
    methode: p.methode,
    statut: p.statut,
    reference: p.reference,
  }));
  const tout = [...abonnements, ...business].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );
  return NextResponse.json({ paiements: tout });
}
