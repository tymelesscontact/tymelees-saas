// Droits par societe (Multi-Societes) -- controle serveur, applique a CHAQUE appel d'API.
//
// Trois roles, enregistres dans company_access (company_id, user_id, role) :
//   - dirigeant : voit et gere tout le groupe (comme le proprietaire)
//   - gerant    : voit et gere uniquement ses societes
//   - lecture   : voit uniquement ses societes, sans rien pouvoir modifier (ex. expert-comptable)
//
// Un membre est "restreint" s'il a au moins un role gerant/lecture sur une societe du compte et
// aucun role dirigeant. Le proprietaire du compte n'est jamais restreint. Un membre sans aucun
// droit defini garde l'acces d'avant (rien ne change pour les comptes existants).
//
// Pour un membre restreint, le controle est ferme par defaut :
//   - API de donnees par societe : seulement ses societes, jamais la vue globale ;
//     en lecture aucune modification ; une modification par id doit viser une fiche de ses societes.
//   - Petite liste d'API neutres (session, profil, notifications...) : autorisees.
//   - Tout le reste (donnees du groupe entier) : refuse.
import { NextRequest } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"

export type RoleSociete = "dirigeant" | "gerant" | "lecture"
export const ROLES_SOCIETE: RoleSociete[] = ["dirigeant", "gerant", "lecture"]

export type DroitsSocietes = { restreint: boolean; roles: Map<string, RoleSociete> }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Droits d'un utilisateur sur les societes d'un compte Xyra. */
export async function droitsSocietes(sb: SupabaseClient, tenantId: string, userId: string, estProprietaire: boolean): Promise<DroitsSocietes> {
  const libre: DroitsSocietes = { restreint: false, roles: new Map() }
  if (estProprietaire) return libre
  const { data: societes } = await sb.from("companies").select("id").eq("tenant_id", tenantId)
  const ids = ((societes || []) as { id: string }[]).map(c => c.id)
  if (!ids.length) return libre
  const { data: acces } = await sb.from("company_access").select("company_id,role").eq("user_id", userId).in("company_id", ids)
  const lignes = (acces || []) as { company_id: string; role: string }[]
  if (!lignes.length || lignes.some(l => l.role === "dirigeant")) return libre
  const roles = new Map<string, RoleSociete>()
  for (const l of lignes) if (l.role === "gerant" || l.role === "lecture") roles.set(l.company_id, l.role)
  if (!roles.size) return libre
  return { restreint: true, roles }
}

// API dont les donnees sont rangees par societe, avec la table de leurs fiches (pour verifier
// a quelle societe appartient la fiche qu'on modifie par son id).
const API_PAR_SOCIETE: Record<string, string> = {
  "/api/clients": "clients",
  "/api/devis": "devis",
  "/api/factures": "factures",
  "/api/fournisseurs": "fournisseurs",
  "/api/produits-catalogue": "produits_catalogue",
  "/api/services-catalogue": "services_catalogue",
  "/api/commandes": "commandes",
  "/api/evenements": "evenements",
  "/api/crm": "crm_leads",
  "/api/cartes": "cartes_virtuelles",
  "/api/charges": "charges",
  "/api/deals": "deals",
  "/api/planning-missions": "missions",
  "/api/relance": "relance_contacts",
  "/api/partenaires": "partenaires",
  "/api/contrats": "contrats",
  "/api/wallet": "wallet_transactions",
  "/api/scoring": "avis",
  "/api/stock": "stock",
  "/api/equipe": "equipe",
  "/api/analytique": "wallet_transactions",
  "/api/notefrais": "notes_frais",
}

// API sans donnees financieres du groupe, utiles a tout membre connecte.
const API_NEUTRES = [
  "/api/session", "/api/whoami", "/api/tenant-info", "/api/mes-societes", "/api/changer-societe",
  "/api/notifications", "/api/2fa", "/api/change-password", "/api/get-secteur", "/api/secteur",
  "/api/config-status", "/api/erreurs-systeme", "/api/branding", "/api/sessions",
  // Espace salarie : ces API ne montrent a un membre que ses propres donnees
  "/api/pointage", "/api/absences", "/api/feuilles-heures", "/api/pulse-bienetre",
]

function correspond(chemin: string, base: string) {
  return chemin === base || chemin.startsWith(base + "/")
}

/** null si l'appel est autorise, sinon le message de refus. */
export async function controlerAccesSociete(sb: SupabaseClient, req: NextRequest, tenantId: string, droits: DroitsSocietes): Promise<string | null> {
  if (!droits.restreint) return null
  const chemin = req.nextUrl.pathname
  const methode = req.method.toUpperCase()
  const lectureSeule = methode === "GET" || methode === "HEAD"

  if (API_NEUTRES.some(b => correspond(chemin, b))) return null

  // Multi-Societes : seulement la liste de ses societes (filtree dans la route)
  if (correspond(chemin, "/api/multi-societes")) {
    return lectureSeule && (req.nextUrl.searchParams.get("action") || "list") === "list" ? null : "Accès réservé au dirigeant du groupe"
  }

  const base = Object.keys(API_PAR_SOCIETE).find(b => correspond(chemin, b))
  if (!base) return "Accès limité à vos sociétés : cette page concerne tout le groupe"

  let corps: Record<string, unknown> = {}
  if (!lectureSeule) {
    try { corps = await req.clone().json() } catch { corps = {} }
  }
  const sp = req.nextUrl.searchParams
  const companyId = String(sp.get("company_id") || (typeof corps.company_id === "string" ? corps.company_id : "") || "")

  if (lectureSeule) {
    if (!companyId) return "Choisissez une de vos sociétés"
    return droits.roles.has(companyId) ? null : "Société hors de vos droits"
  }

  // Modification : jamais en lecture seule, toujours dans une de ses societes
  if (companyId) {
    const role = droits.roles.get(companyId)
    if (!role) return "Société hors de vos droits"
    if (role === "lecture") return "Accès en lecture seule"
  }
  const id = typeof corps.id === "string" ? corps.id : (sp.get("id") || "")
  if (id && UUID_RE.test(id)) {
    const { data: fiche } = await sb.from(API_PAR_SOCIETE[base]).select("company_id").eq("id", id).eq("tenant_id", tenantId).maybeSingle()
    const cid = (fiche as { company_id?: string | null } | null)?.company_id
    if (!cid) return fiche ? "Fiche partagée avec tout le groupe : modification réservée au dirigeant" : "Fiche introuvable"
    const role = droits.roles.get(cid)
    if (!role) return "Société hors de vos droits"
    if (role === "lecture") return "Accès en lecture seule"
    return null
  }
  if (!companyId) return "Choisissez une de vos sociétés"
  return null
}
