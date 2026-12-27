"use client";
// Cloture de l'exercice (etape 4b). Le meme ecran sert a l'entreprise (api/cloture) et a son cabinet
// (api/cabinet). Etapes : mois verrouilles, ecritures d'inventaire, impot, cloture, affectation du resultat.
import { useState, useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { C, fmt, Card, STitle, Pill } from "../lib/ui";

type Donnees = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** D'ou viennent les donnees : l'entreprise (api/cloture) ou son cabinet (api/cabinet). */
export type SourceCloture = { lire: (annee?: number | null) => Promise<Response>; agir: (corps: Record<string, unknown>) => Promise<Response> };
export function sourceClotureEntreprise(companyId: string | null | undefined): SourceCloture {
  return {
    lire: (annee) => fetch(`/api/cloture?${new URLSearchParams({ ...(companyId ? { company_id: companyId } : {}), ...(annee ? { annee: String(annee) } : {}) })}`),
    agir: (corps) => fetch("/api/cloture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...corps, company_id: companyId || null }) }),
  };
}
export function sourceClotureCabinet(accesId: string): SourceCloture {
  return {
    lire: (annee) => fetch(`/api/cabinet?action=cloture&acces=${accesId}${annee ? `&annee=${annee}` : ""}`),
    agir: ({ action, ...corps }) => fetch("/api/cabinet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...corps, action: "cloture", op: action, acces_id: accesId }) }),
  };
}

const dateFr = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("fr-FR") : "—");
const nomMois = (p: string) => { const [a, m] = String(p).split("-"); return new Date(Number(a), Number(m) - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }); };
function btn(bg: string, color: string): CSSProperties {
  return { background: bg, color, border: `1px solid ${bg === "transparent" ? C.border : bg}`, borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" };
}
const champ: CSSProperties = { background: C.card2, border: `1px solid ${C.border}`, borderRadius: 6, color: C.text, padding: "6px 8px", fontSize: 12, fontFamily: "inherit", width: "100%", boxSizing: "border-box" };
const libelle: CSSProperties = { fontSize: 11, color: C.muted, display: "block", marginBottom: 4 };
const ligneTab: CSSProperties = { display: "flex", justifyContent: "space-between", gap: 10, padding: "6px 0", borderBottom: `1px solid ${C.border}`, fontSize: 12 };
const NOUVELLE = { type: "fnp", libelle: "", compte: "", montant: "", tva: "", nature: "marchandises" };

function Etape({ num, titre, fait, children }: { num: number; titre: string; fait?: boolean; children: ReactNode }) {
  return (
    <Card style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <div style={{ width: 24, height: 24, borderRadius: 12, background: fait ? C.green : C.card2, color: fait ? "#000" : C.text, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, flexShrink: 0 }}>{fait ? "✓" : num}</div>
        <STitle>{titre}</STitle>
      </div>
      {children}
    </Card>
  );
}

export function TabCloture({ showToast, source, cle, onChange }: { showToast: (m: string) => void; source: SourceCloture; cle: string; onChange?: () => void }) {
  const [d, setD] = useState<Donnees | null>(null);
  const [annee, setAnnee] = useState<number | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [nouvelle, setNouvelle] = useState<Donnees>(NOUVELLE);
  const [impot, setImpot] = useState<Donnees>({});
  const [aff, setAff] = useState<Donnees>({});
  const pour = useRef(cle);

  const charger = async (a: number | null = annee) => {
    const moi = cle;
    try {
      const r = await source.lire(a);
      const x = await r.json().catch(() => ({}));
      if (pour.current !== moi) return;
      if (!r.ok) { setD({ erreur: x.error || "Lecture impossible" }); return; }
      setD(x);
      setAnnee(x.annee);
      const i = x.impot || {};
      setImpot({ reintegrations: (i.reintegrations || []).map((l: Donnees) => ({ ...l })), deductions: (i.deductions || []).map((l: Donnees) => ({ ...l })), deficits: i.deficits ?? "", credits: i.credits ?? "", pme: i.pme ?? x.france, taux: i.taux ?? "" });
      const f = x.affectation || {};
      setAff({ date: f.date || "", reserve_legale: f.reserve_legale ?? (x.reserveLegaleProposee || ""), autres_reserves: f.autres_reserves ?? "", dividendes: f.dividendes ?? "" });
    } catch { if (pour.current === moi) setD({ erreur: "Lecture impossible" }); }
  };
  useEffect(() => { pour.current = cle; setD(null); charger(null); }, [cle]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

  if (!d) return <Card><div style={{ fontSize: 12, color: C.muted }}>Chargement de la clôture…</div></Card>;
  if (d.erreur) return <Card><div style={{ fontSize: 12, color: C.red }}>{d.erreur}</div></Card>;

  const devise = d.devise || "EUR";
  const m = (v: unknown) => fmt(Number(v || 0), devise);
  const ex = d.exercice || {};
  const cloturee = !!ex.cloturee_le;
  const peutModifier = !!d.peutModifier;
  const baseAJour = d.base_a_jour !== false;
  const fige = cloturee || ex.decembreVerrouille;
  const calcul = d.calcul || {};
  const inventaire: Donnees[] = d.inventaire || [];

  const agir = async (corps: Record<string, unknown>, ok: string) => {
    setEnvoi(true);
    try {
      const r = await source.agir({ annee: d.annee, ...corps });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(`⚠️ ${x.error || "Action impossible"}`); return null; }
      showToast(ok);
      await charger(d.annee);
      onChange?.();
      return x;
    } catch { showToast("⚠️ Action impossible"); return null; } finally { setEnvoi(false); }
  };
  const brutes = (ls: Donnees[]) => ls.map(l => ({ id: l.id, type: l.type, libelle: l.libelle, compte: l.compte, nature: l.nature, montant: l.montant, tva: l.tva, tiers: l.tiers, source: l.source }));
  const enregistrerInventaire = (ls: Donnees[], ok: string) => agir({ action: "inventaire", lignes: brutes(ls) }, ok);
  const type = (id: string) => (d.types || []).find((t: Donnees) => t.id === id) || {};

  const entete = (
    <Card style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(d.annees || []).map((a: Donnees) => (
            <button key={a.annee} data-testid={`cloture-annee-${a.annee}`} onClick={() => { setD(null); charger(a.annee); }}
              style={{ ...btn(a.annee === d.annee ? C.gold : "transparent", a.annee === d.annee ? "#000" : C.text), padding: "5px 12px" }}>
              {a.cloturee ? "🔒 " : ""}Exercice {a.annee}
            </button>
          ))}
        </div>
        <span data-testid="cloture-statut">{cloturee ? <Pill color={C.green}>Clôturé le {dateFr(ex.cloturee_le)}</Pill> : ex.termine ? <Pill color={C.orange}>À clôturer</Pill> : <Pill color={C.muted}>Exercice en cours</Pill>}</span>
      </div>
      <div style={{ fontSize: 12, color: C.muted, marginTop: 10 }}>
        Du 01/01/{d.annee} au 31/12/{d.annee}. Xyra passe les écritures de fin d’année, calcule l’impôt, puis clôture : décembre est verrouillé et les soldes du 31/12 sont repris au 01/01/{d.annee + 1} (journal des à-nouveaux, dans le FEC et la balance). {cloturee && ex.cloturee_par_email ? `Clôturé par ${ex.cloturee_par_email}.` : ""}
      </div>
      {!baseAJour && <div style={{ background: `${C.orange}15`, border: `1px solid ${C.orange}44`, borderRadius: 8, padding: 10, fontSize: 12, marginTop: 10 }}>⚙️ La base de données doit être mise à jour (script SQL « clôture de l’exercice ») : les montants sont calculés, mais rien ne peut encore être enregistré.</div>}
      {!cloturee && ex.decembreVerrouille && <div style={{ background: `${C.red}12`, border: `1px solid ${C.red}44`, borderRadius: 8, padding: 10, fontSize: 12, marginTop: 10 }}>Décembre {d.annee} est déjà verrouillé : les écritures du 31/12 (inventaire, impôt) ne peuvent plus y entrer. La clôture reste possible avec ce qui est déjà passé ; pour une correction, voyez avec votre cabinet.</div>}
    </Card>
  );

  // Etape 1 : mois verrouilles
  const ouverts: string[] = ex.moisOuverts || [];
  const etape1 = (
    <Etape num={1} titre="Mois de janvier à novembre verrouillés" fait={!ouverts.length}>
      {ouverts.length
        ? <div style={{ fontSize: 12 }}><span style={{ color: C.orange }}>Encore ouvert(s) : {ouverts.map(nomMois).join(", ")}.</span> <span style={{ color: C.muted }}>Verrouille-les dans l’onglet Journal (bouton « Verrouiller le mois »), dans l’ordre.</span></div>
        : <div style={{ fontSize: 12, color: C.muted }}>Tous les mois avec des écritures sont verrouillés. <b>Ne verrouille pas décembre toi-même</b> : la clôture le fait, après les écritures du 31/12.</div>}
    </Etape>
  );

  // Etape 2 : inventaire
  const tNouvelle = type(nouvelle.type);
  const etape2 = (
    <Etape num={2} titre="Écritures d’inventaire au 31/12" fait={cloturee}>
      <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>Ce qui appartient à {d.annee} sans être dans les pièces (ou l’inverse). Chaque écriture est passée au 31/12/{d.annee} et annulée le 01/01/{d.annee + 1} (extourne) : chaque année ne garde que sa part.</div>
      {(d.suggestions || []).length > 0 && !fige && <div style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: C.gold, marginBottom: 6 }}>🤖 Proposé par le robot</div>
        {(d.suggestions as Donnees[]).map(s => (
          <div key={s.cle} data-testid={`sugg-${s.cle}`} style={{ ...ligneTab, alignItems: "center" }}>
            <div style={{ flex: 1 }}>
              <div><b>{type(s.type).libelle}</b> — {s.libelle} : {m(s.montant)}{s.tva ? ` + TVA ${m(s.tva)}` : ""}</div>
              <div style={{ fontSize: 11, color: C.muted }}>{s.detail}</div>
            </div>
            {peutModifier && <div style={{ display: "flex", gap: 6 }}>
              <button data-testid={`sugg-ajouter-${s.cle}`} style={btn(C.gold, "#000")} disabled={envoi || !baseAJour} onClick={() => enregistrerInventaire([...inventaire, { id: "", type: s.type, libelle: s.libelle, compte: s.compte || null, nature: s.nature || null, montant: s.montant, tva: s.tva, source: s.cle }], "✅ Écriture d’inventaire ajoutée")}>Ajouter</button>
              <button data-testid={`sugg-ignorer-${s.cle}`} style={btn("transparent", C.text)} disabled={envoi || !baseAJour} onClick={() => agir({ action: "ignorer", cle: s.cle }, "Proposition écartée")}>Écarter</button>
            </div>}
          </div>
        ))}
      </div>}
      {inventaire.length === 0 ? <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>Aucune écriture d’inventaire pour l’instant.</div> : <div style={{ marginBottom: 12 }}>
        {inventaire.map(l => (
          <div key={l.id} data-testid={`inv-ligne-${l.id}`} style={{ ...ligneTab, alignItems: "center" }}>
            <div style={{ flex: 1 }}>
              <div><b>{type(l.type).libelle}</b> — {l.libelle}</div>
              <div style={{ fontSize: 11, color: C.muted }}>{(l.ecriture || []).map((e: Donnees) => `${e.compte} ${e.debit ? `D ${m(e.debit)}` : `C ${m(e.credit)}`}`).join(" · ")}</div>
            </div>
            <div style={{ fontWeight: 600 }}>{m(l.montant)}{Number(l.tva) ? <span style={{ fontSize: 11, color: C.muted }}> + TVA {m(l.tva)}</span> : null}</div>
            {peutModifier && !fige && <button data-testid={`inv-supprimer-${l.id}`} style={btn("transparent", C.red)} disabled={envoi} onClick={() => enregistrerInventaire(inventaire.filter(x => x.id !== l.id), "Écriture d’inventaire retirée")}>Retirer</button>}
          </div>
        ))}
      </div>}
      {peutModifier && !fige && <div style={{ background: C.card2, borderRadius: 8, padding: 10 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 8 }}>
          <div><label style={libelle}>Type</label>
            <select data-testid="inv-type" style={champ} value={nouvelle.type} onChange={e => setNouvelle({ ...nouvelle, type: e.target.value })}>
              {(d.types || []).map((t: Donnees) => <option key={t.id} value={t.id}>{t.libelle}</option>)}
            </select>
          </div>
          <div style={{ gridColumn: "span 2" }}><label style={libelle}>Libellé (fournisseur, client, objet)</label><input data-testid="inv-libelle" style={champ} value={nouvelle.libelle} onChange={e => setNouvelle({ ...nouvelle, libelle: e.target.value })} /></div>
          {tNouvelle.compte && <div><label style={libelle}>Compte de {tNouvelle.compte === "charge" ? "charge (6…)" : "produit (7…)"} — facultatif</label><input data-testid="inv-compte" style={champ} value={nouvelle.compte} placeholder={tNouvelle.compte === "charge" ? "ex. 606100" : "ex. 706000"} onChange={e => setNouvelle({ ...nouvelle, compte: e.target.value })} /></div>}
          {nouvelle.type === "stock" && <div><label style={libelle}>Nature du stock</label>
            <select data-testid="inv-nature" style={champ} value={nouvelle.nature} onChange={e => setNouvelle({ ...nouvelle, nature: e.target.value })}>
              {(d.natures || []).map((x: Donnees) => <option key={x.id} value={x.id}>{x.libelle}</option>)}
            </select>
          </div>}
          <div><label style={libelle}>Montant HT</label><input data-testid="inv-montant" style={champ} inputMode="decimal" value={nouvelle.montant} onChange={e => setNouvelle({ ...nouvelle, montant: e.target.value })} /></div>
          {tNouvelle.tva && <div><label style={libelle}>TVA</label><input data-testid="inv-tva" style={champ} inputMode="decimal" value={nouvelle.tva} onChange={e => setNouvelle({ ...nouvelle, tva: e.target.value })} /></div>}
        </div>
        <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>{tNouvelle.detail}</div>
        <button data-testid="inv-ajouter" style={{ ...btn(C.gold, "#000"), marginTop: 8 }} disabled={envoi || !baseAJour} onClick={async () => {
          if (await enregistrerInventaire([...inventaire, { id: "", type: nouvelle.type, libelle: nouvelle.libelle, compte: tNouvelle.compte ? nouvelle.compte : null, nature: nouvelle.type === "stock" ? nouvelle.nature : null, montant: nouvelle.montant, tva: tNouvelle.tva ? nouvelle.tva : 0 }], "✅ Écriture d’inventaire ajoutée")) setNouvelle({ ...NOUVELLE, type: nouvelle.type });
        }}>Ajouter l’écriture</button>
      </div>}
    </Etape>
  );

  // Etape 3 : impot
  const lignesFiscales = (cle: "reintegrations" | "deductions", titre: string, aide: string) => (
    <div style={{ marginBottom: 10 }}>
      <label style={libelle}>{titre}</label>
      <div style={{ fontSize: 10, color: C.muted, marginBottom: 4 }}>{aide}</div>
      {(impot[cle] || []).map((l: Donnees, i: number) => (
        <div key={i} style={{ display: "flex", gap: 6, marginBottom: 4 }}>
          <input data-testid={`is-${cle}-libelle-${i}`} style={champ} placeholder="Raison" disabled={fige || !peutModifier} value={l.libelle || ""} onChange={e => { const ls = [...impot[cle]]; ls[i] = { ...ls[i], libelle: e.target.value }; setImpot({ ...impot, [cle]: ls }); }} />
          <input data-testid={`is-${cle}-montant-${i}`} style={{ ...champ, width: 130 }} inputMode="decimal" placeholder="Montant" disabled={fige || !peutModifier} value={l.montant ?? ""} onChange={e => { const ls = [...impot[cle]]; ls[i] = { ...ls[i], montant: e.target.value }; setImpot({ ...impot, [cle]: ls }); }} />
          {!fige && peutModifier && <button style={btn("transparent", C.red)} onClick={() => setImpot({ ...impot, [cle]: impot[cle].filter((_: Donnees, k: number) => k !== i) })}>✕</button>}
        </div>
      ))}
      {!fige && peutModifier && <button data-testid={`is-${cle}-ajouter`} style={btn("transparent", C.text)} onClick={() => setImpot({ ...impot, [cle]: [...(impot[cle] || []), { libelle: "", montant: "" }] })}>+ Ajouter une ligne</button>}
    </div>
  );
  const etape3 = d.regime === "ir"
    ? <Etape num={3} titre="Impôt" fait>
        <div style={{ fontSize: 12, color: C.muted }}>La société est à l’impôt sur le revenu (réglages fiscaux, onglet TVA) : le bénéfice de <b style={{ color: C.text }}>{m(calcul.resultatAvantImpot)}</b> est imposé au nom des associés, pas dans la société. Rien à calculer ici.</div>
      </Etape>
    : <Etape num={3} titre="Impôt sur les sociétés" fait={!!d.impot}>
        <div style={ligneTab}><span>Résultat comptable avant impôt (compta enregistrée de {d.annee})</span><b data-testid="is-resultat">{m(calcul.resultatAvantImpot)}</b></div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 14, marginTop: 10 }}>
          <div>
            {lignesFiscales("reintegrations", "Réintégrations (charges non déductibles)", "Amendes et pénalités, part personnelle d’un véhicule, taxe sur les véhicules de société, cadeaux au-delà des plafonds…")}
            {lignesFiscales("deductions", "Déductions", "Produits non imposables, plus-values à long terme, dividendes de filiales…")}
          </div>
          <div>
            <label style={libelle}>Déficits des années passées à reporter</label>
            <input data-testid="is-deficits" style={champ} inputMode="decimal" disabled={fige || !peutModifier} value={impot.deficits ?? ""} onChange={e => setImpot({ ...impot, deficits: e.target.value })} />
            <label style={{ ...libelle, marginTop: 8 }}>Crédits et réductions d’impôt (mécénat, CIR…)</label>
            <input data-testid="is-credits" style={champ} inputMode="decimal" disabled={fige || !peutModifier} value={impot.credits ?? ""} onChange={e => setImpot({ ...impot, credits: e.target.value })} />
            {d.france ? <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12, marginTop: 10, cursor: "pointer" }}>
              <input data-testid="is-pme" type="checkbox" disabled={fige || !peutModifier} checked={!!impot.pme} onChange={e => setImpot({ ...impot, pme: e.target.checked })} />
              <span>Taux réduit PME : 15 % jusqu’à 42 500 € de bénéfice. <span style={{ color: C.muted }}>Chiffre d’affaires HT de moins de 10 M€, capital entièrement versé et détenu à 75 % au moins par des personnes physiques.</span></span>
            </label> : <>
              <label style={{ ...libelle, marginTop: 8 }}>Taux de l’impôt sur les sociétés (%)</label>
              <input data-testid="is-taux" style={champ} inputMode="decimal" disabled={fige || !peutModifier} value={impot.taux ?? ""} onChange={e => setImpot({ ...impot, taux: e.target.value })} />
            </>}
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <div style={ligneTab}><span>Résultat fiscal</span><b>{m(calcul.resultatFiscal)}</b></div>
          {Number(calcul.deficitImpute) > 0 && <div style={ligneTab}><span>Déficits imputés (reste à reporter : {m(calcul.deficitRestant)})</span><b>− {m(calcul.deficitImpute)}</b></div>}
          <div style={ligneTab}><span>Bénéfice imposable</span><b>{m(calcul.base)}</b></div>
          {Number(calcul.impotTauxReduit) > 0 && <div style={ligneTab}><span>Impôt à 15 %</span><span>{m(calcul.impotTauxReduit)}</span></div>}
          <div style={ligneTab}><span>Impôt à {calcul.taux ?? "—"} %</span><span>{m(calcul.impotTauxNormal)}</span></div>
          {Number(calcul.credits) > 0 && <div style={ligneTab}><span>Crédits d’impôt</span><span>− {m(calcul.credits)}</span></div>}
          <div style={{ ...ligneTab, fontSize: 13 }}><b>Impôt sur les sociétés {d.annee}</b><b data-testid="is-impot" style={{ color: C.gold }}>{m(calcul.impot)}</b></div>
          <div style={ligneTab}><span>Paiements d’impôt passés en {d.annee} (acomptes, et solde de l’an dernier s’il a été payé cette année)</span><span>{m(calcul.paiementsIs)}</span></div>
          <div style={ligneTab}><span>{Number(calcul.soldeIs) >= 0 ? "Reste à payer (solde, au plus tard le 15 mai)" : "Trop versé (remboursable)"}</span><b data-testid="is-solde">{m(Math.abs(Number(calcul.soldeIs)))}</b></div>
          <div style={ligneTab}><span>Acomptes de {d.annee + 1} (15 mars, juin, septembre, décembre)</span><span>{Number(d.acompteSuivant) > 0 ? `4 × ${m(d.acompteSuivant)}` : "Aucun (impôt ≤ 3 000 €)"}</span></div>
          <div style={{ ...ligneTab, borderBottom: "none" }}><span>Résultat net après impôt</span><b>{m(calcul.resultatNet)}</b></div>
          {calcul.aSaisir && <div style={{ fontSize: 12, color: C.orange }}>Indique le taux de l’impôt de ton pays pour finir le calcul.</div>}
        </div>
        {peutModifier && !fige && <button data-testid="is-enregistrer" style={{ ...btn(C.gold, "#000"), marginTop: 10 }} disabled={envoi || !baseAJour} onClick={() => agir({ action: "impot", impot }, "✅ Impôt calculé et passé en comptabilité")}>{d.impot ? "Recalculer et enregistrer" : "Valider ce calcul"}</button>}
        {d.impot && !cloturee && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>L’écriture d’impôt ({d.comptes?.impot?.[0]} / {d.comptes?.impotDu?.[0]}) est passée au 31/12/{d.annee} et suit la compta jusqu’à la clôture.</div>}
      </Etape>;

  // Etape 4 : cloturer
  const pretImpot = d.regime === "ir" || !!d.impot;
  const etape4 = (
    <Etape num={4} titre={`Clôturer l’exercice ${d.annee}`} fait={cloturee}>
      {cloturee ? <div style={{ fontSize: 12 }}>Exercice clôturé le {dateFr(ex.cloturee_le)}{ex.cloturee_par_email ? ` par ${ex.cloturee_par_email}` : ""}. Résultat net : <b>{m(d.resultatNet)}</b>. Les soldes sont repris au 01/01/{d.annee + 1}. Prochaine étape : la liasse fiscale et la validation du bilan par le cabinet.</div> : <>
        <ul style={{ fontSize: 12, margin: "0 0 10px", paddingLeft: 18, color: C.muted }}>
          <li style={{ color: ex.termine ? C.green : C.orange }}>{ex.termine ? "Exercice terminé" : `L’exercice se termine le 31/12/${d.annee}`}</li>
          <li style={{ color: ouverts.length ? C.orange : C.green }}>{ouverts.length ? `${ouverts.length} mois à verrouiller` : "Mois de janvier à novembre verrouillés"}</li>
          <li style={{ color: pretImpot ? C.green : C.orange }}>{pretImpot ? "Impôt calculé" : "Impôt à calculer (étape 3)"}</li>
          <li>{(d.suggestions || []).length ? `${d.suggestions.length} proposition(s) du robot à ajouter ou écarter` : "Aucune proposition du robot en attente"}</li>
        </ul>
        {peutModifier && <button data-testid="cloturer" style={btn(ex.termine && !ouverts.length && pretImpot ? C.gold : C.card2, ex.termine && !ouverts.length && pretImpot ? "#000" : C.muted)} disabled={envoi || !baseAJour} onClick={() => {
          if (!window.confirm(`Clôturer l’exercice ${d.annee} ? Décembre ${d.annee} sera verrouillé : l’inventaire, l’impôt et les écritures de l’exercice ne pourront plus changer.`)) return;
          agir({ action: "cloturer" }, `🔒 Exercice ${d.annee} clôturé`);
        }}>🔒 Clôturer l’exercice {d.annee}</button>}
      </>}
    </Etape>
  );

  // Etape 5 : affectation
  const net = Number(d.resultatNet || 0);
  const rep = (() => { const r = net - (Number(String(aff.reserve_legale || 0).replace(",", ".")) || 0) - (Number(String(aff.autres_reserves || 0).replace(",", ".")) || 0) - (Number(String(aff.dividendes || 0).replace(",", ".")) || 0); return Math.round(r * 100) / 100; })();
  const etape5 = (
    <Etape num={5} titre="Affectation du résultat (après l’assemblée)" fait={!!d.affectation?.date}>
      {!cloturee ? <div style={{ fontSize: 12, color: C.muted }}>Après la clôture : l’assemblée approuve les comptes (dans les 6 mois) et décide quoi faire du résultat.</div> : <>
        <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>{net > 0 ? `Bénéfice de ${m(net)} : réserve légale (5 % du bénéfice tant qu’elle n’atteint pas 10 % du capital), autres réserves, dividendes ; le reste va en report à nouveau.` : net < 0 ? `Perte de ${m(-net)} : elle va en report à nouveau (débiteur) et s’imputera sur les bénéfices futurs.` : "Résultat nul : rien à affecter."}</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 8 }}>
          <div><label style={libelle}>Date de l’assemblée</label><input data-testid="aff-date" type="date" style={champ} disabled={!peutModifier} value={aff.date} onChange={e => setAff({ ...aff, date: e.target.value })} /></div>
          {net > 0 && <>
            <div><label style={libelle}>Réserve légale</label><input data-testid="aff-reserve" style={champ} inputMode="decimal" disabled={!peutModifier} value={aff.reserve_legale} onChange={e => setAff({ ...aff, reserve_legale: e.target.value })} /></div>
            <div><label style={libelle}>Autres réserves</label><input data-testid="aff-autres" style={champ} inputMode="decimal" disabled={!peutModifier} value={aff.autres_reserves} onChange={e => setAff({ ...aff, autres_reserves: e.target.value })} /></div>
            <div><label style={libelle}>Dividendes</label><input data-testid="aff-dividendes" style={champ} inputMode="decimal" disabled={!peutModifier} value={aff.dividendes} onChange={e => setAff({ ...aff, dividendes: e.target.value })} /></div>
          </>}
        </div>
        {net > 0 && <div style={{ ...ligneTab, borderBottom: "none", marginTop: 6 }}><span>Report à nouveau</span><b data-testid="aff-report" style={{ color: rep < 0 ? C.red : C.text }}>{m(rep)}</b></div>}
        {peutModifier && net !== 0 && <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <button data-testid="aff-enregistrer" style={btn(C.gold, "#000")} disabled={envoi || !baseAJour} onClick={() => agir({ action: "affectation", ...aff }, "✅ Affectation enregistrée et passée en comptabilité")}>{d.affectation?.date ? "Modifier l’affectation" : "Enregistrer l’affectation"}</button>
          {d.affectation?.date && <button style={btn("transparent", C.red)} disabled={envoi} onClick={() => agir({ action: "affectation", supprimer: true }, "Affectation retirée")}>Retirer</button>}
        </div>}
        {d.affectation?.date && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>Écriture d’affectation passée au {dateFr(d.affectation.date)} ; l’assemblée est marquée faite dans le calendrier fiscal.</div>}
      </>}
    </Etape>
  );

  return <div>{entete}{etape1}{etape2}{etape3}{etape4}{etape5}</div>;
}
