import { NextRequest } from 'next/server';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { lireDossier } from '../../lib/comptaEnregistree';
import { lireImmobilisations, actionImmobilisation } from '../../lib/immobilisationsServeur';
import { NextResponse } from 'next/server';

// Immobilisations (etape 3d « Xyra, ton propre comptable ») : registre des biens durables,
// plan d'amortissement, vente ou mise au rebut. Les ecritures sont calculees par le robot
// (app/lib/immobilisations.ts) et enregistrees avec le reste de la compta (synchroniser).
// Acces : module Comptabilite (comme les factures fournisseurs). Le cabinet passe par app/api/cabinet.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const sb = getAdminClient();
  const dossier = await lireDossier(sb, acces.tenantId, new URL(req.url).searchParams.get('company_id'));
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  return lireImmobilisations(sb, acces.tenantId, dossier);
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const sb = getAdminClient();
  const body = await req.json().catch(() => ({}));
  const dossier = await lireDossier(sb, acces.tenantId, body.company_id);
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  return actionImmobilisation(sb, acces.tenantId, dossier, body);
}
