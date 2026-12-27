"use client";
// Onglet « Bilan d'ouverture » (etape 3e) : la compta commence dans Xyra a une date choisie, avec les
// soldes du dernier bilan de l'ancien comptable. Xyra en fait l'ecriture d'a-nouveaux (journal AN) et
// ajoute seul les biens du registre des immobilisations. Le meme ecran sert au cabinet (validation).
import { useState, useEffect, useRef, type CSSProperties } from "react";
import { C, fmt, Card, STitle, Pill } from "../lib/ui";

type Ligne = { compte: string; libelle: string; aux: string; lib_aux: string; debit: string; credit: string };
type Donnees = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** D'ou viennent les donnees : l'entreprise (api/ouverture) ou son cabinet (api/cabinet). */
export type SourceOuverture = { lire: () => Promise<Response>; agir: (corps: Record<string, unknown>) => Promise<Response> };

export function sourceEntreprise(companyId: string | null | undefined): SourceOuverture {
  return {
    lire: () => fetch(`/api/ouverture${companyId ? `?company_id=${companyId}` : ""}`),
    agir: (corps) => fetch("/api/ouverture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...corps, company_id: companyId || null }) }),
  };
}
export function sourceCabinet(accesId: string): SourceOuverture {
  return {
    lire: () => fetch(`/api/cabinet?action=ouverture&acces=${accesId}`),
    agir: ({ action, ...corps }) => fetch("/api/cabinet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...corps, action: "ouverture", op: action, acces_id: accesId }) }),
  };
}

const vide = (): Ligne => ({ compte: "", libelle: "", aux: "", lib_aux: "", debit: "", credit: "" });
const nombre = (s: unknown) => { const x = Number(String(s ?? "").replace(",", ".").replace(/\s/g, "")); return isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round(v * 100) / 100;
const dateFr = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("fr-FR") : "—");
function btn(bg: string, color: string): CSSProperties {
  return { background: bg, color, border: `1px solid ${bg === "transparent" ? C.border : bg}`, borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" };
}
const champ: CSSProperties = { background: C.card2, border: `1px solid ${C.border}`, borderRadius: 6, color: C.text, padding: "6px 8px", fontSize: 12, fontFamily: "inherit", width: "100%", boxSizing: "border-box" };

export function TabOuverture({ showToast, source, onChange, cle }: { showToast: (m: string) => void; source: SourceOuverture; onChange?: () => void; cle: string }) {
  const [d, setD] = useState<Donnees | null>(null);
  const [debut, setDebut] = useState("");
  const [lignes, setLignes] = useState<Ligne[]>([vide()]);
  const [modifie, setModifie] = useState(false);
  const [envoi, setEnvoi] = useState(false);
  const pour = useRef(cle);

  const charger = async () => {
    const moi = cle;
    try {
      const r = await source.lire();
      const x = await r.json().catch(() => ({}));
      if (pour.current !== moi) return;
      if (!r.ok) { setD({ erreur: x.error || "Lecture impossible" }); return; }
      setD(x);
      setDebut(String(x.ouverture?.date_debut || "").slice(0, 7));
      const ls = (x.ouverture?.lignes || []).map((l: Donnees) => ({ compte: String(l.compte || ""), libelle: String(l.libelle || ""), aux: String(l.aux || ""), lib_aux: String(l.lib_aux || ""), debit: l.debit ? String(l.debit) : "", credit: l.credit ? String(l.credit) : "" }));
      setLignes(ls.length ? ls : [vide()]);
      setModifie(false);
    } catch { if (pour.current === moi) setD({ erreur: "Lecture impossible" }); }
  };
  useEffect(() => { pour.current = cle; charger(); }, [cle]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

  if (!d) return <Card><div style={{ fontSize: 12, color: C.muted }}>Chargement du bilan d’ouverture…</div></Card>;
  if (d.erreur) return <Card><div style={{ fontSize: 12, color: C.red }}>⚠️ {d.erreur}</div></Card>;
  const devise = String(d.devise || "EUR");
  if (d.base_a_jour === false) return <Card><STitle>🏁 Bilan d’ouverture</STitle><div style={{ fontSize: 12, color: C.muted }}>La base de données doit être mise à jour (script SQL « bilan d’ouverture ») avant de saisir le bilan d’ouverture.</div></Card>;

  const auto = ((d.etat?.lignes || []) as Donnees[]).filter(l => l.auto);
  const saisies = lignes.filter(l => l.compte || nombre(l.debit) || nombre(l.credit));
  const totalD = r2(saisies.reduce((s, l) => s + nombre(l.debit), 0) + auto.reduce((s, l) => s + Number(l.debit || 0), 0));
  const totalC = r2(saisies.reduce((s, l) => s + nombre(l.credit), 0) + auto.reduce((s, l) => s + Number(l.credit || 0), 0));
  const ecart = r2(totalD - totalC);
  const peutModifier = !!d.peutModifier && !d.fige;
  const ouv = d.ouverture;
  const set = (i: number, k: keyof Ligne, v: string) => { setLignes(ls => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l))); setModifie(true); };

  const agir = async (action: string, extra: Record<string, unknown> = {}, message = "✅ Enregistré") => {
    if (envoi) return;
    setEnvoi(true);
    try {
      const r = await source.agir({ action, ...extra });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) showToast(`⚠️ ${x.error || "Action impossible"}`);
      else { showToast(message); await charger(); onChange?.(); }
    } catch { showToast("⚠️ Action impossible"); }
    setEnvoi(false);
  };
  const enregistrer = () => {
    if (!/^\d{4}-\d{2}$/.test(debut)) return showToast("⚠️ Choisissez le mois de début de la compta dans Xyra");
    agir("enregistrer", { date_debut: `${debut}-01`, lignes: saisies }, Math.abs(ecart) < 0.01 ? "✅ Bilan d’ouverture enregistré et passé en comptabilité" : "💾 Enregistré — il reste un écart : il passera en comptabilité une fois équilibré");
  };

  return <div style={{ display: "grid", gap: 12 }}>
    <Card>
      <STitle>🏁 Bilan d’ouverture</STitle>
      <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.6, marginBottom: 12 }}>
        Vous arrivez d’un autre comptable ? Xyra ne recalcule pas votre passé : choisissez le <b>mois où la compta commence dans Xyra</b> (en général le début de votre exercice) et recopiez les soldes du <b>dernier bilan</b> de l’ancien comptable.
        Les documents d’avant cette date ne passent plus en comptabilité (leurs soldes sont dans ce bilan), et vos biens déjà achetés s’ajoutent seuls avec ce qu’ils ont déjà été amortis.
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
        <span style={{ fontSize: 12, color: C.text }}>La compta commence dans Xyra le 1er</span>
        <input type="month" value={debut} disabled={!peutModifier} onChange={e => { setDebut(e.target.value); setModifie(true); }} data-testid="ouverture-debut" style={{ ...champ, width: 170 }} />
        {ouv && (ouv.valide_le ? <Pill color={C.green}>✓ Validé par {ouv.valide_par_email || "le cabinet"} le {dateFr(ouv.valide_le)}</Pill> : <Pill color={C.orange || C.gold}>À valider par le cabinet</Pill>)}
        {d.fige && <Pill color={C.muted}>🔒 Mois de début verrouillé : plus modifiable</Pill>}
      </div>
      {d.dernier_verrou && !ouv && <div style={{ fontSize: 11, color: C.muted }}>Des mois sont déjà verrouillés dans Xyra jusqu’à {d.dernier_verrou} : la date de début doit venir après.</div>}
    </Card>

    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
        <STitle>Soldes repris du dernier bilan</STitle>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Pill color={C.muted}>Débit {fmt(totalD, devise)}</Pill>
          <Pill color={C.muted}>Crédit {fmt(totalC, devise)}</Pill>
          <span data-testid="ouverture-ecart">{totalD === 0 && totalC === 0 ? <Pill color={C.muted}>Rien de saisi</Pill> : <Pill color={Math.abs(ecart) < 0.01 ? C.green : C.red}>{Math.abs(ecart) < 0.01 ? "✓ Équilibré" : `Écart ${fmt(ecart, devise)}`}</Pill>}</span>
        </div>
      </div>
      <datalist id="comptes-ouverture">{(d.comptes || []).map((c: Donnees) => <option key={c.compte} value={c.compte}>{c.libelle}</option>)}</datalist>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead><tr>{["Compte", "Libellé", "Tiers (facultatif)", `Débit (${devise})`, `Crédit (${devise})`, ""].map(h => <th key={h} style={{ textAlign: "left", fontSize: 10, color: C.muted, padding: "4px 6px", fontWeight: 600 }}>{h}</th>)}</tr></thead>
          <tbody>
            {lignes.map((l, i) => <tr key={i}>
              <td style={{ padding: 3, width: 110 }}><input list="comptes-ouverture" value={l.compte} disabled={!peutModifier} placeholder="512000" data-testid={`ouv-compte-${i}`}
                onChange={e => { const v = e.target.value; const p = (d.comptes || []).find((c: Donnees) => c.compte === v); setLignes(ls => ls.map((x, j) => (j === i ? { ...x, compte: v, libelle: x.libelle || p?.libelle || "" } : x))); setModifie(true); }} style={champ} /></td>
              <td style={{ padding: 3 }}><input value={l.libelle} disabled={!peutModifier} onChange={e => set(i, "libelle", e.target.value)} placeholder="Ex. Banque, Capital…" style={champ} /></td>
              <td style={{ padding: 3, width: 150 }}><input value={l.lib_aux} disabled={!peutModifier} onChange={e => { set(i, "lib_aux", e.target.value); set(i, "aux", e.target.value.normalize("NFD").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12)); }} placeholder="Client ou fournisseur" style={champ} /></td>
              <td style={{ padding: 3, width: 120 }}><input inputMode="decimal" value={l.debit} disabled={!peutModifier} data-testid={`ouv-debit-${i}`} onChange={e => set(i, "debit", e.target.value)} style={{ ...champ, textAlign: "right" }} /></td>
              <td style={{ padding: 3, width: 120 }}><input inputMode="decimal" value={l.credit} disabled={!peutModifier} data-testid={`ouv-credit-${i}`} onChange={e => set(i, "credit", e.target.value)} style={{ ...champ, textAlign: "right" }} /></td>
              <td style={{ padding: 3, width: 30 }}>{peutModifier && <button onClick={() => { setLignes(ls => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [vide()])); setModifie(true); }} title="Retirer la ligne" style={{ ...btn("transparent", C.red), padding: "4px 8px" }}>✕</button>}</td>
            </tr>)}
            {auto.map((l, i) => <tr key={`a${i}`} style={{ color: C.muted }}>
              <td style={{ padding: "6px 9px" }}>{l.compte}</td>
              <td style={{ padding: "6px 9px" }} colSpan={2}>{l.libCompte} <span style={{ fontSize: 10 }}>· ajouté par Xyra (registre des immobilisations)</span></td>
              <td style={{ padding: "6px 9px", textAlign: "right" }}>{l.debit ? fmt(l.debit, devise) : ""}</td>
              <td style={{ padding: "6px 9px", textAlign: "right" }}>{l.credit ? fmt(l.credit, devise) : ""}</td>
              <td />
            </tr>)}
          </tbody>
        </table>
      </div>
      {peutModifier && <button onClick={() => { setLignes(ls => [...ls, vide()]); setModifie(true); }} data-testid="ouv-ajouter" style={{ ...btn("transparent", C.gold), marginTop: 8 }}>+ Ajouter une ligne</button>}
      {Math.abs(ecart) >= 0.01 && <div style={{ fontSize: 11, color: C.muted, marginTop: 8 }}>L’écart correspond souvent aux capitaux propres ou au résultat de l’année d’avant (Report à nouveau, Résultat de l’exercice) : vérifiez-les dans le dernier bilan.</div>}
      {(d.etat?.comptesEnDouble || []).length > 0 && <div style={{ fontSize: 11, color: C.red, marginTop: 6 }}>⚠️ Compte{d.etat.comptesEnDouble.length > 1 ? "s" : ""} {d.etat.comptesEnDouble.join(", ")} saisi à la main alors que Xyra y met déjà vos biens : ils comptent deux fois.</div>}
      {!auto.length && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>Vos biens durables (ordinateurs, véhicules, mobilier…) ne se saisissent pas ici : ajoutez-les dans l’onglet Immobilisations, Xyra les reprend seul avec ce qu’ils ont déjà été amortis.</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        {peutModifier && <button onClick={enregistrer} disabled={envoi} data-testid="ouv-enregistrer" style={btn(C.gold, "#000")}>{envoi ? "…" : modifie || !ouv ? "💾 Enregistrer" : "💾 Enregistrer à nouveau"}</button>}
        {d.peutValider && ouv && !ouv.valide_le && <button onClick={() => agir("valider", {}, "✅ Bilan d’ouverture validé")} disabled={envoi || Math.abs(ecart) >= 0.01 || modifie} data-testid="ouv-valider" style={btn(C.green, "#000")}>✓ Valider le bilan d’ouverture</button>}
        {d.peutValider && ouv?.valide_le && <button onClick={() => agir("annuler_validation", {}, "Validation annulée")} disabled={envoi} style={btn("transparent", C.muted)}>Annuler la validation</button>}
        {peutModifier && ouv && <button onClick={() => { if (window.confirm("Supprimer le bilan d’ouverture ? Xyra recalculera toute la compta depuis le début.")) agir("supprimer", {}, "Bilan d’ouverture supprimé"); }} disabled={envoi} style={btn("transparent", C.red)}>Supprimer</button>}
        {!d.peutModifier && !d.peutValider && <span style={{ fontSize: 11, color: C.muted }}>Seul le propriétaire du compte ou un Admin peut saisir le bilan d’ouverture.</span>}
      </div>
      {ouv && modifie && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>Modifications non enregistrées{ouv.valide_le ? " — enregistrer annule la validation du cabinet" : ""}.</div>}
    </Card>
  </div>;
}

