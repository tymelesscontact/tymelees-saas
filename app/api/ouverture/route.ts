import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { lireDossier } from '../../lib/comptaEnregistree';
import { lireOuverture, actionOuverture } from '../../lib/ouvertureServeur';

// Bilan d'ouverture (etape 3e « Xyra, ton propre comptable ») : date de debut de la compta dans Xyra
// et soldes repris du dernier bilan de l'ancien comptable (app/lib/ouverture.ts).
// Lecture : module Comptabilite. Saisie : proprietaire ou Admin (les soldes de depart engagent toute la compta).
// Validation : le cabinet seulement, par app/api/cabinet.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const sb = getAdminClient();
  const dossier = await lireDossier(sb, acces.tenantId, new URL(req.url).searchParams.get('company_id'));
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  const res = await lireOuverture(sb, acces.tenantId, dossier);
  const data = await res.json();
  return NextResponse.json({ ...data, peutModifier: await estAutoriseGererEquipe(req, acces.tenantId) }, { status: res.status });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  if (!(await estAutoriseGererEquipe(req, acces.tenantId))) return NextResponse.json({ error: "Seul le propriétaire ou un Admin peut saisir le bilan d'ouverture" }, { status: 403 });
  const sb = getAdminClient();
  const body = await req.json().catch(() => ({}));
  if (body.action === 'valider' || body.action === 'annuler_validation') return NextResponse.json({ error: 'Seul votre cabinet peut valider le bilan d’ouverture' }, { status: 403 });
  const dossier = await lireDossier(sb, acces.tenantId, body.company_id);
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  return actionOuverture(sb, acces.tenantId, dossier, body);
}
