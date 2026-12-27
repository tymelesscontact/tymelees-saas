"use client";
// Onglet « Immobilisations » de la Comptabilité (etape 3d) : registre des biens durables, plan
// d'amortissement année par année, ajout d'un bien acheté avant Xyra, vente ou mise au rebut.
// Le robot passe seul les dotations chaque mois (app/lib/immobilisations.ts).
import { useState, useEffect, useRef, type CSSProperties } from "react";
import { C, fmt, Card, STitle, Pill, Inp, Sel, KPI, TH, Td } from "../lib/ui";

type Immo = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Categorie = { id: string; libelle: string; dureeMois: number; comptes: { immo: string; amort: string; dot: string; dureeMois: number } };

const dateFr = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("fr-FR") : "—");
const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const duree = (m: number) => (m % 12 === 0 ? `${m / 12} an${m > 12 ? "s" : ""}` : `${m} mois`);
const moisFr = (m?: string | null) => (m ? new Date(`${m}-01T12:00:00`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }) : "—");

function btn(bg: string, color: string): CSSProperties {
  return { background: bg, color, border: `1px solid ${bg === "transparent" ? C.border : bg}`, borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" };
}

/** Appel commun a l'API (ajout, modification, sortie...) ; message d'erreur clair sinon. */
export async function actionImmo(corps: Record<string, unknown>): Promise<{ ok: boolean; data: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    const r = await fetch("/api/immobilisations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, data };
  } catch { return { ok: false, data: { error: "Action impossible" } }; }
}

/** Formulaire d'un bien : type, nom, dates, durée, mode ; comptes en option (cabinet). */
export function FormulaireBien({ categories, valeur, onChange, depuisAchat, devise, debutCompta, propose }: { categories: Categorie[]; valeur: Immo; onChange: (v: Immo) => void; depuisAchat?: boolean; devise: string; debutCompta?: string | null; propose?: number | null }) {
  const cat = categories.find(c => c.id === valeur.categorie);
  const set = (k: string, v: unknown) => onChange({ ...valeur, [k]: v });
  const label = (t: string) => <div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>{t}</div>;
  const dureeAns = Number(valeur.duree_mois || 0);
  const degressifOk = dureeAns >= 36 && dureeAns % 12 === 0;
  return <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8 }}>
    <div style={{ gridColumn: "span 2" }}>{label("Type de bien")}
      <Sel value={valeur.categorie || ""} data-testid="immo-categorie" onChange={(e: any) => { const c = categories.find(x => x.id === e.target.value); onChange({ ...valeur, categorie: e.target.value, duree_mois: c?.dureeMois || valeur.duree_mois }); }} style={{ width: "100%" }}> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
        <option value="">Choisir…</option>
        {categories.map(c => <option key={c.id} value={c.id}>{c.libelle} — {duree(c.dureeMois)} en général</option>)}
      </Sel></div>
    <div style={{ gridColumn: "span 2" }}>{label("Nom du bien")}<Inp value={valeur.libelle || ""} onChange={(e: any) => set("libelle", e.target.value)} placeholder="Ex. MacBook Pro 14 pouces" data-testid="immo-libelle" /></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
    {!depuisAchat && <div>{label(`Valeur HT (${devise})`)}<Inp type="number" step="0.01" min="0" value={valeur.valeur_ht ?? ""} onChange={(e: any) => set("valeur_ht", e.target.value)} data-testid="immo-valeur" /></div>} {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
    {!depuisAchat && <div>{label("Date d’achat")}<Inp type="date" max={aujourdhui()} value={valeur.date_acquisition || ""} onChange={(e: any) => set("date_acquisition", e.target.value)} /></div>} {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
    <div>{label("Mise en service (début de l’amortissement)")}<Inp type="date" value={valeur.date_mise_en_service || ""} onChange={(e: any) => set("date_mise_en_service", e.target.value)} data-testid="immo-mes" /></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
    <div>{label("Durée d’utilisation (mois)")}<Inp type="number" min="1" max="600" value={valeur.duree_mois ?? ""} onChange={(e: any) => set("duree_mois", e.target.value)} data-testid="immo-duree" /></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
    <div style={{ gridColumn: "span 2" }}>{label("Mode d’amortissement")}
      <Sel value={valeur.mode || "lineaire"} onChange={(e: any) => set("mode", e.target.value)} style={{ width: "100%" }}> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
        <option value="lineaire">Linéaire : la même somme chaque année (au jour près)</option>
        <option value="degressif" disabled={!degressifOk}>Dégressif : plus au début, moins ensuite{degressifOk ? "" : " (3 ans minimum, années entières)"}</option>
      </Sel></div>
    {!depuisAchat && <div style={{ gridColumn: "span 2" }}>{label("N° de la facture d’origine (à garder)")}<Inp value={valeur.reference_piece || ""} onChange={(e: any) => set("reference_piece", e.target.value)} placeholder="Ex. FA-2025-118" /></div>} {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
    {/* Bien achete avant le debut de la compta dans Xyra (etape 3e) : ce que l'ancien comptable a deja amorti */}
    {debutCompta && String(valeur.date_acquisition || valeur.date_mise_en_service || "") < debutCompta && <div style={{ gridColumn: "span 4", background: C.card, border: `1px solid ${C.gold}44`, borderRadius: 7, padding: 8 }}>
      {label(`Déjà amorti par l’ancien comptable au ${dateFr(debutCompta)} (${devise}) — dans son dernier bilan, colonne « Amortissements »`)}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Inp type="number" step="0.01" min="0" value={valeur.amort_anterieur ?? ""} placeholder={propose != null ? String(propose) : "Calculé par Xyra"} onChange={(e: any) => set("amort_anterieur", e.target.value)} data-testid="immo-anterieur" style={{ width: 160 }} /> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
        <span style={{ fontSize: 10, color: C.muted }}>{propose != null ? `Vide = ${fmt(propose, devise)}, ce que donne le plan. Xyra n’amortit que la suite.` : "Vide = calculé par Xyra selon le plan. Xyra n’amortit que la suite."}</span>
      </div>
    </div>}
    <details style={{ gridColumn: "span 4", fontSize: 11, color: C.muted }}>
      <summary style={{ cursor: "pointer" }}>Comptes (réservé à votre comptable) — par défaut : {cat ? `${cat.comptes.immo} · ${cat.comptes.amort} · ${cat.comptes.dot}` : "selon le type de bien"}</summary>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 8, marginTop: 6 }}>
        <div>{label("Compte du bien (classe 2)")}<Inp value={valeur.compte_immo || ""} placeholder={cat?.comptes.immo || ""} onChange={(e: any) => set("compte_immo", e.target.value)} /></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
        <div>{label("Compte d’amortissement (28)")}<Inp value={valeur.compte_amort || ""} placeholder={cat?.comptes.amort || ""} onChange={(e: any) => set("compte_amort", e.target.value)} /></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
        <div>{label("Compte de dotation (classe 6)")}<Inp value={valeur.compte_dotation || ""} placeholder={cat?.comptes.dot || ""} onChange={(e: any) => set("compte_dotation", e.target.value)} /></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
      </div>
    </details>
  </div>;
}

