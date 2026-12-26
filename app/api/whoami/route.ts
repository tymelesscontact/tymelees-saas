import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@supabase/supabase-js"

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!
  return createClient(url, key)
}

export async function GET(req: NextRequest) {
  const token = req.cookies.get("sb-access-token")?.value
  if (!token) {
    return NextResponse.json({ isOwner: false, email: null })
  }

  const sb = getAdminClient()
  const { data: userData, error } = await sb.auth.getUser(token)
  if (error || !userData?.user) {
    return NextResponse.json({ isOwner: false, email: null })
  }

  const ownerEmail = process.env.OWNER_EMAIL
  const isOwner = !!ownerEmail && userData.user.email?.toLowerCase() === ownerEmail.toLowerCase()

  let isCollaborateur = false
  let employeId: string | null = null
  if (!isOwner) {
    const { data: membre } = await sb.from("equipe").select("id").eq("user_id", userData.user.id).maybeSingle()
    isCollaborateur = !!membre
    employeId = membre?.id || null
  }

  let profilCollaborateur = null
  if (isCollaborateur && employeId) {
    const { data: monProfil } = await sb.from('equipe')
      .select('nom,prenom,role,tel,adresse,contrat,date_embauche,heures_semaine')
      .eq('id', employeId).maybeSingle()
    profilCollaborateur = monProfil
  }

  let deuxFaActif = false
  let isProprietaireTenant = false
  let peutSignerDevisManuel = false
  let isClientPortail = false
  let isCabinet = false
  if (!isCollaborateur) {
    const activeTenantId = req.cookies.get('active_tenant_id')?.value
    const { data: membres } = await sb.from('tenant_membres').select('tenant_id,role').eq('user_id', userData.user.id)
    const membre = activeTenantId && membres?.some(m => m.tenant_id === activeTenantId)
      ? membres.find(m => m.tenant_id === activeTenantId)
      : membres?.[0]
    if (membre?.tenant_id) {
      const { data: t } = await sb.from('tenants').select('deux_fa_actif').eq('id', membre.tenant_id).maybeSingle()
      deuxFaActif = !!t?.deux_fa_actif
    }
    if (membre?.role === 'owner') { isProprietaireTenant = true; peutSignerDevisManuel = true }
    // Client d'une entreprise (invite depuis sa fiche client) : ni owner, ni salarie, ni membre
    // d'une entreprise, email confirme et present dans la table clients -> espace client.
    const email = userData.user.email?.trim().toLowerCase()
    if (!isOwner && (!membres || membres.length === 0) && email && userData.user.email_confirmed_at) {
      const { data: fiche } = await sb.from('clients').select('id').ilike('email', email.replace(/[\\%_]/g, (c) => '\\' + c)).limit(1).maybeSingle()
      isClientPortail = !!fiche
    }
    // Cabinet d'expertise comptable (espace /cabinet) : membre d'un cabinet ou invite a cette adresse
    if (!isOwner && (!membres || membres.length === 0) && !isClientPortail && email && userData.user.email_confirmed_at) {
      const { data: membreCabinet } = await sb.from('cabinet_membres').select('id').eq('user_id', userData.user.id).limit(1).maybeSingle()
      if (membreCabinet) isCabinet = true
      else {
        const { data: invitation } = await sb.from('cabinet_acces').select('id').eq('email_invite', email).eq('statut', 'invitee').limit(1).maybeSingle()
        isCabinet = !!invitation
      }
    }
  } else if (employeId) {
    const { data: monEquipeSignature } = await sb.from('equipe').select('peut_signer_devis,tenant_id').eq('id', employeId).maybeSingle()
    peutSignerDevisManuel = !!monEquipeSignature?.peut_signer_devis
    // Un employe d'une entreprise en 2FA doit aussi voir l'ecran du code a la connexion
    // (sinon la page sautait l'etape et le serveur refusait ensuite tout acces).
    if (monEquipeSignature?.tenant_id) {
      const { data: t } = await sb.from('tenants').select('deux_fa_actif').eq('id', monEquipeSignature.tenant_id).maybeSingle()
      deuxFaActif = !!t?.deux_fa_actif
    }
  }

  return NextResponse.json({ isOwner, isCollaborateur, employeId, email: userData.user.email, profil: profilCollaborateur, deuxFaActif, isProprietaireTenant, peutSignerDevisManuel, isClientPortail, isCabinet })
}
