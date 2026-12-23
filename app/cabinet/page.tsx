"use client";
import { useState, useEffect, useCallback } from "react";
import { montantDevise } from "../lib/pays";

// Espace cabinet (etape 2a « Xyra, ton propre comptable ») : l'expert-comptable invite par ses clients
// voit leur comptabilite enregistree en lecture seule, avec les controles du robot.
// Toutes les donnees viennent de /api/cabinet (lues cote serveur, dossier par dossier).

const C = {
  dark: "#06060E", card: "#0C0C1A", card2: "#121222", border: "#1E1E36", gold: "#C9A84C", text: "#EAE6DE",
  muted: "#7A7A9A", green: "#2EC9B0", red: "#FF5252", blue: "#4B7BFF", purple: "#9B5FFF", orange: "#FF8C3A",
};
/* eslint-disable @typescript-eslint/no-explicit-any */
const Card = ({ children, style = {} }: any) => <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 12, padding: 18, ...style }}>{children}</div>;
const Pill = ({ children, color = C.gold }: any) => <span style={{ background: color + "22", color, border: `1px solid ${color}44`, borderRadius: 20, padding: "2px 10px", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}>{children}</span>;
const Btn = ({ children, onClick, color = C.gold, disabled = false, style = {} }: any) => <button onClick={onClick} disabled={disabled} style={{ background: color, color: "#000", border: "none", borderRadius: 7, padding: "8px 16px", cursor: disabled ? "default" : "pointer", fontWeight: 700, fontSize: 13, fontFamily: "inherit", opacity: disabled ? 0.5 : 1, ...style }}>{children}</button>;
const BtnGhost = ({ children, onClick, disabled = false, style = {} }: any) => <button onClick={onClick} disabled={disabled} style={{ background: "transparent", color: C.text, border: `1px solid ${C.border}`, borderRadius: 7, padding: "7px 14px", cursor: disabled ? "default" : "pointer", fontSize: 12, fontFamily: "inherit", opacity: disabled ? 0.55 : 1, ...style }}>{children}</button>;
const champ: any = { background: C.card2, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px", color: C.text, fontSize: 12, fontFamily: "inherit" };
const th: any = { textAlign: "left", fontSize: 10, color: C.muted, fontWeight: 600, padding: "6px 8px", borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" };
const td: any = { fontSize: 12, padding: "6px 8px", borderBottom: `1px solid ${C.border}55`, verticalAlign: "top" };
const tdN: any = { ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };

const dateFr = (d: any) => { if (!d) return "—"; const x = new Date(String(d).length === 10 ? d + "T00:00:00" : d); return isNaN(x.getTime()) ? String(d) : x.toLocaleDateString("fr-FR"); };
const nomMois = (p: string) => { const [a, m] = String(p).split("-"); return new Date(Number(a), Number(m) - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }); };
const MOIS = ["Janv.", "Févr.", "Mars", "Avr.", "Mai", "Juin", "Juil.", "Août", "Sept.", "Oct.", "Nov.", "Déc."];
const moisPrecedent = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

const StatutRobot = ({ resume }: any) => !resume ? null : resume.bloquants > 0
  ? <Pill color={C.red}>🔴 Bloqué : {resume.bloquants} anomalie(s) bloquante(s)</Pill>
  : resume.aVerifier > 0 ? <Pill color={C.green}>🤖 Pré-révisé · {resume.aVerifier} point(s) à vérifier</Pill> : <Pill color={C.green}>🤖 Pré-révisé · aucun point</Pill>;

const STATUT_BLOC: Record<string, [string, string]> = { bloque: ["🔴 Bloqué", C.red], pre_revise: ["🤖 Pré-révisé", C.green], revise: ["👤 Révisé", C.blue], supervise: ["✅ Supervisé", C.gold], a_revoir: ["⚠️ À revoir", C.red] };

export default function EspaceCabinet() {
  const [moi, setMoi] = useState<any>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [clients, setClients] = useState<any[] | null>(null);
  const [form, setForm] = useState({ nom: "", mode: "solo" });
  const [enCours, setEnCours] = useState(false);
  const [dossierId, setDossierId] = useState<string | null>(null);
  const [emailMembre, setEmailMembre] = useState("");

  const showToast = (m: string) => { setToast(m); setTimeout(() => setToast(null), 4000); };

  const chargerMoi = useCallback(async () => {
    const r = await fetch("/api/cabinet?action=moi");
    if (r.status === 401) { window.location.assign("/login"); return null; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErreur(d.error || "Chargement impossible"); return null; }
    setMoi(d);
    return d;
  }, []);
  const chargerClients = useCallback(async () => {
    setClients(null);
    const r = await fetch("/api/cabinet?action=clients");
    const d = await r.json().catch(() => ({}));
    setClients(r.ok ? d.clients || [] : []);
    if (!r.ok) showToast(`⚠️ ${d.error || "Liste des clients indisponible"}`);
  }, []);
  useEffect(() => { chargerMoi().then(d => { if (d?.cabinets?.length) chargerClients(); }); }, [chargerMoi, chargerClients]);

  const poster = async (corps: any) => {
    const r = await fetch("/api/cabinet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Action impossible");
    return d;
  };

  const creerCabinet = async () => {
    if (enCours) return;
    setEnCours(true);
    try {
      const d = await poster({ action: "creer_cabinet", ...form });
      showToast(`✅ Espace cabinet créé${d.acceptees ? ` — ${d.acceptees} client(s) ajouté(s)` : ""}`);
      await chargerMoi(); await chargerClients();
    } catch (e: any) { showToast(`⚠️ ${e.message}`); }
    setEnCours(false);
  };
  const repondre = async (id: string, action: "accepter" | "refuser") => {
    try { await poster({ action, acces_id: id }); showToast(action === "accepter" ? "✅ Client ajouté à votre cabinet" : "Invitation refusée"); await chargerMoi(); await chargerClients(); }
    catch (e: any) { showToast(`⚠️ ${e.message}`); }
  };
  const changerMode = async (mode: string) => {
    const cab = moi?.cabinets?.[0];
    if (!cab || cab.mode === mode) return;
    try { await poster({ action: "mode", cabinet_id: cab.id, mode }); showToast("✅ Mode de travail enregistré"); await chargerMoi(); }
    catch (e: any) { showToast(`⚠️ ${e.message}`); }
  };
  const ajouterMembre = async () => {
    const cab = moi?.cabinets?.[0];
    if (!cab || enCours) return;
    setEnCours(true);
    try { await poster({ action: "inviter_membre", cabinet_id: cab.id, email: emailMembre }); showToast("✅ Collaborateur ajouté : il reçoit un email pour se connecter"); setEmailMembre(""); await chargerMoi(); }
    catch (e: any) { showToast(`⚠️ ${e.message}`); }
    setEnCours(false);
  };
  const retirerMembre = async (membre: any) => {
    const cab = moi?.cabinets?.[0];
    if (!cab || !window.confirm(`Retirer ${membre.email} du cabinet ? Il n'aura plus accès aux dossiers.`)) return;
    try { await poster({ action: "retirer_membre", cabinet_id: cab.id, membre_id: membre.id }); showToast("Collaborateur retiré"); await chargerMoi(); }
    catch (e: any) { showToast(`⚠️ ${e.message}`); }
  };
  const deconnexion = async () => { try { await fetch("/api/session", { method: "DELETE" }); } catch { /* redirection quand meme */ } window.location.assign("/login"); };

  const cabinet = moi?.cabinets?.[0];
  return <div style={{ minHeight: "100vh", background: C.dark, color: C.text, fontFamily: "system-ui, -apple-system, sans-serif", padding: "24px 20px" }}>
    <div style={{ maxWidth: 1200, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20, flexWrap: "wrap", gap: 10 }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 700, fontFamily: "Georgia,serif", color: C.gold }}>Xyra · Espace cabinet</div>
          <div style={{ fontSize: 12, color: C.muted }}>{cabinet ? `${cabinet.nom} · ${moi?.email}` : moi?.email || ""}</div>
        </div>
        <BtnGhost onClick={deconnexion}>Se déconnecter</BtnGhost>
      </div>

      {erreur && <Card><div style={{ color: C.red }}>{erreur}</div></Card>}
      {!moi && !erreur && <div style={{ color: C.muted, fontSize: 13 }}>Chargement…</div>}

      {moi && !cabinet && <Card style={{ maxWidth: 640 }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>Bienvenue sur votre espace cabinet</div>
        <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.6, marginBottom: 14 }}>
          {moi.invitations?.length
            ? <>Vous êtes invité par <b style={{ color: C.text }}>{moi.invitations.map((i: any) => i.societe || i.entreprise).join(", ")}</b>. Créez votre espace (gratuit pour le cabinet) pour voir leur comptabilité.</>
            : "Aucune invitation pour cette adresse pour le moment. Vous pouvez déjà créer votre espace : vos clients vous inviteront depuis leur Comptabilité > Mon cabinet."}
        </div>
        <div style={{ fontSize: 12, marginBottom: 4 }}>Nom du cabinet</div>
        <input value={form.nom} onChange={e => setForm({ ...form, nom: e.target.value })} placeholder="Ex. : Cabinet Martin Expertise" style={{ ...champ, width: "100%", boxSizing: "border-box", marginBottom: 14 }} />
        <div style={{ fontSize: 12, marginBottom: 6 }}>Comment travaillez-vous ?</div>
        {[["solo", "Je travaille seul", "Le robot Xyra fait la première vérification de chaque dossier, vous faites la validation finale."], ["equipe", "J'ai une équipe", "Le robot vérifie d'abord, puis un collaborateur, puis vous validez."]].map(([v, t, d]) =>
          <label key={v} style={{ display: "flex", gap: 10, alignItems: "flex-start", border: `1px solid ${form.mode === v ? C.gold : C.border}`, borderRadius: 8, padding: 10, marginBottom: 8, cursor: "pointer" }}>
            <input type="radio" checked={form.mode === v} onChange={() => setForm({ ...form, mode: v })} style={{ marginTop: 3 }} />
            <div><div style={{ fontSize: 13, fontWeight: 600 }}>{t}</div><div style={{ fontSize: 11, color: C.muted }}>{d}</div></div>
          </label>)}
        <div style={{ fontSize: 11, color: C.muted, margin: "4px 0 14px" }}>Vous pourrez changer ce choix à tout moment.</div>
        <Btn onClick={creerCabinet} disabled={enCours || form.nom.trim().length < 2}>{enCours ? "Création…" : "Créer mon espace cabinet"}</Btn>
      </Card>}

      {cabinet && !dossierId && <>
        {moi.invitations?.length > 0 && <Card style={{ marginBottom: 14, borderColor: C.gold + "66" }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>📩 Nouvelle(s) invitation(s)</div>
          {moi.invitations.map((i: any) => <div key={i.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "6px 0", flexWrap: "wrap" }}>
            <div style={{ fontSize: 13 }}><b>{i.societe || i.entreprise}</b>{i.societe ? <span style={{ color: C.muted }}> ({i.entreprise})</span> : null} <span style={{ color: C.muted, fontSize: 11 }}>· invité le {dateFr(i.invite_le)}</span></div>
            <div style={{ display: "flex", gap: 6 }}><Btn onClick={() => repondre(i.id, "accepter")}>Accepter</Btn><BtnGhost onClick={() => repondre(i.id, "refuser")}>Refuser</BtnGhost></div>
          </div>)}
        </Card>}

        <Card style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ fontSize: 12, color: C.muted }}>Mode de travail : <b style={{ color: C.text }}>{cabinet.mode === "equipe" ? "en équipe (robot, collaborateur, puis expert)" : "seul (robot, puis expert)"}</b></div>
            {cabinet.role === "expert" && <div style={{ display: "flex", gap: 6 }}>
              <BtnGhost onClick={() => changerMode("solo")} style={cabinet.mode === "solo" ? { borderColor: C.gold, color: C.gold } : {}}>Je travaille seul</BtnGhost>
              <BtnGhost onClick={() => changerMode("equipe")} style={cabinet.mode === "equipe" ? { borderColor: C.gold, color: C.gold } : {}}>J&apos;ai une équipe</BtnGhost>
            </div>}
          </div>
        </Card>

        {cabinet.mode === "equipe" && cabinet.role === "expert" && <Card style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 4 }}>👥 Mon équipe</div>
          <div style={{ fontSize: 11, color: C.muted, marginBottom: 10 }}>Vos collaborateurs révisent les blocs ; vous supervisez. Une même personne ne peut pas réviser puis superviser le même bloc.</div>
          {(cabinet.membres || []).map((mb: any) => <div key={mb.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "6px 0", borderTop: `1px solid ${C.border}`, flexWrap: "wrap" }}>
            <div style={{ fontSize: 13 }}>{mb.email} {mb.moi && <span style={{ color: C.muted, fontSize: 11 }}>(vous)</span>} <Pill color={mb.role === "expert" ? C.gold : C.blue}>{mb.role === "expert" ? "Expert-comptable" : "Collaborateur"}</Pill></div>
            {mb.role === "collaborateur" && <BtnGhost onClick={() => retirerMembre(mb)}>Retirer</BtnGhost>}
          </div>)}
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <input value={emailMembre} onChange={e => setEmailMembre(e.target.value)} placeholder="email@cabinet.fr" style={{ ...champ, minWidth: 240 }} />
            <Btn onClick={ajouterMembre} disabled={enCours || !emailMembre.includes("@")}>Ajouter un collaborateur</Btn>
          </div>
        </Card>}

        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontSize: 15, fontWeight: 700 }}>Mes clients</div>
            <BtnGhost onClick={chargerClients}>↻ Actualiser</BtnGhost>
          </div>
          {clients === null && <div style={{ fontSize: 12, color: C.muted }}>Le robot met à jour et contrôle chaque dossier…</div>}
          {clients?.length === 0 && <div style={{ fontSize: 12, color: C.muted, padding: 12 }}>Aucun client pour le moment. Vos clients vous invitent depuis Xyra : Comptabilité &gt; Mon cabinet.</div>}
          {!!clients?.length && <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={th}>Client</th><th style={th}>Contrôle du robot</th><th style={th}>Avancement {new Date().getFullYear()}</th><th style={th}>Blocs validés</th><th style={th}>Compta = Wallet</th><th style={th}>Pièces manquantes</th><th style={th}>Nouveautés</th><th style={th}>Clôture</th><th style={th}></th></tr></thead>
            <tbody>{clients.map(c => <tr key={c.id}>
              <td style={td}><b>{c.societe || c.entreprise}</b>{c.societe && <div style={{ fontSize: 10, color: C.muted }}>{c.entreprise}</div>}</td>
              {c.erreur ? <td style={{ ...td, color: C.orange }} colSpan={7}>{c.erreur}</td> : <>
                <td style={td}><StatutRobot resume={c.resume} /></td>
                <td style={td}>{c.avancement?.termines ? <><b>{c.avancement.pourcent} %</b> <span style={{ fontSize: 10, color: C.muted }}>({c.avancement.verrouilles}/{c.avancement.termines} mois verrouillés)</span></> : <span style={{ color: C.muted }}>Exercice commencé</span>}</td>
                <td style={td}>{c.resumeCycles?.total ? <><b>{c.resumeCycles.supervises}/{c.resumeCycles.total}</b>{c.resumeCycles.aRevoir > 0 && <> <Pill color={C.red}>{c.resumeCycles.aRevoir} à revoir</Pill></>}</> : <span style={{ color: C.muted }}>—</span>}</td>
                <td style={td}>{c.resume?.ecartBanque ? <Pill color={C.red}>⚠️ Écart</Pill> : <Pill color={C.green}>✅ Au centime</Pill>}</td>
                <td style={td}>{c.resume?.piecesManquantes ? <Pill color={C.orange}>{c.resume.piecesManquantes}</Pill> : <span style={{ color: C.muted }}>0</span>}</td>
                <td style={td}>{c.nouveautes ? <Pill color={C.blue}>{c.nouveautes} {c.depuis ? "depuis votre revue" : "(première visite)"}</Pill> : <span style={{ color: C.muted }}>Rien de neuf</span>}</td>
                <td style={td}>{dateFr(c.avancement?.cloture)}</td>
              </>}
              <td style={td}>{!c.erreur && <Btn onClick={() => setDossierId(c.id)} style={{ padding: "6px 12px", fontSize: 12 }}>Ouvrir</Btn>}</td>
            </tr>)}</tbody>
          </table></div>}
        </Card>
      </>}

      {cabinet && dossierId && <Dossier accesId={dossierId} onRetour={() => { setDossierId(null); chargerClients(); }} showToast={showToast} />}
    </div>
    {toast && <div style={{ position: "fixed", bottom: 20, right: 20, background: C.card2, border: `1px solid ${C.gold}55`, borderRadius: 8, padding: "10px 16px", fontSize: 13, zIndex: 50 }}>{toast}</div>}
  </div>;
}

