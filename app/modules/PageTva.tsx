"use client";
// Declarations de TVA pre-remplies et calendrier fiscal (etape 4a). Le meme ecran sert a l'entreprise
// (api/tva) et a son cabinet (api/cabinet, qui valide). Xyra prepare : la declaration se recopie sur
// impots.gouv, puis on la marque deposee (Xyra passe alors l'ecriture de TVA).
import { useState, useEffect, useRef, type CSSProperties } from "react";
import { C, fmt, Card, STitle, Pill } from "../lib/ui";

type Donnees = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** D'ou viennent les donnees : l'entreprise (api/tva) ou son cabinet (api/cabinet). */
export type SourceTva = { lire: () => Promise<Response>; agir: (corps: Record<string, unknown>) => Promise<Response> };
export function sourceTvaEntreprise(companyId: string | null | undefined): SourceTva {
  return {
    lire: () => fetch(`/api/tva${companyId ? `?company_id=${companyId}` : ""}`),
    agir: (corps) => fetch("/api/tva", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...corps, company_id: companyId || null }) }),
  };
}
export function sourceTvaCabinet(accesId: string): SourceTva {
  return {
    lire: () => fetch(`/api/cabinet?action=tva&acces=${accesId}`),
    agir: ({ action, ...corps }) => fetch("/api/cabinet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...corps, action: "tva", op: action, acces_id: accesId }) }),
  };
}

const dateFr = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("fr-FR") : "—");
function btn(bg: string, color: string): CSSProperties {
  return { background: bg, color, border: `1px solid ${bg === "transparent" ? C.border : bg}`, borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" };
}
const champ: CSSProperties = { background: C.card2, border: `1px solid ${C.border}`, borderRadius: 6, color: C.text, padding: "6px 8px", fontSize: 12, fontFamily: "inherit", width: "100%", boxSizing: "border-box" };
const libelle: CSSProperties = { fontSize: 11, color: C.muted, display: "block", marginBottom: 4 };

const STATUT_PERIODE: Record<string, [string, string]> = {
  en_cours: ["En cours", C.muted], avant_suivi: ["Avant le suivi dans Xyra", C.muted], a_deposer: ["À déposer", C.orange], en_retard: ["En retard", C.red], deposee: ["Déposée", C.blue], validee: ["Validée par le cabinet", C.green],
};
const STATUT_ECHEANCE: Record<string, [string, string]> = {
  fait: ["Fait", C.green], en_retard: ["En retard", C.red], bientot: ["Bientôt", C.orange], a_venir: ["À venir", C.muted], en_cours: ["Période en cours", C.muted],
};
const CATEGORIE: Record<string, string> = { tva: "💶 TVA", is: "🏛️ Impôt sur les sociétés", cfe: "🏠 CFE", liasse: "📑 Liasse fiscale", juridique: "⚖️ Juridique" };

export function TabTva({ showToast, source, cle, vue = "tva", onChange, onOnglet }: { showToast: (m: string) => void; source: SourceTva; cle: string; vue?: "tva" | "calendrier"; onChange?: () => void; onOnglet?: (o: string) => void }) {
  const [d, setD] = useState<Donnees | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [choisie, setChoisie] = useState<string>("");
  const [reglages, setReglages] = useState<Donnees | null>(null);
  const [ouvrirReglages, setOuvrirReglages] = useState(false);
  const [aj, setAj] = useState<Donnees>({});
  const [detail, setDetail] = useState<string | null>(null);
  const pour = useRef(cle);

  const charger = async () => {
    const moi = cle;
    try {
      const r = await source.lire();
      const x = await r.json().catch(() => ({}));
      if (pour.current !== moi) return;
      if (!r.ok) { setD({ erreur: x.error || "Lecture impossible" }); return; }
      setD(x);
      setReglages({ ...x.parametres });
      setOuvrirReglages(!x.parametres?.confirme);
      const periodes: Donnees[] = x.periodes || [];
      setChoisie(c => (periodes.some(p => p.cle === c) ? c : (periodes.find(p => p.statut === "en_retard" || p.statut === "a_deposer") || periodes.find(p => p.statut !== "en_cours" && p.statut !== "avant_suivi") || periodes[0])?.cle || ""));
    } catch { if (pour.current === moi) setD({ erreur: "Lecture impossible" }); }
  };
  useEffect(() => { pour.current = cle; setD(null); charger(); }, [cle]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

  const periode: Donnees | undefined = (d?.periodes || []).find((p: Donnees) => p.cle === choisie);
  useEffect(() => {
    const a = periode?.ajustements || {};
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAj({ tva_due: a.tva_due ?? "", tva_deductible: a.tva_deductible ?? "", credit_anterieur: a.credit_anterieur ?? "", montant: a.montant ?? "", motif: a.motif ?? "" });
  }, [choisie, d]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!d) return <Card><div style={{ fontSize: 12, color: C.muted }}>Chargement {vue === "tva" ? "des déclarations de TVA" : "du calendrier fiscal"}…</div></Card>;
  if (d.erreur) return <Card><div style={{ fontSize: 12, color: C.red }}>{d.erreur}</div></Card>;

  const devise = d.devise || "EUR";
  const peutModifier = !!d.peutModifier, peutValider = !!d.peutValider;
  const agir = async (corps: Record<string, unknown>, ok: string) => {
    setEnvoi(true);
    try {
      const r = await source.agir(corps);
      const x = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(`⚠️ ${x.error || "Action impossible"}`); return null; }
      showToast(ok);
      await charger();
      onChange?.();
      return x;
    } catch { showToast("⚠️ Action impossible"); return null; } finally { setEnvoi(false); }
  };

  const baseAJour = d.base_a_jour !== false;
  const bandeauBase = !baseAJour && <div style={{ background: `${C.orange}15`, border: `1px solid ${C.orange}44`, borderRadius: 8, padding: 10, fontSize: 12, marginBottom: 12 }}>⚙️ La base de données doit être mise à jour (script SQL « TVA et calendrier fiscal ») : les montants sont calculés, mais rien ne peut encore être enregistré.</div>;

  const blocReglages = (
    <Card style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <STitle>⚙️ Réglages fiscaux</STitle>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {d.parametres?.confirme ? <Pill color={C.green}>Confirmés</Pill> : <Pill color={C.orange}>À confirmer</Pill>}
          {!ouvrirReglages && <button style={btn("transparent", C.text)} onClick={() => setOuvrirReglages(true)}>Modifier</button>}
        </div>
      </div>
      {!ouvrirReglages && <div style={{ fontSize: 12, color: C.muted }}>{(d.regimes || []).find((r: Donnees) => r.id === d.parametres?.regime_tva)?.libelle} · TVA des ventes {d.parametres?.exigibilite === "debits" ? "à la facture (débits)" : "à l’encaissement"} · {d.parametres?.impot === "ir" ? "impôt sur le revenu" : "impôt sur les sociétés"} · date limite le {d.parametres?.jour_limite} du mois · clôture au {String(d.date_cloture || "12-31").split("-").reverse().join("/")}</div>}
      {ouvrirReglages && reglages && <div>
        {!d.parametres?.confirme && <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>Xyra propose une déclaration chaque mois, sur les encaissements. Vérifie sur ton espace professionnel impots.gouv (rubrique « Mes services » › « Consulter » ) puis confirme : les dates et les montants en dépendent.</div>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 10 }}>
          <div><label style={libelle}>Régime de TVA</label>
            <select data-testid="tva-regime" style={champ} disabled={!peutModifier} value={reglages.regime_tva} onChange={e => setReglages({ ...reglages, regime_tva: e.target.value })}>
              {(d.regimes || []).map((r: Donnees) => <option key={r.id} value={r.id}>{r.libelle}</option>)}
            </select>
            <div style={{ fontSize: 10, color: C.muted, marginTop: 4 }}>{(d.regimes || []).find((r: Donnees) => r.id === reglages.regime_tva)?.detail}</div>
          </div>
          <div><label style={libelle}>TVA des ventes due…</label>
            <select data-testid="tva-exigibilite" style={champ} disabled={!peutModifier} value={reglages.exigibilite} onChange={e => setReglages({ ...reglages, exigibilite: e.target.value })}>
              <option value="encaissements">À l’encaissement (prestations de services, cas courant)</option>
              <option value="debits">À la facture (ventes de biens, ou option sur les débits)</option>
            </select>
          </div>
          <div><label style={libelle}>Impôt sur le bénéfice</label>
            <select data-testid="tva-impot" style={champ} disabled={!peutModifier} value={reglages.impot} onChange={e => setReglages({ ...reglages, impot: e.target.value })}>
              <option value="is">Impôt sur les sociétés (IS)</option>
              <option value="ir">Impôt sur le revenu (IR)</option>
            </select>
          </div>
          <div><label style={libelle}>Date limite de la CA3 (jour du mois)</label>
            <input data-testid="tva-jour" type="number" min={1} max={31} style={champ} disabled={!peutModifier} value={reglages.jour_limite} onChange={e => setReglages({ ...reglages, jour_limite: e.target.value })} />
            <div style={{ fontSize: 10, color: C.muted, marginTop: 4 }}>Entre le 15 et le 24 selon la société : affiché dans ton espace professionnel.</div>
          </div>
        </div>
        {peutModifier && <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button data-testid="tva-enregistrer-reglages" style={btn(C.gold, "#000")} disabled={envoi || !baseAJour} onClick={async () => { if (await agir({ action: "parametres", ...reglages }, "✅ Réglages fiscaux enregistrés")) setOuvrirReglages(false); }}>{d.parametres?.confirme ? "Enregistrer" : "Confirmer ces réglages"}</button>
          {d.parametres?.confirme && <button style={btn("transparent", C.text)} onClick={() => { setReglages({ ...d.parametres }); setOuvrirReglages(false); }}>Annuler</button>}
        </div>}
      </div>}
    </Card>
  );

  if (vue === "calendrier") {
    const cal: Donnees[] = d.calendrier || [];
    const res = d.resume || {};
    return <div>
      {bandeauBase}
      {!d.parametres?.confirme && <div style={{ background: `${C.orange}15`, border: `1px solid ${C.orange}44`, borderRadius: 8, padding: 10, fontSize: 12, marginBottom: 12 }}>⚙️ Les dates de TVA dépendent de ton régime : confirme-le dans l’onglet TVA › Réglages fiscaux.{onOnglet && <button style={{ ...btn("transparent", C.text), marginLeft: 8, padding: "3px 10px" }} onClick={() => onOnglet("tva")}>Ouvrir</button>}</div>}
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <STitle>📅 Calendrier fiscal</STitle>
          <div style={{ display: "flex", gap: 6 }} data-testid="calendrier-resume">
            {res.enRetard ? <Pill color={C.red}>{res.enRetard} en retard</Pill> : null}
            {res.bientot ? <Pill color={C.orange}>{res.bientot} dans le mois</Pill> : null}
            {res.prochaine && <Pill color={C.muted}>Prochaine : {res.prochaine.libelle} le {dateFr(res.prochaine.limite)}</Pill>}
          </div>
        </div>
        <div style={{ fontSize: 11, color: C.muted, marginBottom: 10 }}>Trois mois en arrière et douze mois devant. Rappel dans la cloche et par email 7 jours avant chaque échéance{d.parametres?.confirme ? "" : " (une fois les réglages confirmés)"}. {d.france ? "" : "Pays hors France : échéances à confirmer avec ton cabinet."}</div>
        {!cal.length && <div style={{ fontSize: 12, color: C.muted, textAlign: "center", padding: 16 }}>Aucune échéance sur la période.</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {cal.map((e: Donnees) => {
            const [lib, col] = STATUT_ECHEANCE[e.statut] || [e.statut, C.muted];
            const declaration = e.categorie === "tva";
            return <div key={e.cle} data-testid={`echeance-${e.cle}`} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 10px", border: `1px solid ${C.border}`, borderRadius: 8, background: e.statut === "en_retard" ? `${C.red}0d` : "transparent", flexWrap: "wrap" }}>
              <div style={{ width: 92, fontSize: 12, fontWeight: 700 }}>{dateFr(e.limite)}</div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>{e.libelle}{e.aConfirmer && <span style={{ fontSize: 10, color: C.orange, marginLeft: 6 }}>à confirmer</span>}</div>
                <div style={{ fontSize: 10, color: C.muted }}>{CATEGORIE[e.categorie] || e.categorie}{e.detail ? ` · ${e.detail}` : ""}</div>
              </div>
              {e.montant ? <div style={{ fontSize: 12, fontWeight: 700 }}>{fmt(e.montant, devise)}</div> : null}
              <Pill color={col}>{lib}{e.statut !== "fait" && e.statut !== "en_cours" ? (e.jours < 0 ? ` (${-e.jours} j)` : e.jours <= 30 ? ` (J-${e.jours})` : "") : ""}</Pill>
              {declaration
                ? onOnglet && <button style={{ ...btn("transparent", C.text), padding: "4px 10px" }} onClick={() => { setChoisie(e.periode); onOnglet("tva"); }}>Voir</button>
                : peutModifier && baseAJour && <button data-testid={`echeance-fait-${e.cle}`} style={{ ...btn(e.statut === "fait" ? "transparent" : C.green, e.statut === "fait" ? C.muted : "#000"), padding: "4px 10px" }} disabled={envoi} onClick={() => agir({ action: "echeance", cle: e.cle, fait: e.statut !== "fait" }, e.statut === "fait" ? "Échéance rouverte" : "✅ Échéance marquée faite")}>{e.statut === "fait" ? "Rouvrir" : "✓ Fait / pas concerné"}</button>}
            </div>;
          })}
        </div>
      </Card>
    </div>;
  }

  const periodes: Donnees[] = d.periodes || [];
  const franchise = d.parametres?.regime_tva === "franchise";
  const p = periode;
  const deposee = p && (p.statut === "deposee" || p.statut === "validee");
  const calc = p?.calcul;
  return <div>
    {bandeauBase}
    {blocReglages}
    {franchise && <Card><div style={{ fontSize: 12, color: C.muted }}>Franchise en base de TVA : aucune déclaration de TVA à faire. Vérifie seulement que tes factures portent la mention « TVA non applicable, art. 293 B du CGI ».</div></Card>}
    {!franchise && <Card>
      <STitle>🧾 Déclarations de TVA</STitle>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {periodes.map((x: Donnees) => {
          const [, col] = STATUT_PERIODE[x.statut] || ["", C.muted];
          return <button key={x.cle} data-testid={`periode-${x.cle}`} onClick={() => setChoisie(x.cle)} style={{ ...btn(x.cle === choisie ? `${col}22` : "transparent", C.text), borderColor: x.cle === choisie ? col : C.border, padding: "5px 10px", fontSize: 11 }}>
            <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 4, background: col, marginRight: 6 }} />{x.libelle.replace(/^CA3 — |^CA12 — /, "")}
          </button>;
        })}
      </div>
      {!p && <div style={{ fontSize: 12, color: C.muted }}>Aucune période à déclarer (la compta commence {d.debut_compta ? `le ${dateFr(d.debut_compta)}` : "plus tard"}).</div>}
      {p && calc && <div data-testid="declaration">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{p.libelle}</div>
            <div style={{ fontSize: 11, color: C.muted }}>Du {dateFr(p.debut)} au {dateFr(p.fin)} · à déposer avant le <strong>{dateFr(p.limite)}</strong>{p.aConfirmer ? " (date à confirmer)" : ""}</div>
          </div>
          <span data-testid="declaration-statut"><Pill color={(STATUT_PERIODE[p.statut] || ["", C.muted])[1]}>{(STATUT_PERIODE[p.statut] || [p.statut])[0]}</Pill></span>
        </div>
        {p.ecart ? <div data-testid="declaration-ecart" style={{ background: `${C.red}12`, border: `1px solid ${C.red}44`, borderRadius: 8, padding: 10, fontSize: 12, marginBottom: 10 }}>⚠️ Des pièces ont changé depuis le dépôt. Aujourd’hui Xyra calcule {fmt(p.recalcul?.collectee || 0, devise)} de TVA collectée et {fmt(p.recalcul?.totalDeductible || 0, devise)} de TVA déductible. Régularise sur la prochaine déclaration (ligne saisie à la main) ou dépose une déclaration rectificative.</div> : null}
        {p.statut === "avant_suivi" && <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>Échéance passée avant que le suivi fiscal commence dans Xyra : déclarée par ton ancien comptable ou à part. Si tu l’as déposée, tu peux la marquer déposée ici pour que la compta passe l’écriture de TVA.</div>}
        {p.statut === "en_cours" && <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>Période en cours : les montants bougeront jusqu’au {dateFr(p.fin)}.</div>}
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead><tr style={{ color: C.muted, fontSize: 10, textAlign: "left" }}><th style={{ padding: 6, width: 56 }}>{d.france ? "Ligne" : ""}</th><th style={{ padding: 6 }}>Libellé</th><th style={{ padding: 6, textAlign: "right" }}>Base HT</th><th style={{ padding: 6, textAlign: "right" }}>TVA</th></tr></thead>
          <tbody>{(calc.lignes || []).map((l: Donnees, i: number) => {
            const total = /^Total|nette due|Solde|Crédit de TVA à reporter/.test(l.libelle);
            const k = `${p.cle}:${i}`;
            return [<tr key={k} data-testid={`ligne-tva-${l.code || i}`} style={{ borderTop: `1px solid ${C.border}33`, fontWeight: total ? 700 : 400, cursor: l.details?.length ? "pointer" : "default" }} onClick={() => l.details?.length && setDetail(detail === k ? null : k)}>
              <td style={{ padding: 6, color: C.gold, fontFamily: "monospace" }}>{l.code}</td>
              <td style={{ padding: 6 }}>{l.libelle}{l.details?.length ? <span style={{ color: C.muted, fontSize: 10 }}> · {l.details.length} pièce{l.details.length > 1 ? "s" : ""} {detail === k ? "▲" : "▼"}</span> : null}</td>
              <td style={{ padding: 6, textAlign: "right" }}>{l.base == null ? "" : fmt(l.base, devise)}</td>
              <td style={{ padding: 6, textAlign: "right" }}>{l.base != null && !l.taxe && !l.details?.length ? "" : fmt(l.taxe, devise)}</td>
            </tr>,
            detail === k && <tr key={`${k}-d`}><td /><td colSpan={3} style={{ padding: "0 6px 8px" }}>
              {(l.details || []).map((x: Donnees, j: number) => <div key={j} style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: C.muted, padding: "2px 0" }}><span>{dateFr(x.date)} · {x.libelle}</span><span>{fmt(x.base, devise)} HT · {fmt(x.tva, devise)} TVA</span></div>)}
            </td></tr>];
          })}</tbody>
        </table>
        <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 150, background: C.card2, borderRadius: 8, padding: 10 }}><div style={{ fontSize: 10, color: C.muted }}>À payer</div><div data-testid="tva-a-payer" style={{ fontSize: 18, fontWeight: 700, color: calc.aPayer ? C.orange : C.text }}>{fmt(calc.aPayer || 0, devise)}</div></div>
          <div style={{ flex: 1, minWidth: 150, background: C.card2, borderRadius: 8, padding: 10 }}><div style={{ fontSize: 10, color: C.muted }}>Crédit de TVA à reporter</div><div data-testid="tva-credit" style={{ fontSize: 18, fontWeight: 700, color: calc.credit ? C.green : C.text }}>{fmt(calc.credit || 0, devise)}</div></div>
        </div>

        {!deposee && peutModifier && baseAJour && <details style={{ marginTop: 12 }}>
          <summary style={{ fontSize: 12, cursor: "pointer", color: C.muted }}>✏️ Ajouter une ligne à la main (achat dans l’UE, régularisation, crédit de l’ancien comptable…)</summary>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 10, marginTop: 10 }}>
            {p.type === "acompte" ? <div><label style={libelle}>Montant de l’acompte</label><input data-testid="aj-montant" style={champ} value={aj.montant} placeholder={calc.baseAcompte == null ? "à saisir" : String(calc.aPayer)} onChange={e => setAj({ ...aj, montant: e.target.value })} /></div> : <>
              <div><label style={libelle}>Autre TVA due</label><input data-testid="aj-due" style={champ} value={aj.tva_due} onChange={e => setAj({ ...aj, tva_due: e.target.value })} /></div>
              <div><label style={libelle}>Autre TVA à déduire</label><input data-testid="aj-deductible" style={champ} value={aj.tva_deductible} onChange={e => setAj({ ...aj, tva_deductible: e.target.value })} /></div>
              <div><label style={libelle}>Crédit de la déclaration précédente</label><input data-testid="aj-credit" style={champ} value={aj.credit_anterieur} placeholder="calculé par Xyra" onChange={e => setAj({ ...aj, credit_anterieur: e.target.value })} /></div>
              <div style={{ gridColumn: "span 2" }}><label style={libelle}>Raison (obligatoire pour une TVA en plus)</label><input data-testid="aj-motif" style={champ} value={aj.motif} onChange={e => setAj({ ...aj, motif: e.target.value })} /></div>
            </>}
          </div>
          <button data-testid="aj-enregistrer" style={{ ...btn("transparent", C.text), marginTop: 10 }} disabled={envoi} onClick={() => agir({ action: "ajustements", periode: p.cle, ...aj }, "✅ Lignes enregistrées, montants recalculés")}>Enregistrer et recalculer</button>
        </details>}

        <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap", alignItems: "center" }}>
          {!deposee && peutModifier && p.statut !== "en_cours" && <button data-testid="tva-deposer" style={btn(C.gold, "#000")} disabled={envoi || !baseAJour} onClick={async () => {
            if (p.moisOuverts?.length && !window.confirm(`Les mois ${p.moisOuverts.join(", ")} ne sont pas verrouillés : une pièce peut encore changer. Marquer quand même la déclaration déposée ?`)) return;
            const x = await agir({ action: "deposer", periode: p.cle }, "✅ Déclaration marquée déposée, écriture de TVA passée");
            if (x?.mois_ouverts?.length) showToast(`Pense à verrouiller ${x.mois_ouverts.join(", ")}`);
          }}>J’ai déposé cette déclaration sur impots.gouv</button>}
          {deposee && <div style={{ fontSize: 11, color: C.muted }}>Déposée le {dateFr(p.deposee_le)}{p.deposee_par_email ? ` par ${p.deposee_par_email}` : ""}{p.valide_le ? ` · validée le ${dateFr(p.valide_le)}${p.valide_par_email ? ` par ${p.valide_par_email}` : ""}` : ""}. Le paiement est relié par la banque (Banque › Sans document › « Paiement de TVA »).</div>}
          {deposee && !p.valide_le && peutModifier && <button data-testid="tva-annuler-depot" style={btn("transparent", C.text)} disabled={envoi} onClick={() => window.confirm("Annuler le dépôt ? L’écriture de TVA sera retirée.") && agir({ action: "annuler_depot", periode: p.cle }, "Dépôt annulé")}>Annuler le dépôt</button>}
          {deposee && peutValider && !p.valide_le && <button data-testid="tva-valider" style={btn(C.green, "#000")} disabled={envoi || !!p.ecart} onClick={() => agir({ action: "valider", periode: p.cle }, "✅ Déclaration validée")}>Valider la déclaration</button>}
          {deposee && peutValider && p.valide_le && <button style={btn("transparent", C.text)} disabled={envoi} onClick={() => agir({ action: "annuler_validation", periode: p.cle }, "Validation annulée")}>Annuler la validation</button>}
        </div>
        {!deposee && p.statut !== "en_cours" && <div style={{ fontSize: 11, color: C.muted, marginTop: 8 }}>Recopie ces lignes sur impots.gouv (Espace professionnel › Déclarer › TVA), envoie et paie, puis clique sur le bouton : Xyra fige les montants et passe l’écriture (TVA collectée et déductible soldées vers la TVA à payer ou le crédit).</div>}
      </div>}
    </Card>}
  </div>;
}
