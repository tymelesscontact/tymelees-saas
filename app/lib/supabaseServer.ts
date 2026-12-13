import { NextRequest, NextResponse } from "next/server"
import { createClient, type User } from "@supabase/supabase-js"
import { normaliserPlan, hasAccess } from "./plans"
import { droitsSocietes, controlerAccesSociete } from "./accesSocietes"

export function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  return createClient(url, key)
}

// Une seule verification du jeton par requete (plusieurs fonctions ci-dessous en ont besoin)
const cacheUtilisateur = new WeakMap<NextRequest, Promise<User | null>>()
function getUserFromRequest(req: NextRequest): Promise<User | null> {
  let p = cacheUtilisateur.get(req)
  if (!p) { p = lireUtilisateur(req); cacheUtilisateur.set(req, p) }
  return p
}

async function lireUtilisateur(req: NextRequest) {
  const token = req.cookies.get("sb-access-token")?.value
  if (!token) return null
  const sb = getAdminClient()
  const { data: userData, error } = await sb.auth.getUser(token)
  if (error || !userData?.user) return null
  return userData.user
}

export async function getTenantsForRequest(req: NextRequest): Promise<any[]> {
  const user = await getUserFromRequest(req)
  if (!user) return []

  const sb = getAdminClient()
  const { data: membres, error } = await sb
    .from("tenant_membres")
    .select("tenant_id, role, tenants(*)")
    .eq("user_id", user.id)

  if (error || !membres) return []
  return membres.map((m: any) => ({ ...m.tenants, role: m.role }))
}

export async function getTenantIdFromRequest(req: NextRequest): Promise<string | null> {
  const activeCookie = req.cookies.get("active_tenant_id")?.value
  const tenants = await getTenantsForRequest(req)
  if (tenants.length === 0) return null

  const tenant = (activeCookie && tenants.find(t => t.id === activeCookie)) || tenants[0]
  // Droits par societe (Multi-Societes) : un membre limite a certaines societes ne recoit
  // aucun compte pour un appel hors de ses droits (toutes les API repondent alors "non autorise").
  if (await refusParDroitsSocietes(req, tenant)) return null
  return tenant.id
}

const cacheRefus = new WeakMap<NextRequest, Promise<string | null>>()
function refusParDroitsSocietes(req: NextRequest, tenant: { id: string; role?: string; user_id?: string }): Promise<string | null> {
  let p = cacheRefus.get(req)
  if (!p) {
    p = (async () => {
      const user = await getUserFromRequest(req)
      if (!user) return null
      const estProprietaire = tenant.role === "owner" || tenant.user_id === user.id
      const sb = getAdminClient()
      const droits = await droitsSocietes(sb, tenant.id, user.id, estProprietaire)
      return controlerAccesSociete(sb, req, tenant.id, droits)
    })()
    cacheRefus.set(req, p)
  }
  return p
}

/** Droits par societe de l'utilisateur connecte sur le compte actif (null si non connecte). */
export async function droitsSocietesDeLaRequete(req: NextRequest) {
  const tenants = await getTenantsForRequest(req)
  if (!tenants.length) return null
  const activeCookie = req.cookies.get("active_tenant_id")?.value
  const tenant = (activeCookie && tenants.find(t => t.id === activeCookie)) || tenants[0]
  const user = await getUserFromRequest(req)
  if (!user) return null
  return droitsSocietes(getAdminClient(), tenant.id, user.id, tenant.role === "owner" || tenant.user_id === user.id)
}

export async function getTenantFromRequest(req: NextRequest): Promise<any | null> {
  const tenantId = await getTenantIdFromRequest(req)
  if (!tenantId) return null

  const tenants = await getTenantsForRequest(req)
  return tenants.find(t => t.id === tenantId) || null
}

// Verifie que le tenant appelant a bien acces a ce module (plan ou module
// achete a la carte), en reutilisant exactement la meme regle que cote
// client (hasAccess). "page" peut etre une seule cle ou plusieurs (autorise
// si au moins une correspond).
export async function verifierAccesModule(req: NextRequest, page: string | string[]) {
  const tenant = await getTenantFromRequest(req)
  if (!tenant) {
    return { ok: false as const, reponse: NextResponse.json({ error: "Non authentifie" }, { status: 401 }) }
  }
  const plan = normaliserPlan(tenant.plan)
  // Forfait servant a ouvrir les modules (l'essai ouvre tout). Les quotas (ex. minutes Lea)
  // restent calcules sur le vrai forfait renvoye dans `plan`.
  let planAcces = plan

  // Statut du compte : meme regle que l'interface (mon-espace/xyra.jsx). Le compte owner
  // de la plateforme n'est jamais bloque.
  if (plan !== "owner") {
    if (tenant.statut === "suspendu") {
      return { ok: false as const, reponse: NextResponse.json({ error: "Compte suspendu", code: "compte_suspendu" }, { status: 403 }) }
    }
    if (tenant.statut === "essai") {
      const essaiFini = !!tenant.trial_ends_at && new Date(tenant.trial_ends_at).getTime() < Date.now()
      if (essaiFini) {
        return { ok: false as const, reponse: NextResponse.json({ error: "Votre essai est terminé", code: "essai_expire" }, { status: 402 }) }
      }
      // Pendant l'essai, l'interface ouvre tout (Enterprise) : le serveur doit faire pareil,
      // sinon les modules affiches repondent "non inclus dans votre forfait".
      planAcces = "enterprise"
    }
  }

  let modulesActifs: string[] = []
  try {
    const sb = getAdminClient()
    const { data } = await sb.from("modules_actifs")
      .select("type_module")
      .eq("tenant_id", tenant.id)
      .eq("statut", "actif")
    modulesActifs = (data || []).map((m: any) => m.type_module).filter(Boolean)
  } catch { /* non bloquant */ }

  const pages = Array.isArray(page) ? page : [page]
  // Pendant l'essai : tout ce qu'ouvre Enterprise + ce qu'ouvre le vrai forfait (ex. Multi-Societes)
  const autorise = pages.some(p => hasAccess(planAcces, p, modulesActifs) || hasAccess(plan, p, modulesActifs))
  if (!autorise) {
    return { ok: false as const, reponse: NextResponse.json({ error: "Ce module n'est pas inclus dans votre forfait" }, { status: 403 }) }
  }
  return { ok: true as const, tenant, tenantId: tenant.id as string, plan }
}