/** Bandeau « Note de santé » de la compta, sur 100, avec ce qui fait perdre des points. */
export function BandeauSante({ sante, onOnglet }: { sante: Donnees | null; onOnglet?: (o: string) => void }) {
  const [ouvert, setOuvert] = useState(false);
  if (!sante) return null;
  const couleur = sante.note >= 90 ? C.green : sante.note >= 75 ? C.gold : sante.note >= 50 ? (C.orange || C.gold) : C.red;
  const perdus = (sante.points || []).filter((p: Donnees) => p.points < p.max);
  return <div data-testid="bandeau-sante" style={{ background: C.card2, border: `1px solid ${couleur}55`, borderRadius: 10, padding: "10px 14px", marginBottom: 14 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 12, cursor: "pointer", flexWrap: "wrap" }} onClick={() => setOuvert(o => !o)}>
      <div style={{ fontSize: 22, fontWeight: 800, color: couleur, fontFamily: "Georgia,serif" }}>{sante.note}<span style={{ fontSize: 12, color: C.muted }}>/100</span></div>
      <div style={{ flex: 1, minWidth: 180 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.text }}>Santé de la compta : {sante.libelle}</div>
        <div style={{ fontSize: 11, color: C.muted }}>{perdus.length ? `${perdus.length} point${perdus.length > 1 ? "s" : ""} à améliorer — cliquez pour voir quoi faire` : "Tout est en ordre."}</div>
      </div>
      <span style={{ fontSize: 11, color: C.muted }}>{ouvert ? "▲" : "▼"}</span>
    </div>
    {ouvert && <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
      {(sante.points || []).map((p: Donnees) => <div key={p.id} style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 12 }}>
        <span style={{ minWidth: 52, fontWeight: 700, color: p.points === p.max ? C.green : p.points === 0 ? C.red : C.gold }}>{p.points}/{p.max}</span>
        <span style={{ flex: 1 }}><b style={{ color: C.text }}>{p.titre}</b> <span style={{ color: C.muted }}>— {p.detail}</span>{p.action && <div style={{ color: C.text, fontSize: 11, marginTop: 2 }}>👉 {p.action}{p.onglet && onOnglet && <> <a onClick={e => { e.stopPropagation(); onOnglet(p.onglet); }} style={{ color: C.gold, cursor: "pointer", textDecoration: "underline" }}>Y aller</a></>}</div>}</span>
      </div>)}
    </div>}
  </div>;
}
