import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { lireDossier, declarationsDuDossier } from '../../lib/comptaEnregistree';
import { lireTva, actionTva } from '../../lib/tvaServeur';

// Declarations de TVA et calendrier fiscal (etape 4a « Xyra, ton propre comptable »).
// Lecture : module Comptabilite. Reglages, depot et echeances : proprietaire ou Admin
// (la declaration engage la societe). Validation : le cabinet seulement, par app/api/cabinet.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const sb = getAdminClient();
  const dossier = await lireDossier(sb, acces.tenantId, new URL(req.url).searchParams.get('company_id'));
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  // Declarations seules (ecran Compta : leur ecriture entre dans le FEC calcule a l'ecran)
  if (new URL(req.url).searchParams.get('declarations')) return NextResponse.json({ declarations: await declarationsDuDossier(sb, acces.tenantId, dossier.companyId) });
  const res = await lireTva(sb, acces.tenantId, dossier);
  const data = await res.json();
  return NextResponse.json({ ...data, peutModifier: await estAutoriseGererEquipe(req, acces.tenantId), peutValider: false }, { status: res.status });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  if (!(await estAutoriseGererEquipe(req, acces.tenantId))) return NextResponse.json({ error: 'Seul le propriétaire ou un Admin peut gérer les déclarations' }, { status: 403 });
  const sb = getAdminClient();
  const body = await req.json().catch(() => ({}));
  if (body.action === 'valider' || body.action === 'annuler_validation') return NextResponse.json({ error: 'Seul votre cabinet valide les déclarations' }, { status: 403 });
  const dossier = await lireDossier(sb, acces.tenantId, body.company_id);
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  const { data: authUser } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
  return actionTva(sb, acces.tenantId, dossier, body, { email: authUser?.user?.email || null });
}