function Dossier({ accesId, onRetour, showToast }: any) {
  const [d, setD] = useState<any>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [onglet, setOnglet] = useState("controles");
  const [annee, setAnnee] = useState(new Date().getFullYear());
  const [periode, setPeriode] = useState(moisPrecedent());
  // Chaque liste garde la cle de ce qu'elle montre : autre mois / annee / compte = chargement en cours
  const [journalCharge, setJournalCharge] = useState<{ cle: string; liste: any[] } | null>(null);
  const [balanceChargee, setBalanceChargee] = useState<{ cle: string; donnees: any } | null>(null);
  const [glCharge, setGlCharge] = useState<{ cle: string; liste: any[] } | null>(null);
  const [compteGL, setCompteGL] = useState("");
  const [revueChargee, setRevueChargee] = useState<{ cle: string; donnees: any } | null>(null);
  const [actionBloc, setActionBloc] = useState<string | null>(null);
  const [telechargement, setTelechargement] = useState<string | null>(null);
  const base = `/api/cabinet?acces=${encodeURIComponent(accesId)}`;

  const charger = useCallback(async () => {
    const r = await fetch(`${base}&action=dossier&annee=${annee}`);
    const x = await r.json().catch(() => ({}));
    if (!r.ok) { setErreur(x.error || "Dossier indisponible"); return; }
    setErreur(null);
    setD(x);
  }, [base, annee]);
  useEffect(() => { charger(); }, [charger]);
  useEffect(() => {
    if (onglet !== "journal") return;
    fetch(`${base}&action=ecritures&periode=${periode}`).then(r => r.json()).then(x => setJournalCharge({ cle: periode, liste: x.ecritures || [] })).catch(() => setJournalCharge({ cle: periode, liste: [] }));
  }, [onglet, periode, base]);
  useEffect(() => {
    if (onglet !== "balance") return;
    fetch(`${base}&action=balance&annee=${annee}`).then(r => r.json()).then(x => setBalanceChargee({ cle: String(annee), donnees: x })).catch(() => setBalanceChargee({ cle: String(annee), donnees: { lignes: [] } }));
  }, [onglet, annee, base]);
  useEffect(() => {
    if (onglet !== "grandlivre") return;
    fetch(`${base}&action=grandlivre&annee=${annee}${compteGL ? `&compte=${compteGL}` : ""}`).then(r => r.json()).then(x => setGlCharge({ cle: `${annee}|${compteGL}`, liste: x.comptes || [] })).catch(() => setGlCharge({ cle: `${annee}|${compteGL}`, liste: [] }));
  }, [onglet, annee, compteGL, base]);
  useEffect(() => {
    if (onglet !== "mois") return;
    fetch(`${base}&action=revue_mois&periode=${periode}`).then(r => r.json()).then(x => setRevueChargee({ cle: periode, donnees: x })).catch(() => setRevueChargee({ cle: periode, donnees: { etapes: [] } }));
  }, [onglet, periode, base]);
  const revueMois = revueChargee?.cle === periode ? revueChargee.donnees : null;
  const ecritures = journalCharge?.cle === periode ? journalCharge.liste : null;
  const balance = balanceChargee?.cle === String(annee) ? balanceChargee.donnees : null;
  const comptes = glCharge?.cle === `${annee}|${compteGL}` ? glCharge.liste : null;

  const dev = d?.devise || "EUR";
  const m = (v: any) => montantDevise(Number(v || 0), dev);
  const marquerVu = async () => {
    const r = await fetch("/api/cabinet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "marquer_vu", acces_id: accesId }) });
    if (r.ok) { showToast("✅ Dossier marqué comme revu"); charger(); } else showToast("⚠️ Enregistrement impossible");
  };
  const ouvrirPiece = async (ecritureId: string) => {
    const fenetre = window.open("", "_blank");
    const r = await fetch(`${base}&action=piece&ecriture=${ecritureId}`);
    if ((r.headers.get("content-type") || "").includes("pdf")) {
      const url = URL.createObjectURL(await r.blob());
      if (fenetre) fenetre.location.href = url; else window.location.assign(url);
      return;
    }
    const x = await r.json().catch(() => ({}));
    if (r.ok && x.url) { if (fenetre) fenetre.location.href = x.url; else window.location.assign(x.url); return; }
    fenetre?.close();
    showToast(`⚠️ ${x.error || "Pièce introuvable"}`);
  };
  const actionSurBloc = async (cycle: string, corps: any, message: string) => {
    if (actionBloc) return;
    setActionBloc(cycle);
    try {
      const r = await fetch("/api/cabinet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ acces_id: accesId, annee, cycle, ...corps }) });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) showToast(`⚠️ ${x.error || "Action impossible"}`); else { showToast(message); await charger(); }
    } catch { showToast("⚠️ Action impossible"); }
    finally { setActionBloc(null); }
  };
  const telecharger = async (action: "fec" | "fec_zip" | "pdf") => {
    if (telechargement) return;
    setTelechargement(action);
    try {
      const r = await fetch(`${base}&action=${action}&annee=${annee}`);
      if (!r.ok) { const x = await r.json().catch(() => ({})); showToast(`⚠️ ${x.error || "Export impossible"}`); return; }
      const nom = (r.headers.get("content-disposition") || "").match(/filename="([^"]+)"/)?.[1] || `export-${annee}`;
      const a = document.createElement("a"); a.href = URL.createObjectURL(await r.blob()); a.download = nom; a.click();
      const prov = Number(r.headers.get("x-ecritures-provisoires") || 0);
      const details = action === "fec_zip" ? ` · ${r.headers.get("x-pieces") || 0} pièce(s), ${r.headers.get("x-pieces-manquantes") || 0} manquante(s)${r.headers.get("x-tronque") === "1" ? " · limite de 300 pièces atteinte" : ""}` : "";
      showToast(`✅ ${nom} téléchargé${details}${prov ? ` · ${prov} écriture(s) de mois non verrouillés (numéros provisoires)` : ""}`);
    } catch { showToast("⚠️ Export impossible"); }
    finally { setTelechargement(null); }
  };

  if (erreur) return <Card><BtnGhost onClick={onRetour}>← Mes clients</BtnGhost><div style={{ color: C.red, marginTop: 10 }}>{erreur}</div></Card>;
  if (!d) return <Card><BtnGhost onClick={onRetour}>← Mes clients</BtnGhost><div style={{ color: C.muted, marginTop: 10, fontSize: 13 }}>Le robot met à jour la comptabilité et la contrôle…</div></Card>;

  const bloquants = d.anomalies.filter((a: any) => a.niveau === "bloquant");
  const aVerifier = d.anomalies.filter((a: any) => a.niveau === "a_verifier");
  const nv = d.nouveautes;
  const onglets = [["controles", `🤖 Contrôles (${d.resume.bloquants + d.resume.aVerifier})`], ["blocs", `🗂 Révision par blocs (${d.resumeCycles?.supervises || 0}/${d.resumeCycles?.total || 0})`], ["mois", "📅 Revue du mois"], ["nouveautes", `🆕 Nouveautés (${nv.nb})`], ["journal", "📋 Journal"], ["balance", "⚖️ Balance mois par mois"], ["grandlivre", "📒 Grand livre"], ["exports", "📤 Exports"]];
  const selAnnee = <select value={annee} onChange={e => setAnnee(Number(e.target.value))} style={champ}>{[0, 1, 2].map(k => new Date().getFullYear() - k).map(y => <option key={y} value={y}>Exercice {y}</option>)}</select>;

  return <div>
    <Card style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
        <div>
          <BtnGhost onClick={onRetour} style={{ marginBottom: 8 }}>← Mes clients</BtnGhost>
          <div style={{ fontSize: 17, fontWeight: 700 }}>{d.acces.societe || d.acces.entreprise}</div>
          <div style={{ fontSize: 11, color: C.muted }}>{d.acces.societe ? `${d.acces.entreprise} · ` : ""}{d.nbEcritures} écriture(s) · devise {dev} · plan {d.plan} · clôture le {dateFr(d.avancement.cloture)}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
          <StatutRobot resume={d.resume} />
          <div style={{ fontSize: 11, color: C.muted }}>{d.periodesVerrouillees.length ? `${d.periodesVerrouillees.length} mois verrouillé(s), dernier : ${nomMois(d.periodesVerrouillees[d.periodesVerrouillees.length - 1])}` : "Aucun mois verrouillé"}</div>
        </div>
      </div>
      <div style={{ marginTop: 12, background: C.blue + "14", border: `1px solid ${C.blue}44`, borderRadius: 8, padding: "8px 12px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12 }}>
        <span>{nv.depuis ? <>Depuis votre dernière revue du <b>{dateFr(nv.depuis)}</b> : </> : <>Première visite : </>}<b>{nv.nouvelles}</b> nouvelle(s) écriture(s), <b>{nv.modifiees}</b> modifiée(s), <b>{nv.contrepassations}</b> contre-passation(s){nv.moisVerrouilles.length ? `, ${nv.moisVerrouilles.length} mois verrouillé(s)` : ""}.</span>
        <BtnGhost onClick={marquerVu}>✓ Marquer le dossier comme revu</BtnGhost>
      </div>
    </Card>

    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
      {onglets.map(([id, l]) => <button key={id} onClick={() => setOnglet(id)} style={{ background: onglet === id ? C.gold : C.card, color: onglet === id ? "#000" : C.text, border: `1px solid ${onglet === id ? C.gold : C.border}`, borderRadius: 7, padding: "7px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>{l}</button>)}
    </div>

    {onglet === "controles" && <>
      {d.resume.bloquants === 0 && <Card style={{ marginBottom: 10, borderColor: C.green + "66" }}><div style={{ fontSize: 13 }}>🤖 <b>Pré-révisé par le robot</b> : aucune anomalie bloquante. {d.resume.aVerifier ? `${d.resume.aVerifier} point(s) à vérifier ci-dessous.` : "Rien à vérifier."}</div></Card>}
      {[["🔴 Anomalies bloquantes", bloquants, C.red, "Tant qu'il en reste, le dossier ne peut pas être validé."], ["🟠 À vérifier", aVerifier, C.orange, "N'empêchent pas la validation, mais méritent votre regard."]].map(([titre, liste, couleur, sous]: any) => liste.length > 0 && <Card key={titre} style={{ marginBottom: 10 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: couleur }}>{titre}</div>
        <div style={{ fontSize: 11, color: C.muted, marginBottom: 8 }}>{sous}</div>
        {liste.map((a: any) => <details key={a.code} style={{ borderTop: `1px solid ${C.border}`, padding: "8px 0" }}>
          <summary style={{ cursor: "pointer", fontSize: 13 }}><b>{a.titre}</b> <Pill color={couleur}>{a.nb}</Pill></summary>
          <div style={{ fontSize: 11, color: C.muted, margin: "6px 0" }}>{a.explication}</div>
          <table style={{ width: "100%", borderCollapse: "collapse" }}><tbody>{a.elements.map((el: any, i: number) => <tr key={i}>
            <td style={td}>{el.libelle}</td><td style={{ ...td, color: C.muted, whiteSpace: "nowrap" }}>{el.date ? dateFr(String(el.date).slice(0, 10)) : ""}</td><td style={tdN}>{el.montant != null ? m(el.montant) : ""}</td>
          </tr>)}</tbody></table>
          {a.nb > a.elements.length && <div style={{ fontSize: 11, color: C.muted }}>… et {a.nb - a.elements.length} autre(s)</div>}
        </details>)}
      </Card>)}
    </>}

    {onglet === "blocs" && <>
      <Card style={{ marginBottom: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.6 }}>
            {d.acces.mode === "equipe" ? <>Mode <b style={{ color: C.text }}>en équipe</b> : le robot pré-révise, un collaborateur <b style={{ color: C.text }}>révise</b>, l&apos;expert-comptable <b style={{ color: C.text }}>supervise</b>.</> : <>Mode <b style={{ color: C.text }}>seul</b> : le robot fait la première validation, vous faites la validation finale.</>}
            <br />Un bloc ne peut pas être validé tant qu&apos;il reste une anomalie bloquante. S&apos;il change après validation, il repasse <b style={{ color: C.red }}>À revoir</b> et les comptes touchés sont en rouge.
          </div>
          {selAnnee}
        </div>
        {d.resumeCycles && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
          <Pill color={C.gold}>✅ {d.resumeCycles.supervises} supervisé(s)</Pill>
          {d.acces.mode === "equipe" && <Pill color={C.blue}>👤 {d.resumeCycles.revises} révisé(s)</Pill>}
          {d.resumeCycles.aRevoir > 0 && <Pill color={C.red}>⚠️ {d.resumeCycles.aRevoir} à revoir</Pill>}
          {d.resumeCycles.bloques > 0 && <Pill color={C.red}>🔴 {d.resumeCycles.bloques} bloqué(s)</Pill>}
          <Pill color={C.muted}>{d.resumeCycles.total} bloc(s)</Pill>
        </div>}
      </Card>
      {!d.cycles?.length && <Card><div style={{ fontSize: 12, color: C.muted }}>Aucune écriture en {annee}.</div></Card>}
      {(d.cycles || []).map((c: any) => { const [lib, coul] = STATUT_BLOC[c.statut] || [c.statut, C.muted]; return <Card key={c.id} style={{ marginBottom: 10, borderColor: c.statut === "a_revoir" ? C.red + "88" : C.border }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{c.nom} <Pill color={coul}>{lib}</Pill></div>
            <div style={{ fontSize: 11, color: C.muted, marginTop: 4 }}>
              {c.validation?.revise_par && <>Révisé par {c.validation.revise_par}{c.validation.revise_le ? ` le ${dateFr(c.validation.revise_le)}` : ""}. </>}
              {c.validation?.supervise_par && <>Supervisé par {c.validation.supervise_par}{c.validation.supervise_le ? ` le ${dateFr(c.validation.supervise_le)}` : ""}.</>}
              {!c.validation && (c.bloque ? (c.bloquantsGlobaux ? "Anomalie bloquante sur tout le dossier : voir l'onglet Contrôles." : "Corrigez d'abord les anomalies bloquantes de ce bloc.") : "Le robot n'a trouvé aucune anomalie bloquante : prêt à valider.")}
              {c.anomalies.aVerifier > 0 && <> · {c.anomalies.aVerifier} point(s) à vérifier</>}
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {c.peutReviser && <Btn color={C.blue} disabled={!!actionBloc} onClick={() => actionSurBloc(c.id, { action: "valider_cycle", niveau: "revision" }, "✅ Bloc marqué comme révisé")}>👤 Marquer comme révisé</Btn>}
            {c.peutSuperviser && <Btn disabled={!!actionBloc} onClick={() => actionSurBloc(c.id, { action: "valider_cycle", niveau: "supervision" }, d.acces.mode === "equipe" ? "✅ Bloc supervisé" : "✅ Bloc validé")}>{d.acces.mode === "equipe" ? "✅ Superviser" : "✅ Valider le bloc"}</Btn>}
            {c.peutAnnuler && <BtnGhost disabled={!!actionBloc} onClick={() => { if (window.confirm(`Annuler la validation du bloc « ${c.nom} » ?`)) actionSurBloc(c.id, { action: "annuler_validation" }, "Validation annulée"); }}>Annuler la validation</BtnGhost>}
          </div>
        </div>
        {c.statut === "a_revoir" && c.ecrituresModifiees?.length > 0 && <div style={{ marginTop: 10, border: `1px solid ${C.red}55`, borderRadius: 8, padding: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.red, marginBottom: 6 }}>Écritures ajoutées ou modifiées depuis la validation</div>
          <table style={{ width: "100%", borderCollapse: "collapse" }}><tbody>{c.ecrituresModifiees.map((e: any) => <tr key={e.id}>
            <td style={{ ...td, whiteSpace: "nowrap" }}>{dateFr(e.date)}</td><td style={td}>{e.journal}</td><td style={td}>{e.libelle}{e.statut !== "active" && <> <Pill color={C.muted}>{e.statut === "remplacee" ? "remplacée" : "annulée"}</Pill></>}</td><td style={tdN}>{m(e.montant)}</td>
          </tr>)}</tbody></table>
        </div>}
        <details style={{ marginTop: 10 }} open={c.statut === "a_revoir"}>
          <summary style={{ cursor: "pointer", fontSize: 12, color: C.gold }}>Comptes du bloc ({c.comptes.length}){c.anomalies.liste.length ? ` et ${c.anomalies.liste.length} point(s) du robot` : ""}</summary>
          <div style={{ overflowX: "auto", marginTop: 6 }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={th}>Compte</th><th style={th}>Libellé</th><th style={{ ...th, textAlign: "right" }}>Solde {annee}</th><th style={{ ...th, textAlign: "right" }}>Solde {annee - 1}</th><th style={{ ...th, textAlign: "right" }}>Variation</th></tr></thead>
            <tbody>{c.comptes.map((l: any) => <tr key={l.compte} style={l.modifie ? { color: C.red } : {}}>
              <td style={td}><button onClick={() => { setCompteGL(l.compte); setOnglet("grandlivre"); }} style={{ background: "none", border: "none", color: l.modifie ? C.red : C.gold, cursor: "pointer", padding: 0, fontFamily: "inherit", fontSize: 12 }}>{l.compte}</button>{l.modifie && " ●"}</td>
              <td style={td}>{l.libelle}</td><td style={tdN}>{m(l.solde)}</td><td style={{ ...tdN, color: l.modifie ? C.red : C.muted }}>{m(l.soldeN1)}</td><td style={tdN}>{m(l.variation)}</td>
            </tr>)}</tbody>
          </table></div>
          {c.comptesModifies?.length > 0 && <div style={{ fontSize: 11, color: C.red, marginTop: 4 }}>● Compte dont le solde a changé depuis la validation.</div>}
          {c.anomalies.liste.length > 0 && <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 8 }}><tbody>{c.anomalies.liste.map((x: any, i: number) => <tr key={i}>
            <td style={td}><Pill color={x.niveau === "bloquant" ? C.red : C.orange}>{x.niveau === "bloquant" ? "Bloquant" : "À vérifier"}</Pill></td><td style={td}><b>{x.titre}</b> : {x.element.libelle}</td><td style={tdN}>{x.element.montant != null ? m(x.element.montant) : ""}</td>
          </tr>)}</tbody></table>}
        </details>
      </Card>; })}
    </>}

    {onglet === "mois" && <Card>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, color: C.muted }}>Mois</span>
        <input type="month" value={periode} onChange={e => setPeriode(e.target.value)} style={champ} />
        <span style={{ fontSize: 11, color: C.muted }}>Revue guidée en 5 étapes, préparée par le robot. Facultative : la validation obligatoire reste celle du bilan.</span>
      </div>
      {!revueMois ? <div style={{ fontSize: 12, color: C.muted }}>Le robot prépare la revue…</div> : revueMois.error ? <div style={{ fontSize: 12, color: C.red }}>{revueMois.error}</div> :
        (revueMois.etapes || []).map((et: any, i: number) => <div key={et.id} style={{ display: "flex", gap: 12, borderTop: i ? `1px solid ${C.border}` : "none", padding: "12px 0" }}>
          <div style={{ width: 28, height: 28, borderRadius: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 13, background: (et.ok ? C.green : C.orange) + "22", color: et.ok ? C.green : C.orange }}>{i + 1}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>{et.titre} {et.ok ? <Pill color={C.green}>✅ OK</Pill> : <Pill color={C.orange}>À regarder</Pill>}</div>
            <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>{et.detail}</div>
            {et.id === "banque" && <div style={{ fontSize: 12, marginTop: 4 }}>Encaissé : <b style={{ color: C.green }}>{m(et.entrees)}</b> · Payé : <b style={{ color: C.red }}>{m(et.sorties)}</b></div>}
            {et.id === "a_jour" && revueMois.nbEcritures > 0 && <BtnGhost onClick={() => setOnglet("journal")} style={{ marginTop: 6 }}>Voir le journal du mois</BtnGhost>}
            {et.anomalies?.length > 0 && <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6 }}><tbody>{et.anomalies.flatMap((a: any) => a.elements.map((el: any, k: number) => <tr key={a.code + k}>
              <td style={td}><Pill color={a.niveau === "bloquant" ? C.red : C.orange}>{a.titre}</Pill></td><td style={td}>{el.libelle}</td><td style={tdN}>{el.montant != null ? m(el.montant) : ""}</td>
            </tr>))}</tbody></table>}
            {et.variations?.length > 0 && <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6 }}>
              <thead><tr><th style={th}>Compte</th><th style={th}>Libellé</th><th style={{ ...th, textAlign: "right" }}>Ce mois</th><th style={{ ...th, textAlign: "right" }}>Moyenne 3 mois</th></tr></thead>
              <tbody>{et.variations.map((v: any) => <tr key={v.compte}><td style={td}>{v.compte}</td><td style={td}>{v.libelle}</td><td style={{ ...tdN, color: C.orange }}>{m(v.mois)}</td><td style={tdN}>{m(v.moyenne)}</td></tr>)}</tbody>
            </table>}
            {et.sens?.length > 0 && <div style={{ fontSize: 11, color: C.orange, marginTop: 4 }}>Sens inhabituel : {et.sens.map((x: any) => x.libelle).join(" · ")}</div>}
          </div>
        </div>)}
    </Card>}

    {onglet === "nouveautes" && <Card>
      {nv.moisVerrouilles.length > 0 && <div style={{ fontSize: 12, marginBottom: 10 }}>🔒 Mois verrouillé(s) depuis : {nv.moisVerrouilles.map(nomMois).join(", ")}</div>}
      {nv.elements.length === 0 ? <div style={{ fontSize: 12, color: C.muted }}>Rien de neuf depuis votre dernière revue.</div> :
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={th}>Quoi</th><th style={th}>Date</th><th style={th}>Journal</th><th style={th}>Libellé</th><th style={{ ...th, textAlign: "right" }}>Montant</th></tr></thead>
          <tbody>{nv.elements.map((x: any) => <tr key={x.id}>
            <td style={td}>{x.type === "nouvelle" ? <Pill color={C.blue}>Nouvelle</Pill> : x.type === "modifiee" ? <Pill color={C.orange}>Modifiée</Pill> : <Pill color={C.purple}>Contre-passation</Pill>}</td>
            <td style={td}>{dateFr(x.date)}</td><td style={td}>{x.journal}</td><td style={td}>{x.libelle}</td><td style={tdN}>{m(x.montant)}</td>
          </tr>)}</tbody>
        </table>}
      {nv.nb > nv.elements.length && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>Les 200 plus récentes sont affichées sur {nv.nb}.</div>}
    </Card>}

    {onglet === "journal" && <Card>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>
        <span style={{ fontSize: 12, color: C.muted }}>Mois</span>
        <input type="month" value={periode} onChange={e => setPeriode(e.target.value)} style={champ} />
        {d.periodesVerrouillees.includes(periode) ? <Pill color={C.green}>🔒 Verrouillé</Pill> : <Pill color={C.orange}>Ouvert (peut encore changer)</Pill>}
      </div>
      {ecritures === null ? <div style={{ fontSize: 12, color: C.muted }}>Chargement…</div> : ecritures.length === 0 ? <div style={{ fontSize: 12, color: C.muted }}>Aucune écriture en {nomMois(periode)}.</div> :
        <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={th}>N°</th><th style={th}>Date</th><th style={th}>Jnl</th><th style={th}>Pièce</th><th style={th}>Compte</th><th style={th}>Libellé</th><th style={{ ...th, textAlign: "right" }}>Débit</th><th style={{ ...th, textAlign: "right" }}>Crédit</th></tr></thead>
          <tbody>{ecritures.map((e: any) => [...(e.lignes_ecriture || [])].sort((a: any, b: any) => a.ordre - b.ordre).map((l: any, i: number) => <tr key={l.id} style={i === 0 ? { borderTop: `2px solid ${C.border}` } : {}}>
            <td style={{ ...td, whiteSpace: "nowrap", color: e.numero ? C.text : C.muted }}>{i === 0 ? (e.numero || "provisoire") : ""}</td>
            <td style={{ ...td, whiteSpace: "nowrap" }}>{i === 0 ? dateFr(e.date_ecriture) : ""}</td>
            <td style={td}>{i === 0 ? e.journal : ""}</td>
            <td style={td}>{i === 0 && <>{e.piece_ref}{["facture", "reglement", "note"].includes(e.source_type) && <button onClick={() => ouvrirPiece(e.id)} title="Voir la pièce" style={{ marginLeft: 6, background: "none", border: "none", cursor: "pointer", color: C.gold, fontSize: 12 }}>📎</button>}</>}</td>
            <td style={{ ...td, whiteSpace: "nowrap" }}>{l.compte}{l.compte_aux ? <span style={{ color: C.muted }}> {l.compte_aux}</span> : null}</td>
            <td style={td}>{i === 0 ? <>{e.libelle}{e.statut !== "active" && <> <Pill color={C.muted}>{e.statut === "remplacee" ? "remplacée" : "annulée"}</Pill></>}{e.source_type === "contrepassation" && <> <Pill color={C.purple}>contre-passation</Pill></>}</> : <span style={{ color: C.muted }}>{l.lib_aux || l.lib_compte}</span>}</td>
            <td style={tdN}>{Number(l.debit) ? m(l.debit) : ""}</td><td style={tdN}>{Number(l.credit) ? m(l.credit) : ""}</td>
          </tr>))}</tbody>
        </table></div>}
    </Card>}

    {onglet === "balance" && <Card>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>{selAnnee}<span style={{ fontSize: 11, color: C.muted }}>Mouvements du mois (débit − crédit). Report : solde des comptes de bilan (classes 1 à 5) au début de l&apos;exercice.</span></div>
      {!balance ? <div style={{ fontSize: 12, color: C.muted }}>Chargement…</div> : !balance.lignes?.length ? <div style={{ fontSize: 12, color: C.muted }}>Aucune écriture en {annee}.</div> :
        <div style={{ overflowX: "auto" }}><table style={{ borderCollapse: "collapse", minWidth: "100%" }}>
          <thead><tr><th style={th}>Compte</th><th style={th}>Libellé</th><th style={{ ...th, textAlign: "right" }}>Report</th>{MOIS.map(x => <th key={x} style={{ ...th, textAlign: "right" }}>{x}</th>)}<th style={{ ...th, textAlign: "right" }}>Débit</th><th style={{ ...th, textAlign: "right" }}>Crédit</th><th style={{ ...th, textAlign: "right" }}>Solde</th></tr></thead>
          <tbody>{balance.lignes.map((l: any) => <tr key={l.compte}>
            <td style={td}><button onClick={() => { setCompteGL(l.compte); setOnglet("grandlivre"); }} style={{ background: "none", border: "none", color: C.gold, cursor: "pointer", padding: 0, fontFamily: "inherit", fontSize: 12 }}>{l.compte}</button></td>
            <td style={{ ...td, whiteSpace: "nowrap" }}>{l.libelle}</td><td style={tdN}>{l.report ? m(l.report) : ""}</td>
            {l.mois.map((v: number, i: number) => <td key={i} style={{ ...tdN, color: v ? C.text : C.muted }}>{v ? m(v) : "·"}</td>)}
            <td style={tdN}>{m(l.debit)}</td><td style={tdN}>{m(l.credit)}</td><td style={{ ...tdN, fontWeight: 700 }}>{m(l.solde)}</td>
          </tr>)}
            <tr><td style={{ ...td, fontWeight: 700 }} colSpan={3}>Total</td>{balance.totaux.mois.map((v: number, i: number) => <td key={i} style={{ ...tdN, fontWeight: 700, color: Math.abs(v) >= 0.01 ? C.red : C.green }}>{Math.abs(v) >= 0.01 ? m(v) : "0"}</td>)}<td style={{ ...tdN, fontWeight: 700 }}>{m(balance.totaux.debit)}</td><td style={{ ...tdN, fontWeight: 700 }}>{m(balance.totaux.credit)}</td><td style={tdN}></td></tr>
          </tbody>
        </table></div>}
    </Card>}

    {onglet === "grandlivre" && <Card>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10, flexWrap: "wrap" }}>{selAnnee}
        <span style={{ fontSize: 12, color: C.muted }}>Compte</span>
        <input value={compteGL} onChange={e => setCompteGL(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="Tous les comptes" style={{ ...champ, width: 140 }} />
        {compteGL && <BtnGhost onClick={() => setCompteGL("")}>Tous</BtnGhost>}
      </div>
      {comptes === null ? <div style={{ fontSize: 12, color: C.muted }}>Chargement…</div> : comptes.length === 0 ? <div style={{ fontSize: 12, color: C.muted }}>Aucun mouvement.</div> : comptes.map((g: any) => <div key={g.compte} style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: C.gold, marginBottom: 4 }}>{g.compte} — {g.libelle}</div>
        <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={th}>Date</th><th style={th}>Jnl</th><th style={th}>N°</th><th style={th}>Pièce</th><th style={th}>Libellé</th><th style={th}>Tiers</th><th style={{ ...th, textAlign: "right" }}>Débit</th><th style={{ ...th, textAlign: "right" }}>Crédit</th><th style={{ ...th, textAlign: "right" }}>Solde</th></tr></thead>
          <tbody>
            {g.report !== 0 && <tr><td style={td} colSpan={8}><i>Report au 1er janvier</i></td><td style={tdN}>{m(g.report)}</td></tr>}
            {g.lignes.map((l: any, i: number) => <tr key={i}><td style={{ ...td, whiteSpace: "nowrap" }}>{dateFr(l.date)}</td><td style={td}>{l.journal}</td><td style={{ ...td, color: l.numero ? C.text : C.muted, whiteSpace: "nowrap" }}>{l.numero || "prov."}</td><td style={td}>{l.piece}</td><td style={td}>{l.libelle}</td><td style={{ ...td, color: C.muted }}>{l.aux}</td><td style={tdN}>{l.debit ? m(l.debit) : ""}</td><td style={tdN}>{l.credit ? m(l.credit) : ""}</td><td style={tdN}>{m(l.solde)}</td></tr>)}
            <tr><td style={{ ...td, fontWeight: 700 }} colSpan={6}>Total {g.compte}</td><td style={{ ...tdN, fontWeight: 700 }}>{m(g.debit)}</td><td style={{ ...tdN, fontWeight: 700 }}>{m(g.credit)}</td><td style={{ ...tdN, fontWeight: 700 }}>{m(g.solde)}</td></tr>
          </tbody>
        </table></div>
      </div>)}
    </Card>}

    {onglet === "exports" && <Card>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 14 }}>{selAnnee}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 10 }}>
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.gold }}>{d.plan === "PCG" ? "FEC" : `Journal ${d.plan}`} (.txt)</div>
          <div style={{ fontSize: 11, color: C.muted, margin: "4px 0 10px" }}>Tiré de la comptabilité enregistrée : numéros définitifs pour les mois verrouillés.</div>
          <Btn onClick={() => telecharger("fec")} disabled={!!telechargement}>{telechargement === "fec" ? "Préparation…" : "Télécharger"}</Btn>
        </div>
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.gold }}>FEC + justificatifs (.zip)</div>
          <div style={{ fontSize: 11, color: C.muted, margin: "4px 0 10px" }}>Le FEC, les factures en PDF, les justificatifs des notes de frais et un index qui relie chaque écriture à sa pièce.</div>
          <Btn onClick={() => telecharger("fec_zip")} disabled={!!telechargement}>{telechargement === "fec_zip" ? "Préparation…" : "Télécharger"}</Btn>
        </div>
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.gold }}>Dossier de révision (PDF)</div>
          <div style={{ fontSize: 11, color: C.muted, margin: "4px 0 10px" }}>Synthèse, blocs avec qui les a validés et quand, contrôles du robot, balance et index des pièces avec un lien vers chacune.</div>
          <Btn onClick={() => telecharger("pdf")} disabled={!!telechargement}>{telechargement === "pdf" ? "Préparation…" : "Télécharger"}</Btn>
        </div>
      </div>
    </Card>}
  </div>;
}
