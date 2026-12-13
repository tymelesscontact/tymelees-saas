import { NextRequest, NextResponse } from "next/server"
import { getTenantsForRequest, getTenantIdFromRequest } from "../../lib/supabaseServer"

export async function GET(req: NextRequest) {
  const tenants = await getTenantsForRequest(req)
  // Societe reellement active (cookie active_tenant_id), pour que le selecteur l'affiche apres un changement
  const activeId = await getTenantIdFromRequest(req)
  return NextResponse.json({
    active_id: activeId,
    tenants: tenants.map((t: any) => ({
      id: t.id,
      societe: t.societe,
      plan: t.plan,
      role: t.role,
    })),
  })
}
