import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@supabase/supabase-js"
import { getTenantIdFromRequest, verifierAccesModule } from '../../lib/supabaseServer';
import { calculerTva } from '../../lib/reglesTva';
import { estAutoriseGererEquipe, estProprietaireDuTenant } from '../../lib/permissions';
const STATUTS_NOTE = ["en_attente", "validé", "refusé", "remboursé"]
function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!
  return createClient(url, key)
}
// Nom (prenom + nom) de la personne connectee dans l'equipe de ce tenant
async function monNomEquipe(req: NextRequest, sb: any, tenantId: string): Promise<string | null> {
  const token = req.cookies.get("sb-access-token")?.value
  if (!token) return null
  const { data: auth } = await sb.auth.getUser(token)
  if (!auth?.user) return null
  const { data: moi } = await sb.from("equipe").select("prenom,nom").eq("user_id", auth.user.id).eq("tenant_id", tenantId).maybeSingle()
  return moi ? `${moi.prenom || ""} ${moi.nom || ""}`.trim() || null : null
}
export async function GET(req: NextRequest) {
  const acces = await verifierAccesModule(req, "notefrais")
  if (!acces.ok) return acces.reponse
  const sb = getAdminClient()
  const { searchParams } = new URL(req.url)
  const companyId = searchParams.get("company_id")
  const tenantId = await getTenantIdFromRequest(req)
  if (!tenantId) return NextResponse.json({ notes: [] })
  let q = sb.from("notes_frais").select("*").eq("tenant_id", tenantId).order("date", { ascending: false })
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (companyId && UUID.test(companyId)) q = q.eq("company_id", companyId)
  // Un salarie ne voit que ses propres notes ; le RH / proprietaire voit tout
  if (!(await estAutoriseGererEquipe(req, tenantId))) {
    const monNom = await monNomEquipe(req, sb, tenantId)
    if (!monNom) return NextResponse.json({ notes: [], budgets: {} })
    q = q.ilike("employe", monNom)
  }
  const { data, error } = await q
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  const { data: budgetsData } = await sb.from("budgets_frais")
    .select("categorie,montant")
    .eq("tenant_id", tenantId || "00000000-0000-0000-0000-000000000000")
  const budgets: Record<string, number> = {}
  for (const b of (budgetsData || [])) budgets[b.categorie] = Number(b.montant)

  return NextResponse.json({ notes: data || [], budgets })
}
export async function POST(req: NextRequest) {
  const acces = await verifierAccesModule(req, "notefrais")
  if (!acces.ok) return acces.reponse
  const body = await req.json()
  const { action } = body
  const tenantId = await getTenantIdFromRequest(req)
  const sb = getAdminClient()
  if (action === "create") {
    const { employe, date, categorie, marchand, montant, tva, justificatif, compte_cpt, projet, company_id,
              justificatif_chemin, justificatif_nom, justificatif_type, justificatif_taille,
              justificatif_empreinte, justificatif_depose_le } = body
    // Accepte JJ/MM/AAAA et le convertit en AAAA-MM-JJ (format attendu par Postgres)
    let dateOk = date
    if (typeof date === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(date)) {
      const [j, m, a] = date.split('/')
      dateOk = `${a}-${m}-${j}`
    }
    if (typeof dateOk === 'string' && dateOk && !/^\d{4}-\d{2}-\d{2}$/.test(dateOk)) {
      return NextResponse.json({ success: false, error: `Date invalide : ${date}` }, { status: 400 })
    }
    if (!employe || !montant || !date) {
      return NextResponse.json({ success: false, error: "Champs obligatoires manquants" }, { status: 400 })
    }
    const calc = await calculerTva({
      categorie,
      payeur: body.payeur,
      sous_type: body.sous_type,
      tva,
      date: dateOk,
    })

    const { data, error } = await sb
      .from("notes_frais")
      .insert({
        employe,
        date: dateOk,
        categorie,
        marchand,
        montant,
        tva,
        statut: "en_attente",
        justificatif,
        compte_cpt: calc.compte_charge || compte_cpt,
        payeur: body.payeur || 'salarie',
        sous_type: body.sous_type || null,
        tva_deductible: calc.tva_deductible,
        projet,
        // Devise du ticket (code a 3 lettres) ; absente = EUR
        devise: typeof body.devise === 'string' && /^[A-Za-z]{3}$/.test(body.devise) ? body.devise.toUpperCase() : 'EUR',
        tenant_id: tenantId,
        company_id: (typeof company_id === 'string'
          && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(company_id))
          ? company_id : null,
        justificatif_chemin: justificatif_chemin || null,
        justificatif_nom: justificatif_nom || null,
        justificatif_type: justificatif_type || null,
        justificatif_taille: justificatif_taille || null,
        justificatif_empreinte: justificatif_empreinte || null,
        justificatif_depose_le: justificatif_depose_le || null,
      })
      .select()
      .single()
    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 })
    }
    return NextResponse.json({ note: data })
  }
  if (action === "budgets") {
    const { budgets, company_id } = body;
    if (!tenantId) return NextResponse.json({ error: "non_connecte" }, { status: 401 });
    if (!(await estAutoriseGererEquipe(req, tenantId))) {
      return NextResponse.json({ error: "reserve_au_proprietaire_ou_admin" }, { status: 403 });
    }
    if (!budgets || typeof budgets !== "object") {
      return NextResponse.json({ error: "budgets requis" }, { status: 400 });
    }
    const lignes = Object.entries(budgets).map(([categorie, montant]) => ({
      tenant_id: tenantId,
      company_id: company_id || null,
      categorie,
      montant: Number(montant) || 0,
      updated_at: new Date().toISOString(),
    }));
    const { error } = await sb.from("budgets_frais")
      .upsert(lignes, { onConflict: "tenant_id,company_id,categorie" });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  }

  // Envoi des notes de frais d'un mois a l'expert-comptable : email depuis notifications@xyraio.fr + CSV joint
  if (action === "envoyer_comptable") {
    if (!tenantId) return NextResponse.json({ success: false, error: "non_autorise" }, { status: 401 })
    if (!(await estAutoriseGererEquipe(req, tenantId))) {
      return NextResponse.json({ success: false, error: "reserve_au_proprietaire_ou_admin" }, { status: 403 })
    }
    const mois = String(body.mois || "")
    if (!/^\d{4}-\d{2}$/.test(mois)) return NextResponse.json({ success: false, error: "Mois invalide" }, { status: 400 })
    const emailSaisi = typeof body.email_comptable === "string" ? body.email_comptable.trim() : ""
    if (emailSaisi) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailSaisi)) return NextResponse.json({ success: false, error: "Email invalide" }, { status: 400 })
      await sb.from("tenants").update({ email_comptable: emailSaisi }).eq("id", tenantId)
    }
    const { data: t } = await sb.from("tenants").select("email_comptable,societe").eq("id", tenantId).maybeSingle()
    if (!t?.email_comptable) return NextResponse.json({ success: false, error: "email_comptable_manquant" }, { status: 400 })
    const [an, m] = mois.split("-").map(Number)
    const fin = new Date(Date.UTC(an, m, 1)).toISOString().slice(0, 10)
    let qn = sb.from("notes_frais").select("date,employe,categorie,marchand,montant,tva,tva_deductible,statut,projet,compte_cpt,devise").eq("tenant_id", tenantId).gte("date", `${mois}-01`).lt("date", fin).order("date")
    const UUIDc = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if (body.company_id && UUIDc.test(body.company_id)) qn = qn.eq("company_id", body.company_id)
    const { data: notesMois } = await qn
    if (!notesMois?.length) return NextResponse.json({ success: false, error: "Aucune note de frais ce mois-ci" }, { status: 400 })
    const cel = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`
    const num = (v: unknown) => Number(v || 0).toFixed(2).replace(".", ",")
    const csv = "\uFEFF" + [["Date", "Salarié", "Catégorie", "Marchand", "Montant TTC", "TVA", "Devise", "Statut", "Projet", "Compte"].join(";"),
      ...notesMois.map((n) => [cel(n.date), cel(n.employe), cel(n.categorie), cel(n.marchand), num(n.montant), num(n.tva_deductible ?? n.tva), cel(String(n.devise || "EUR").toUpperCase()), cel(n.statut), cel(n.projet), cel(n.compte_cpt)].join(";"))].join("\r\n")
    // Total par devise (jamais d'addition d'euros et de francs CFA) : « 150,00 € » ou « 150,00 € + 65000,00 XOF »
    const parDevise: Record<string, number> = {}
    for (const n of notesMois) { const d = String(n.devise || "EUR").toUpperCase(); parDevise[d] = (parDevise[d] || 0) + Number(n.montant || 0) }
    const totalTexte = Object.entries(parDevise).map(([d, m]) => `${m.toFixed(2).replace(".", ",")} ${d === "EUR" ? "€" : d}`).join(" + ")
    const ENTITES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }
    const echap = (x: string) => x.replace(/[&<>"]/g, (c) => ENTITES[c])
    const libelleMois = new Date(`${mois}-15`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })
    try {
      const { Resend } = await import("resend")
      const resend = new Resend(process.env.RESEND_API_KEY)
      const { error: errEnvoi } = await resend.emails.send({
        from: "Xyra <notifications@xyraio.fr>", to: t.email_comptable,
        subject: `Notes de frais — ${t.societe || "Xyra"} — ${libelleMois}`,
        html: `<div style="font-family:sans-serif;max-width:640px"><p>Bonjour,</p><p>Veuillez trouver ci-joint les notes de frais de <strong>${echap(t.societe || "notre entreprise")}</strong> pour <strong>${libelleMois}</strong> : ${notesMois.length} note(s), ${totalTexte} TTC.</p><p>Les justificatifs sont consultables dans Xyra.</p><p>Cordialement</p></div>`,
        attachments: [{ filename: `notes-de-frais-${mois}.csv`, content: Buffer.from(csv, "utf-8").toString("base64") }],
      })
      if (errEnvoi) return NextResponse.json({ success: false, error: "Envoi refusé : " + errEnvoi.message }, { status: 502 })
    } catch (e) {
      return NextResponse.json({ success: false, error: "Envoi impossible : " + (e as Error).message }, { status: 502 })
    }
    return NextResponse.json({ success: true, envoye_a: t.email_comptable, nb: notesMois.length })
  }

  if (action === "update") {
    const { id, statut } = body
    if (!id || !statut) {
      return NextResponse.json({ success: false, error: "id et statut requis" }, { status: 400 })
    }
    if (!tenantId) return NextResponse.json({ success: false, error: "non_autorise" }, { status: 401 })
    // Valider/rembourser engage de l'argent : proprietaire ou Admin uniquement.
    if (!(await estAutoriseGererEquipe(req, tenantId))) {
      return NextResponse.json({ success: false, error: "reserve_au_proprietaire_ou_admin" }, { status: 403 })
    }
    // Personne ne valide sa propre note (sauf le proprietaire de l'entreprise)
    if (!(await estProprietaireDuTenant(req, tenantId))) {
      const monNom = await monNomEquipe(req, sb, tenantId)
      const { data: noteCible } = await sb.from("notes_frais").select("employe").eq("id", id).eq("tenant_id", tenantId).maybeSingle()
      if (monNom && noteCible?.employe && noteCible.employe.trim().toLowerCase() === monNom.toLowerCase()) {
        return NextResponse.json({ success: false, error: "Vous ne pouvez pas valider votre propre note" }, { status: 403 })
      }
    }
    if (!STATUTS_NOTE.includes(statut)) {
      return NextResponse.json({ success: false, error: "Statut invalide" }, { status: 400 })
    }
    let uq = sb.from("notes_frais").update({ statut }).eq("id", id).eq("tenant_id", tenantId)
    // Validation atomique : seule la requete qui fait vraiment passer la note en "validé"
    // recoit la ligne (deux clics simultanes ne creent pas deux virements).
    if (statut === "validé") uq = uq.or("statut.is.null,statut.neq.validé")
    const { data: lignesNote, error } = await uq.select()
    const note = lignesNote?.[0]
    if (!error && !note && statut !== "validé") {
      return NextResponse.json({ success: false, error: "Note introuvable" }, { status: 404 })
    }

    // Note validee -> vraie ligne dans le Wallet (donc visible en Compta et Tresorerie),
    // une seule fois meme si la note est validee plusieurs fois.
    const { data: ligneExistante } = (!error && note && statut === "validé")
      ? await sb.from("wallet_transactions").select("id").eq("ref", `NDF-${note.id}`).eq("tenant_id", tenantId).limit(1).maybeSingle()
      : { data: null }
    if (!error && note && statut === "validé" && !ligneExistante) {
      const { error: errTx } = await sb.from("wallet_transactions").insert({
        type: "note_frais",
        libelle: `Note de frais ${note.employe || ""} — ${note.marchand || ""}`.trim(),
        montant: Number(note.montant || 0),
        devise: String(note.devise || "EUR").toUpperCase(), // remboursement dans la devise de la note
        methode: "sepa",
        statut: "à_virer",
        ref: `NDF-${note.id}`,
        destinataire_nom: note.employe || "",
        tenant_id: note.tenant_id || tenantId || null,
        company_id: note.company_id || null,
      })
      if (errTx) console.error("Note de frais: transaction wallet non creee:", errTx.message)
    }

    // Note remboursee -> la transaction passe en vire
    if (!error && note && statut === "remboursé") {
      const { error: errMaj } = await sb.from("wallet_transactions")
        .update({ statut: "viré" })
        .eq("ref", `NDF-${note.id}`)
        .eq("tenant_id", tenantId)
      if (errMaj) console.error("Note de frais: transaction wallet non mise a jour:", errMaj.message)
    }
    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  }
  return NextResponse.json({ success: false, error: "action inconnue" }, { status: 400 })
}
