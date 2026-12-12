export const MAPPING_PLANS: Record<string, string> = {
  "starter": "starter",
  "démarreur": "starter",
  "demarreur": "starter",
  "business pro": "business",
  "business_pro": "business",
  "business": "business",
  "enterprise": "enterprise",
  "multi-sociétés": "multi_societes",
  "multi sociétés": "multi_societes",
  "multisociétés": "multi_societes",
  "multi_societes": "multi_societes",
  "multi-sociétés pro": "multi_societes_pro",
  "multi_societes_pro": "multi_societes_pro",
  "multisociétés pro": "multi_societes_pro",
  "holding": "holding",
  "club d'affaires": "club_affaires",
  "club_affaires": "club_affaires",
  "white-label starter": "white_label_starter",
  "white_label_starter": "white_label_starter",
  "white-label business": "white_label_business",
  "white_label_business": "white_label_business",
  "white-label enterprise": "white_label_enterprise",
  "white_label_enterprise": "white_label_enterprise",
  "owner": "owner",
  "propriétaire": "owner",
  "proprietaire": "owner",
}

export function normaliserPlan(planBrut: string | null | undefined): string {
  if (!planBrut) return "starter"
  const cle = planBrut.toLowerCase().trim()
  return MAPPING_PLANS[cle] || cle.replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "") || "starter"
}

export const PLAN_PRIX: Record<string, number> = {
  starter: 59,
  business: 129,
  enterprise: 249,
  multi_societes: 499,
  multi_societes_pro: 799,
  holding: 1200,
  club_affaires: 2000,
  white_label_starter: 500,
  white_label_business: 1000,
  white_label_enterprise: 2000,
  owner: 0,
}

// Revendeurs : forfait mensuel + montant par client actif
export const WHITE_LABEL_PAR_CLIENT = 10
export const WHITE_LABEL_MAX_CLIENTS: Record<string, number | null> = {
  white_label_starter: 50,
  white_label_business: null,
  white_label_enterprise: null,
}

export const PLAN_LABELS: Record<string, string> = {
  starter: "Starter",
  business: "Business Pro",
  enterprise: "Enterprise",
  multi_societes: "Multi-Sociétés",
  multi_societes_pro: "Multi-Sociétés Pro",
  holding: "Holding",
  club_affaires: "Club d'affaires",
  white_label_starter: "White-label Starter",
  white_label_business: "White-label Business",
  white_label_enterprise: "White-label Enterprise",
  owner: "Owner",
}
export const WHITE_LABEL_PLANS = ["white_label_starter", "white_label_business", "white_label_enterprise"]
export const MULTI_PLANS = ["multi_societes", "multi_societes_pro", "holding", "enterprise", ...WHITE_LABEL_PLANS, "owner"]

export const PAGE_ACCESS: Record<string, string[]> = {
  wallet: ["starter", "business", "enterprise", ...MULTI_PLANS, "owner"],
  cartes: ["starter", "business", "enterprise", ...MULTI_PLANS, "owner"],
  crm: ["starter", "business", "enterprise", ...MULTI_PLANS, "owner"],
  devis: ["starter", "business", "enterprise", ...MULTI_PLANS, "owner"],
  facturation: ["starter", "business", "enterprise", ...MULTI_PLANS, "owner"],
  settings: ["starter", "business", "enterprise", ...MULTI_PLANS, "club_affaires", "owner"],
  notefrais: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  overview: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  investissement: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  compta: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  tresorerie: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  analytique: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  clients: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  partenaires: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  annuaire: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  wallet_membres: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  evenements: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  scoring: ["starter", "business", "enterprise", ...MULTI_PLANS, "owner"],
  equipe: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  planning: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  deals: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  stock: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  services: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  fournisseurs: ["business", "enterprise", ...MULTI_PLANS, "owner"],
  revendeur: [...WHITE_LABEL_PLANS, "owner"],
  notifications: ["starter", "business", "enterprise", ...MULTI_PLANS, "club_affaires", "owner"],
  prospection: ["enterprise", "owner"],
  // Bot WhatsApp-Lea : meme regle que la Prospection (Enterprise). Le Chat (messagerie
  // interne) n'a volontairement pas d'entree : ouvert a tous les forfaits (decision 26/10).
  conversations_whatsapp: ["enterprise", "owner"],
  club_affaires: ["enterprise", "club_affaires", "owner"],
  // Multi-Societes : reserve aux 3 forfaits Multi (Enterprise ne l'inclut pas, decision 13/12/2026)
  multi_societes: ["multi_societes", "multi_societes_pro", "multi_pro", "holding", "owner"],
  signature: ["business", "enterprise", "owner"],
  formation: ["business", "enterprise", "owner"],
  deploiement: ["enterprise", "owner"],
  api: ["enterprise", "owner"],
}

// Prix mensuel (en €) d'un module acheté à la carte, sur les forfaits qui ne
// l'incluent pas. Sert à l'affichage (badge sidebar, écran d'upsell) et au
// paiement Stripe (price_data inline). Un module absent d'ici n'est pas
// vendu à la carte.
export const MODULE_PRICES: Record<string, number> = {
  overview: 19, analytique: 19, tresorerie: 19, compta: 19,
  notefrais: 19,
  clients: 14, partenaires: 19, club_affaires: 19, annuaire: 14,
  wallet_membres: 19, evenements: 14, scoring: 14,
  equipe: 19, planning: 14, prospection: 29, deals: 14,
  stock: 14, services: 14, notifications: 9, signature: 19,
  formation: 14, deploiement: 49, api: 29, investissement: 24,
  fournisseurs: 14,
}

// Nombre maximum de societes actives (non archivees) par forfait Multi-Societes,
// tel qu'annonce sur /pricing. null = illimite.
export const QUOTA_SOCIETES: Record<string, number | null> = {
  multi_societes: 5,
  multi_societes_pro: 10,
  multi_pro: 10,
  holding: null,
  owner: null,
}

export function quotaSocietes(plan: string): number | null {
  return plan in QUOTA_SOCIETES ? QUOTA_SOCIETES[plan] : 0
}

// modulesActifs = modules achetés à la carte par ce tenant (table modules_actifs).
export function hasAccess(plan: string, page: string, modulesActifs: string[] = []): boolean {
  const allowed = PAGE_ACCESS[page]
  if (!allowed) return true
  return allowed.includes(plan) || modulesActifs.includes(page)
}
