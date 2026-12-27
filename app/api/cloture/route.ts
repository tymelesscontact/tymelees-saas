import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { lireDossier, cloturesDuDossier } from '../../lib/comptaEnregistree';
import { lireCloture, actionCloture } from '../../lib/clotureServeur';

// Cloture de l'exercice (etape 4b « Xyra, ton propre comptable ») : ecritures d'inventaire, impot sur
// les societes, cloture (decembre verrouille) et affectation du resultat (app/lib/cloture.ts).
// Lecture : module Comptabilite. Saisie et cloture : proprietaire ou Admin (elles engagent les comptes).
// Le cabinet a les memes actions par app/api/cabinet.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const sb = getAdminClient();
  const params = new URL(req.url).searchParams;
  const dossier = await lireDossier(sb, acces.tenantId, params.get('company_id'));
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  // Clotures seules (ecran Compta : leurs ecritures entrent dans le FEC calcule a l'ecran)
  if (params.get('clotures')) return NextResponse.json({ clotures: await cloturesDuDossier(sb, acces.tenantId, dossier.companyId) });
  const res = await lireCloture(sb, acces.tenantId, dossier, params.get('annee'));
  const data = await res.json();
  return NextResponse.json({ ...data, peutModifier: await estAutoriseGererEquipe(req, acces.tenantId) }, { status: res.status });
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  if (!(await estAutoriseGererEquipe(req, acces.tenantId))) return NextResponse.json({ error: 'Seul le propriétaire ou un Admin peut préparer et clôturer l’exercice' }, { status: 403 });
  const sb = getAdminClient();
  const body = await req.json().catch(() => ({}));
  const dossier = await lireDossier(sb, acces.tenantId, body.company_id);
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  const { data: authUser } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
  return actionCloture(sb, acces.tenantId, dossier, body, { email: authUser?.user?.email || null });
}
