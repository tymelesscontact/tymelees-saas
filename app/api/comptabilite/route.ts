import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient, verifierAccesModule } from '../../lib/supabaseServer';
import { estAutoriseGererEquipe } from '../../lib/permissions';
import { lireDossier, synchroniser, etat, verrouillerPeriode, tout, duDossier, PERIODE_RE } from '../../lib/comptaEnregistree';

// Comptabilite enregistree : logique dans app/lib/comptaEnregistree.ts.
// GET action=etat | ecritures&periode=AAAA-MM ; POST action=synchroniser | verrouiller (proprietaire/Admin).

export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const tenantId = acces.tenantId;
  const sb = getAdminClient();
  const { searchParams } = new URL(req.url);
  const dossier = await lireDossier(sb, tenantId, searchParams.get('company_id'));
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });
  const action = searchParams.get('action') || 'etat';
  try {
    if (action === 'etat') return NextResponse.json(await etat(sb, tenantId, dossier.companyId));
    if (action === 'ecritures') {
      const periode = searchParams.get('periode') || '';
      if (!PERIODE_RE.test(periode)) return NextResponse.json({ error: 'Periode invalide (AAAA-MM)' }, { status: 400 });
      const ecritures = await tout(() => duDossier(sb.from('ecritures_comptables').select('*, lignes_ecriture(*)').eq('tenant_id', tenantId).eq('periode', periode), dossier.companyId).order('date_ecriture'), 500);
      return NextResponse.json({ ecritures });
    }
    return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
  } catch (e) {
    console.error('comptabilite GET', e);
    return NextResponse.json({ error: 'Lecture de la comptabilite impossible' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, 'compta');
  if (!acces.ok) return acces.reponse;
  const tenantId = acces.tenantId;
  const sb = getAdminClient();
  const body = await req.json().catch(() => ({}));
  const dossier = await lireDossier(sb, tenantId, body.company_id);
  if (!dossier) return NextResponse.json({ error: 'Societe introuvable' }, { status: 404 });

  try {
    if (body.action === 'synchroniser') {
      const bilan = await synchroniser(sb, tenantId, dossier);
      return NextResponse.json({ success: true, ...bilan, ...(await etat(sb, tenantId, dossier.companyId)) });
    }

    if (body.action === 'verrouiller') {
      if (!(await estAutoriseGererEquipe(req, tenantId))) return NextResponse.json({ error: 'Reserve au proprietaire ou a un Admin' }, { status: 403 });
      const { data: authUser } = await sb.auth.getUser(req.cookies.get('sb-access-token')?.value || '');
      const r = await verrouillerPeriode(sb, tenantId, dossier, String(body.periode || ''), authUser?.user?.id || null);
      if ('erreur' in r) return NextResponse.json({ error: r.erreur, moisAVerrouiller: r.moisAVerrouiller }, { status: r.statut });
      return NextResponse.json({ success: true, ...r });
    }

    return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
  } catch (e) {
    console.error('comptabilite POST', e);
    return NextResponse.json({ error: "Enregistrement de la comptabilite impossible" }, { status: 500 });
  }
}