export function TabImmobilisations({ showToast, activeCompany, onChange }: { showToast: (m: string) => void; activeCompany: any; onChange?: () => void }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const [immos, setImmos] = useState<Immo[]>([]);
  const [categories, setCategories] = useState<Categorie[]>([]);
  const [devise, setDevise] = useState("EUR");
  const [debutCompta, setDebutCompta] = useState<string | null>(null);
  const [baseAJour, setBaseAJour] = useState(true);
  const [chargement, setChargement] = useState(true);
  const [ouvert, setOuvert] = useState<string | null>(null);
  const [form, setForm] = useState<Immo>({});
  const [ajout, setAjout] = useState<Immo | null>(null);
  const [sortie, setSortie] = useState<Immo>({ type: "cedee", date_sortie: aujourdhui(), prix_cession: "" });
  const [voirSortis, setVoirSortis] = useState(false);
  const [occupe, setOccupe] = useState(false);
  const societe = useRef("");
  useEffect(() => { societe.current = activeCompany?.id || ""; }, [activeCompany?.id]);

  const charger = async () => {
    const pour = activeCompany?.id || "";
    try {
      const r = await fetch(`/api/immobilisations${pour ? `?company_id=${pour}` : ""}`);
      const d = await r.json().catch(() => ({}));
      if (societe.current !== pour) return;
      if (!r.ok) { showToast(`❌ ${d.error || "Immobilisations indisponibles"}`); return; }
      setImmos(d.immobilisations || []); setCategories(d.categories || []); setDevise(d.devise || "EUR"); setDebutCompta(d.debut_compta || null); setBaseAJour(d.base_a_jour !== false);
    } finally { if (societe.current === pour) setChargement(false); }
  };
  useEffect(() => { charger(); }, [activeCompany?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const agir = async (corps: Record<string, unknown>, message: string) => {
    if (occupe) return false;
    setOccupe(true);
    const { ok, data } = await actionImmo({ ...corps, company_id: activeCompany?.id || null });
    setOccupe(false);
    if (!ok) { showToast(`❌ ${data.error || "Action impossible"}`); return false; }
    showToast(message);
    await charger();
    onChange?.();
    return true;
  };

  const ouvrir = (i: Immo) => {
    if (ouvert === i.id) return setOuvert(null);
    setOuvert(i.id);
    setForm({ amort_anterieur: i.amort_anterieur ?? "", libelle: i.libelle, categorie: i.categorie, date_mise_en_service: i.date_mise_en_service, date_acquisition: i.date_acquisition, duree_mois: i.duree_mois, mode: i.mode, valeur_ht: i.valeur_ht, reference_piece: i.reference_piece, compte_immo: i.compte_immo || "", compte_amort: i.compte_amort || "", compte_dotation: i.compte_dotation || "" });
    setSortie({ type: "cedee", date_sortie: aujourdhui(), prix_cession: "" });
  };

  if (!baseAJour) return <Card><STitle>🏗️ Immobilisations</STitle>
    <div style={{ fontSize: 12, color: C.orange }}>La base de données doit être mise à jour (script SQL « immobilisations ») avant d’utiliser les immobilisations.</div></Card>;

  const biens = immos.filter(i => i.statut !== "ecartee");
  const enService = biens.filter(i => i.statut === "en_service");
  const visibles = voirSortis ? biens : enService;
  const brut = enService.reduce((s, i) => s + Number(i.base || 0), 0);
  const amorti = enService.reduce((s, i) => s + Number(i.situation?.cumul || 0), 0);
  const dotMois = biens.reduce((s, i) => s + Number(i.situation?.dotationMois || 0), 0);
  const libCat = (id: string) => categories.find(c => c.id === id)?.libelle || "—";

  return <div style={{ display: "grid", gap: 12 }}>
    <Card>
      <STitle>🏗️ Immobilisations</STitle>
      <div style={{ fontSize: 11, color: C.muted, marginBottom: 12 }}>
        Un bien durable (ordinateur, véhicule, mobilier, machine…) n’est pas une dépense d’un coup : son coût est réparti sur sa durée d’utilisation.
        Le robot passe chaque mois l’écriture d’amortissement : votre résultat est juste chaque mois, pas seulement en fin d’année.
        Pour une facture déjà déposée, ouvrez-la dans <b>Achats</b> et cliquez <b>Immobiliser</b>. Pour un bien acheté avant Xyra, ajoutez-le ici.
      </div>
      {!ajout ? <button disabled={occupe} onClick={() => setAjout({ mode: "lineaire", date_mise_en_service: aujourdhui(), date_acquisition: aujourdhui() })} style={btn(C.gold, "#000")} data-testid="ajouter-bien">＋ Ajouter un bien</button>
        : <div style={{ background: C.card2, borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 8 }}>Nouveau bien (sans facture déposée dans Xyra)</div>
          <FormulaireBien categories={categories} valeur={ajout} onChange={setAjout} devise={devise} debutCompta={debutCompta} />
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button disabled={occupe} data-testid="enregistrer-bien" onClick={async () => { if (await agir({ action: "creer", champs: ajout }, "✅ Bien ajouté — le robot l’amortit chaque mois")) setAjout(null); }} style={btn(C.gold, "#000")}>Enregistrer</button>
            <button disabled={occupe} onClick={() => setAjout(null)} style={btn("transparent", C.muted)}>Annuler</button>
          </div>
        </div>}
    </Card>

    <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 10 }}>
      <KPI label="Biens en service" val={String(enService.length)} color={C.blue} />
      <KPI label="Valeur d’achat" val={fmt(brut, devise)} color={C.text} />
      <KPI label="Valeur restante" val={fmt(brut - amorti, devise)} sub={`${fmt(amorti, devise)} déjà amortis`} color={C.gold} />
      <KPI label="Amortissement ce mois" val={fmt(dotMois, devise)} color={C.red} />
    </div>

    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>Registre des biens</div>
        {biens.length > enService.length && <label style={{ fontSize: 11, color: C.muted, cursor: "pointer" }}><input type="checkbox" checked={voirSortis} onChange={e => setVoirSortis(e.target.checked)} /> Voir aussi les biens vendus ou jetés ({biens.length - enService.length})</label>}
      </div>
      {chargement ? <div style={{ fontSize: 11, color: C.muted }}>Chargement…</div>
        : !visibles.length ? <div style={{ fontSize: 12, color: C.muted, padding: 12 }}>Aucun bien pour l’instant. Les gros achats durables apparaîtront ici dès que vous les immobilisez.</div>
          : <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><TH>Bien</TH><TH>Mise en service</TH><TH>Durée</TH><TH style={{ textAlign: "right" }}>Valeur d’achat</TH><TH style={{ textAlign: "right" }}>Déjà amorti</TH><TH style={{ textAlign: "right" }}>Valeur restante</TH><TH>État</TH></tr></thead>
            <tbody>{visibles.map(i => {
              const ouverte = ouvert === i.id;
              return [<tr key={i.id} onClick={() => ouvrir(i)} style={{ cursor: "pointer", background: ouverte ? C.card2 : "transparent" }} data-testid="ligne-immo">
                <Td><div style={{ fontWeight: 600 }}>{i.libelle}</div><div style={{ fontSize: 10, color: C.muted }}>{libCat(i.categorie)} · {i.comptes?.immo}{i.achat ? ` · facture ${i.achat.numero || ""}` : i.reference_piece ? ` · pièce ${i.reference_piece}` : " · sans facture"}</div></Td>
                <Td>{dateFr(i.date_mise_en_service)}</Td>
                <Td>{duree(Number(i.duree_mois))}<div style={{ fontSize: 10, color: C.muted }}>{i.mode === "degressif" ? "Dégressif" : "Linéaire"}</div></Td>
                <Td style={{ textAlign: "right" }}>{fmt(Number(i.base || 0), devise)}</Td>
                <Td style={{ textAlign: "right" }}>{fmt(Number(i.situation?.cumul || 0), devise)}</Td>
                <Td style={{ textAlign: "right", fontWeight: 600 }}>{fmt(Number(i.situation?.vnc || 0), devise)}</Td>
                <Td>{i.statut === "cedee" ? <Pill color={C.muted}>Vendu le {dateFr(i.date_sortie)}</Pill> : i.statut === "rebut" ? <Pill color={C.muted}>Jeté le {dateFr(i.date_sortie)}</Pill>
                  : !i.en_compta ? <Pill color={C.orange}>Facture pas encore validée</Pill> : Number(i.situation?.vnc) <= 0 ? <Pill color={C.green}>Totalement amorti</Pill> : <Pill color={C.green}>En service</Pill>}</Td>
              </tr>,
              ouverte && <tr key={i.id + "-d"}><td colSpan={7} style={{ padding: 14, background: C.card2, borderBottom: `1px solid ${C.border}` }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 6 }}>Plan d’amortissement {i.fin_plan ? `(fin : ${moisFr(i.fin_plan)})` : ""}</div>
                {i.reprise && <div style={{ fontSize: 11, color: C.muted, marginBottom: 8 }} data-testid="reprise-immo">Bien repris du bilan d’ouverture au {dateFr(i.reprise.debut)} : déjà amorti {fmt(Number(i.reprise.anterieur || 0), devise)} {i.reprise.saisi ? "(chiffre de l’ancien comptable)" : "(calculé par Xyra — à confirmer avec le dernier bilan)"}. Xyra n’amortit que la suite.</div>}
                <table style={{ width: "100%", maxWidth: 560, borderCollapse: "collapse", marginBottom: 12 }} data-testid="plan-immo">
                  <thead><tr><TH>Année</TH><TH style={{ textAlign: "right" }}>Amortissement</TH><TH style={{ textAlign: "right" }}>Cumul</TH><TH style={{ textAlign: "right" }}>Valeur restante</TH></tr></thead>
                  <tbody>{(i.plan_annuel || []).map((a: Immo) => <tr key={a.annee}><Td>{a.annee}</Td><Td style={{ textAlign: "right" }}>{fmt(a.dotation, devise)}</Td><Td style={{ textAlign: "right" }}>{fmt(a.cumul, devise)}</Td><Td style={{ textAlign: "right" }}>{fmt(a.vnc, devise)}</Td></tr>)}</tbody>
                </table>
                {i.statut === "en_service" ? <>
                  <FormulaireBien categories={categories} valeur={form} onChange={setForm} depuisAchat={!!i.achat_id} devise={devise} debutCompta={debutCompta} propose={i.reprise?.propose ?? null} />
                  {i.achat && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>Valeur reprise de la facture {i.achat.numero || ""} ({i.achat.fournisseur_nom || "fournisseur"}, {dateFr(i.achat.date_facture)}) : pour la changer, modifiez la facture dans Achats.</div>}
                  <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                    <button disabled={occupe} onClick={() => agir({ action: "modifier", id: i.id, champs: form }, "✅ Bien modifié — le plan est recalculé")} style={btn(C.gold, "#000")}>Enregistrer les modifications</button>
                    <button disabled={occupe} onClick={() => window.confirm(i.achat_id ? "Retirer ce bien du registre ? La facture repassera en charge." : "Supprimer ce bien du registre ?") && agir({ action: "supprimer", id: i.id }, "Bien retiré du registre")} style={btn("transparent", C.red)}>{i.achat_id ? "Ce n’est pas un bien durable (retirer)" : "Supprimer"}</button>
                  </div>
                  <div style={{ marginTop: 14, paddingTop: 10, borderTop: `1px solid ${C.border}`, display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                    <div><div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>Le bien quitte l’entreprise</div>
                      <Sel value={sortie.type} onChange={(e: any) => setSortie(s => ({ ...s, type: e.target.value }))}><option value="cedee">Vendu</option><option value="rebut">Jeté, volé ou détruit</option></Sel></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                    <div><div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>Date</div><Inp type="date" max={aujourdhui()} value={sortie.date_sortie} onChange={(e: any) => setSortie(s => ({ ...s, date_sortie: e.target.value }))} /></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                    {sortie.type === "cedee" && <div><div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>Prix de vente HT ({devise})</div><Inp type="number" min="0" step="0.01" value={sortie.prix_cession} onChange={(e: any) => setSortie(s => ({ ...s, prix_cession: e.target.value }))} data-testid="prix-cession" /></div>} {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                    <button disabled={occupe} data-testid="sortir-bien" onClick={() => agir({ action: "sortir", id: i.id, ...sortie }, sortie.type === "rebut" ? "✅ Mise au rebut enregistrée" : "✅ Vente enregistrée — plus-value ou moins-value calculée")} style={btn("transparent", C.text)}>Enregistrer la sortie</button>
                  </div>
                </> : <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12, color: C.text }}>
                  <span>{i.statut === "cedee" ? `Vendu ${fmt(Number(i.prix_cession || 0), devise)} HT le ${dateFr(i.date_sortie)} : ${Number(i.prix_cession || 0) - Number(i.situation?.vnc || 0) >= 0 ? "plus-value" : "moins-value"} de ${fmt(Math.abs(Number(i.prix_cession || 0) - Number(i.situation?.vnc || 0)), devise)}.` : `Mis au rebut le ${dateFr(i.date_sortie)} : la valeur restante (${fmt(Number(i.situation?.vnc || 0), devise)}) passe en charge.`}</span>
                  <button disabled={occupe} onClick={() => agir({ action: "annuler_sortie", id: i.id }, "↩ Sortie annulée")} style={btn("transparent", C.muted)}>Annuler la sortie</button>
                </div>}
              </td></tr>];
            })}</tbody></table></div>}
      <div style={{ marginTop: 10, fontSize: 10, color: C.muted }}>Durées et comptes proposés selon l’usage du pays ; votre expert-comptable les valide et peut les changer bien par bien.</div>
    </Card>
  </div>;
}
