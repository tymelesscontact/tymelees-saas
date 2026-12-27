"use client";
// Onglet « Achats » de la Comptabilité (etape 3a) : factures fournisseurs deposees, lues par le robot,
// verifiees par l'entreprise une fois par fournisseur, puis payees par le Wallet ou hors Wallet.
import { useState, useEffect, useRef, type CSSProperties } from "react";
import { C, fmt, Card, STitle, Pill, Inp, Sel, KPI, Tabs, TH, Td } from "../lib/ui";
import { FormulaireBien, actionImmo } from "./PageImmobilisations";
import { ressembleAUnBien } from "../lib/immobilisations";

type Achat = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Categorie = { id: string; libelle: string; nature: string; compte?: [string, string] };

const ACCEPT = ".pdf,.xml,image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,application/xml,text/xml";
const dateFr = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("fr-FR") : "—");
const aujourdhui = () => new Date().toISOString().slice(0, 10);

function etatPaiement(a: Achat): { code: "paye" | "prepare" | "a_payer" | null; texte: string } {
  const w = a.paiement_wallet;
  if (w && (w.statut === "viré" || w.statut === "confirmé")) return { code: "paye", texte: `Payée par le Wallet le ${dateFr(w.created_at)}` };
  if (a.statut === "payee") return { code: "paye", texte: `Payée hors Wallet le ${dateFr(a.date_paiement)}` };
  if (w && w.statut === "à_virer") return { code: "prepare", texte: "Virement préparé : à faire dans le Wallet" };
  if (a.statut === "validee" && Number(a.montant_ttc) > 0) return { code: "a_payer", texte: a.date_echeance ? `À payer avant le ${dateFr(a.date_echeance)}` : "À payer" };
  return { code: null, texte: "" };
}

function Statut({ a }: { a: Achat }) {
  const p = etatPaiement(a);
  if (a.statut === "a_verifier") return <Pill color={C.orange}>À vérifier</Pill>;
  if (a.statut === "rejetee") return <Pill color={C.muted}>Rejetée</Pill>;
  if (p.code === "paye") return <Pill color={C.green}>✓ Payée</Pill>;
  if (p.code === "prepare") return <Pill color={C.blue}>Virement préparé</Pill>;
  return <Pill color={C.green}>{a.valide_par ? "✓ Validée" : "✓ Validée par le robot"}</Pill>;
}

export function TabAchats({ showToast, activeCompany, onChange }: { showToast: (m: string) => void; activeCompany: any; onChange?: () => void }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const [achats, setAchats] = useState<Achat[]>([]);
  const [categories, setCategories] = useState<Categorie[]>([]);
  const [deviseDossier, setDeviseDossier] = useState("EUR");
  const [baseAJour, setBaseAJour] = useState(true);
  const [chargement, setChargement] = useState(true);
  const [filtre, setFiltre] = useState("a_verifier");
  const [ouvert, setOuvert] = useState<string | null>(null);
  const [form, setForm] = useState<Achat>({});
  const [depots, setDepots] = useState(0);
  const [occupe, setOccupe] = useState(false);
  const [survol, setSurvol] = useState(false);
  const [datePaiement, setDatePaiement] = useState(aujourdhui());
  const [adresse, setAdresse] = useState("");
  // Immobilisations (etape 3d) : biens relies aux factures, types de biens, formulaire « Immobiliser »
  const [biens, setBiens] = useState<Record<string, Achat>>({});
  const [catsImmo, setCatsImmo] = useState<any[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [formImmo, setFormImmo] = useState<Achat | null>(null);
  const fichierRef = useRef<HTMLInputElement>(null);
  // Une reponse arrivee apres un changement de societe est ignoree
  const societe = useRef("");
  useEffect(() => { societe.current = activeCompany?.id || ""; }, [activeCompany?.id]);

  const charger = async () => {
    const pour = activeCompany?.id || "";
    try {
      const r = await fetch(`/api/achats?action=list${pour ? `&company_id=${pour}` : ""}`);
      const d = await r.json().catch(() => ({}));
      if (societe.current !== pour) return;
      if (!r.ok) { showToast(`❌ ${d.error || "Achats indisponibles"}`); return; }
      setAchats(d.achats || []);
      setCategories(d.categories || []);
      setDeviseDossier(d.devise || "EUR");
      setBaseAJour(d.base_a_jour !== false);
      fetch(`/api/immobilisations${pour ? `?company_id=${pour}` : ""}`).then(x => x.json()).then(x => { if (societe.current !== pour) return; setBiens(Object.fromEntries((x.immobilisations || []).filter((i: Achat) => i.achat_id).map((i: Achat) => [i.achat_id, i]))); setCatsImmo(x.categories || []); }).catch(() => {});
      fetch(`/api/achats?action=adresse${pour ? `&company_id=${pour}` : ""}`).then(x => x.json()).then(x => { if (societe.current === pour) setAdresse(x.adresse || ""); }).catch(() => {});
    } catch { if (societe.current === pour) showToast("❌ Achats indisponibles"); }
    if (societe.current === pour) setChargement(false);
  };
  // Changement de societe : l'onglet est recree (cle = societe, voir PageCompta), tout repart de zero
  useEffect(() => { Promise.resolve().then(charger); }, [activeCompany?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const remplacer = (a: Achat) => setAchats(l => l.map(x => (x.id === a.id ? a : x)));
  const ouvrir = (a: Achat) => {
    if (ouvert === a.id) { setOuvert(null); return; }
    setOuvert(a.id);
    setForm({
      fournisseur_nom: a.fournisseur_nom || "", numero: a.numero || "", date_facture: a.date_facture || "", date_echeance: a.date_echeance || "",
      type_document: a.type_document || "facture", devise: a.devise || deviseDossier,
      montant_ht: a.montant_ht == null ? "" : String(Math.abs(Number(a.montant_ht))), montant_tva: a.montant_tva == null ? "" : String(Math.abs(Number(a.montant_tva))),
      montant_ttc: a.montant_ttc == null ? "" : String(Math.abs(Number(a.montant_ttc))),
      categorie: a.categorie || "autre", compte_charge: a.compte_charge || "", nature: a.nature || "services",
    });
    setDatePaiement(aujourdhui());
  };

  const deposer = async (fichiers: FileList | File[] | null) => {
    const liste = Array.from(fichiers || []);
    if (!liste.length) return;
    const pour = activeCompany?.id || "";
    setDepots(liste.length);
    let ok = 0, auto = 0;
    for (const f of liste) {
      const fd = new FormData();
      fd.append("fichier", f);
      if (pour) fd.append("company_id", pour);
      try {
        const r = await fetch("/api/achats", { method: "POST", body: fd });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) showToast(`❌ ${f.name} : ${d.error || "dépôt impossible"}`);
        else { ok++; if (d.achat?.statut === "validee") auto++; }
      } catch { showToast(`❌ ${f.name} : dépôt impossible`); }
      setDepots(n => Math.max(0, n - 1));
    }
    if (fichierRef.current) fichierRef.current.value = "";
    if (ok) {
      showToast(`✅ ${ok} facture(s) reçue(s)${auto ? ` — ${auto} validée(s) par le robot` : ""}${ok - auto ? ` — ${ok - auto} à vérifier` : ""}`);
      await charger();
      if (auto) onChange?.();
      setFiltre(ok - auto ? "a_verifier" : "toutes");
    }
  };

  const agir = async (a: Achat, action: string, extra: Record<string, unknown> = {}) => {
    if (occupe) return;
    setOccupe(true);
    try {
      const r = await fetch("/api/achats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id: a.id, company_id: activeCompany?.id || null, ...extra }) });
      const d = await r.json().catch(() => ({}));
      if (r.status === 409 && d.doublon && action === "valider" && !extra.confirmer_doublon) {
        setOccupe(false);
        if (window.confirm(`${d.error}\n\nValider quand même ?`)) return agir(a, action, { ...extra, confirmer_doublon: true });
        return;
      }
      if (!r.ok) { showToast(`❌ ${d.error || "Action impossible"}`); return; }
      if (action === "supprimer") { setAchats(l => l.filter(x => x.id !== a.id)); setOuvert(null); }
      else if (d.achat) remplacer(d.achat);
      const messages: Record<string, string> = {
        modifier: "✅ Modifications enregistrées", valider: "✅ Facture validée et comptabilisée — le robot retient ce compte pour ce fournisseur",
        remettre: "↩ Facture remise à vérifier", rejeter: "Facture rejetée (hors comptabilité)", supprimer: "Facture supprimée",
        payer_hors_wallet: "✅ Paiement enregistré — à pointer avec le relevé bancaire", annuler_paiement: "↩ Paiement annulé",
        preparer_virement: d.sans_iban ? "✅ Virement préparé dans le Wallet — IBAN du fournisseur à compléter" : "✅ Virement préparé dans le Wallet : exécutez-le depuis votre banque puis marquez-le viré",
      };
      showToast(messages[action] || "✅ Fait");
      if (action === "valider" || action === "rejeter" || action === "supprimer") setOuvert(null);
      if (action !== "modifier") onChange?.();
    } catch { showToast("❌ Action impossible"); }
    finally { setOccupe(false); }
  };

  const voirFichier = async (a: Achat) => {
    const w = window.open("", "_blank");
    try {
      const r = await fetch(`/api/achats?action=fichier&id=${a.id}${activeCompany?.id ? `&company_id=${activeCompany.id}` : ""}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.url) { w?.close(); return showToast(`❌ ${d.error || "Fichier indisponible"}`); }
      if (w) w.location.href = d.url; else window.location.href = d.url;
    } catch { w?.close(); showToast("❌ Fichier indisponible"); }
  };

  const champs = () => {
    const c: Achat = { ...form };
    const cat = categories.find(x => x.id === c.categorie);
    // Compte saisi a la main seulement s'il differe du compte de la categorie
    if (cat?.compte && c.compte_charge === cat.compte[0]) delete c.compte_charge;
    return c;
  };

  const visibles = achats.filter(a => {
    const p = etatPaiement(a).code;
    if (filtre === "a_verifier") return a.statut === "a_verifier";
    if (filtre === "a_payer") return p === "a_payer" || p === "prepare";
    if (filtre === "payees") return p === "paye";
    if (filtre === "rejetees") return a.statut === "rejetee";
    return true;
  });
  const nb = (f: string) => achats.filter(a => {
    const p = etatPaiement(a).code;
    return f === "a_verifier" ? a.statut === "a_verifier" : f === "a_payer" ? (p === "a_payer" || p === "prepare") : f === "payees" ? p === "paye" : f === "rejetees" ? a.statut === "rejetee" : true;
  }).length;
  const aPayer = achats.filter(a => ["a_payer", "prepare"].includes(String(etatPaiement(a).code))).reduce((s, a) => s + Number(a.montant_ttc || 0), 0);
  const enRetard = achats.filter(a => etatPaiement(a).code === "a_payer" && a.date_echeance && a.date_echeance < aujourdhui()).length;
  const parRobot = achats.filter(a => (a.statut === "validee" || a.statut === "payee") && !a.valide_par).length;
  const comptabilisees = achats.filter(a => a.statut === "validee" || a.statut === "payee").length;
  const libCat = (id: string) => categories.find(c => c.id === id)?.libelle || id;
  const champ = (cle: string, label: string, type = "text", props: Record<string, unknown> = {}) => (
    <div><div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>{label}</div>
      <Inp type={type} value={form[cle] ?? ""} onChange={(e: any) => setForm(f => ({ ...f, [cle]: e.target.value }))} {...props} /></div> // eslint-disable-line @typescript-eslint/no-explicit-any
  );

  const agirImmo = async (corps: Record<string, unknown>, message: string) => {
    if (occupe) return;
    setOccupe(true);
    const { ok, data } = await actionImmo({ ...corps, company_id: activeCompany?.id || null });
    setOccupe(false);
    if (!ok) { showToast(`❌ ${data.error || "Action impossible"}`); return; }
    showToast(message);
    setFormImmo(null);
    await charger();
    onChange?.();
  };
  // Bien durable : immobiliser la facture (amortie chaque mois), ou dire que c'est bien une charge
  // Appele comme une fonction (pas un composant) : les champs gardent le focus pendant la saisie
  const blocImmo = (a: Achat) => {
    const b = biens[a.id];
    const cadre: CSSProperties = { marginTop: 12, paddingTop: 10, borderTop: `1px solid ${C.border}`, fontSize: 12, color: C.text };
    if (b?.statut === "ecartee") return <div style={cadre}>Marquée comme une charge (pas un bien durable). <button disabled={occupe} onClick={() => agirImmo({ action: "supprimer", id: b.id }, "↩ Choix annulé")} style={{ ...btn("transparent", C.muted), padding: "3px 8px", marginLeft: 6 }}>Annuler ce choix</button></div>;
    if (b) return <div style={cadre} data-testid="achat-immobilise">🏗️ <b>Immobilisée</b> : {b.libelle}, amortie sur {Number(b.duree_mois) % 12 === 0 ? `${Number(b.duree_mois) / 12} an(s)` : `${b.duree_mois} mois`} ({b.mode === "degressif" ? "dégressif" : "linéaire"}) · valeur restante {fmt(Number(b.situation?.vnc || 0), deviseDossier)}. Détail dans l’onglet Immobilisations.</div>;
    const suggere = ressembleAUnBien({ ...a, devise: a.devise || deviseDossier });
    if (formImmo?.achat_id !== a.id) return <div style={cadre}>
      {suggere && <div style={{ color: C.blue, marginBottom: 6 }}>ℹ️ Ce gros achat ressemble à un bien durable : il devrait être immobilisé et amorti sur plusieurs années, pas compté en dépense d’un coup.</div>}
      <button disabled={occupe} data-testid="immobiliser" onClick={() => setFormImmo({ achat_id: a.id, libelle: `${a.fournisseur_nom || "Bien"}${a.numero ? " — " + a.numero : ""}`, date_mise_en_service: a.date_facture || aujourdhui(), mode: "lineaire" })} style={btn(suggere ? C.gold : "transparent", suggere ? "#000" : C.text)}>🏗️ Immobiliser ce bien</button>
      {suggere && <button disabled={occupe} onClick={() => agirImmo({ action: "ecarter", achat_id: a.id }, "✅ Noté : c’est une charge")} style={{ ...btn("transparent", C.muted), marginLeft: 8 }}>C’est bien une charge</button>}
    </div>;
    return <div style={cadre}>
      <div style={{ fontWeight: 700, marginBottom: 8 }}>Immobiliser : valeur {fmt(Number(a.montant_ht ?? 0), a.devise || deviseDossier)} HT, reprise de la facture</div>
      <FormulaireBien categories={catsImmo} valeur={formImmo!} onChange={setFormImmo} depuisAchat devise={deviseDossier} />
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button disabled={occupe} data-testid="confirmer-immo" onClick={() => agirImmo({ action: "creer", achat_id: a.id, champs: { ...formImmo, achat_id: undefined } }, "✅ Bien immobilisé — le robot l’amortit chaque mois")} style={btn(C.gold, "#000")}>Immobiliser</button>
        <button disabled={occupe} onClick={() => setFormImmo(null)} style={btn("transparent", C.muted)}>Annuler</button>
      </div>
    </div>;
  };

  if (!baseAJour) return <Card><STitle>🧾 Factures fournisseurs</STitle>
    <div style={{ fontSize: 12, color: C.orange }}>La base de données doit être mise à jour (script SQL « factures fournisseurs ») avant d’utiliser les achats.</div></Card>;

  return <div style={{ display: "grid", gap: 12 }}>
    <Card>
      <STitle>🧾 Factures fournisseurs</STitle>
      <div style={{ fontSize: 11, color: C.muted, marginBottom: 12 }}>
        Déposez vos factures d’achat. Le robot lit exactement les factures électroniques (Factur-X, UBL, CII) et lit les autres avec l’IA.
        Il valide seul une facture seulement si tout est lu, cohérent, sans doublon, et que vous avez déjà choisi le compte de ce fournisseur une fois.
      </div>
      <div
        onDragOver={e => { e.preventDefault(); setSurvol(true); }} onDragLeave={() => setSurvol(false)}
        onDrop={e => { e.preventDefault(); setSurvol(false); deposer(e.dataTransfer.files); }}
        onClick={() => !depots && fichierRef.current?.click()}
        style={{ border: `2px dashed ${survol ? C.gold : C.border}`, borderRadius: 10, padding: 22, textAlign: "center", cursor: depots ? "wait" : "pointer", background: survol ? C.card2 : "transparent" }}>
        <div style={{ fontSize: 13, color: C.text, fontWeight: 600 }}>{depots ? `Lecture en cours… (${depots} restante(s))` : "📥 Déposer des factures"}</div>
        <div style={{ fontSize: 11, color: C.muted, marginTop: 4 }}>Glissez vos fichiers ici ou cliquez · PDF, photo (JPG, PNG, HEIC) ou XML · 4 Mo maximum par fichier</div>
        <input ref={fichierRef} type="file" multiple accept={ACCEPT} style={{ display: "none" }} onChange={e => deposer(e.target.files)} data-testid="depot-achats" />
      </div>
      {adresse && <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 10, fontSize: 11, color: C.muted }}>
        <span>📧 Ou transférez vos factures par email à</span>
        <code data-testid="adresse-achats" style={{ fontSize: 11, color: C.text, background: C.card2, padding: "3px 6px", borderRadius: 6, wordBreak: "break-all" }}>{adresse}</code>
        <button type="button" onClick={() => { navigator.clipboard?.writeText(adresse).then(() => showToast("✅ Adresse copiée"), () => showToast("❌ Copie impossible")); }}
          style={{ fontSize: 11, padding: "3px 8px", borderRadius: 6, border: `1px solid ${C.border}`, background: "transparent", color: C.text, cursor: "pointer" }}>Copier</button>
        <span>· donnez-la à vos fournisseurs : chaque pièce jointe arrive ici, lue et contrôlée comme un dépôt.</span>
      </div>}
    </Card>

    <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 10 }}>
      <KPI label="À vérifier" val={String(nb("a_verifier"))} color={nb("a_verifier") ? C.orange : C.green} />
      <KPI label="Reste à payer" val={fmt(aPayer, deviseDossier)} sub={enRetard ? `${enRetard} en retard` : undefined} color={enRetard ? C.red : C.gold} />
      <KPI label="Comptabilisées" val={String(comptabilisees)} color={C.blue} />
      <KPI label="Validées par le robot" val={String(parRobot)} color={C.green} />
    </div>

    <Card>
      <div style={{ marginBottom: 12 }}><Tabs tabs={[
        { id: "a_verifier", label: `À vérifier (${nb("a_verifier")})` }, { id: "a_payer", label: `À payer (${nb("a_payer")})` },
        { id: "payees", label: `Payées (${nb("payees")})` }, { id: "rejetees", label: `Rejetées (${nb("rejetees")})` }, { id: "toutes", label: `Toutes (${achats.length})` },
      ]} active={filtre} onChange={setFiltre} /></div>
      {chargement ? <div style={{ fontSize: 11, color: C.muted }}>Chargement…</div>
        : !visibles.length ? <div style={{ fontSize: 12, color: C.muted, padding: 12 }}>{achats.length ? "Aucune facture dans cette liste." : "Aucune facture fournisseur pour l’instant : déposez la première ci-dessus."}</div>
          : <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><TH>Date</TH><TH>Fournisseur</TH><TH>N°</TH><TH>Compte</TH><TH style={{ textAlign: "right" }}>HT</TH><TH style={{ textAlign: "right" }}>TVA</TH><TH style={{ textAlign: "right" }}>TTC</TH><TH>Statut</TH></tr></thead>
            <tbody>{visibles.map(a => {
              const p = etatPaiement(a);
              const ouverte = ouvert === a.id;
              return [<tr key={a.id} onClick={() => ouvrir(a)} style={{ cursor: "pointer", background: ouverte ? C.card2 : "transparent" }} data-testid="ligne-achat">
                <Td>{dateFr(a.date_facture)}</Td>
                <Td><div style={{ fontWeight: 600 }}>{a.fournisseur_nom || "Fournisseur non lu"}</div>
                  <div style={{ fontSize: 10, color: C.muted }}>{a.lecture === "xml" ? "Facture électronique · lecture exacte" : a.lecture === "ia" ? `Lu par l’IA · ${a.confiance ?? 0} %` : "Saisie manuelle"}{a.type_document === "avoir" ? " · Avoir" : ""}</div></Td>
                <Td>{a.numero || "—"}</Td>
                <Td><div style={{ fontSize: 11 }}>{a.compte_charge || "—"}</div><div style={{ fontSize: 10, color: C.muted }}>{libCat(a.categorie)}</div></Td>
                <Td style={{ textAlign: "right" }}>{a.montant_ht == null ? "—" : fmt(Number(a.montant_ht), a.devise)}</Td>
                <Td style={{ textAlign: "right" }}>{a.montant_tva == null ? "—" : fmt(Number(a.montant_tva), a.devise)}</Td>
                <Td style={{ textAlign: "right", fontWeight: 600 }}>{a.montant_ttc == null ? "—" : fmt(Number(a.montant_ttc), a.devise)}</Td>
                <Td><Statut a={a} />{p.texte && <div style={{ fontSize: 10, color: p.code === "a_payer" && a.date_echeance && a.date_echeance < aujourdhui() ? C.red : C.muted, marginTop: 2 }}>{p.texte}</div>}</Td>
              </tr>,
              ouverte && <tr key={a.id + "-d"}><td colSpan={8} style={{ padding: 14, background: C.card2, borderBottom: `1px solid ${C.border}` }}>
                {(a.raisons || []).length > 0 && <div style={{ marginBottom: 10, fontSize: 11, color: C.orange }}>
                  <b>Pourquoi le robot n’a pas validé seul :</b><ul style={{ margin: "4px 0 0 16px", padding: 0 }}>{(a.raisons || []).map((r: string, i: number) => <li key={i}>{r}</li>)}</ul></div>}
                {a.statut === "a_verifier" ? <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8 }}>
                    {champ("fournisseur_nom", "Fournisseur")}{champ("numero", "N° de facture")}{champ("date_facture", "Date de facture", "date")}{champ("date_echeance", "Échéance", "date")}
                    <div><div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>Type</div><Sel value={form.type_document} onChange={(e: any) => setForm(f => ({ ...f, type_document: e.target.value }))} style={{ width: "100%" }}><option value="facture">Facture</option><option value="avoir">Avoir</option></Sel></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                    {champ("montant_ht", "Montant HT", "number", { step: "0.01", min: "0" })}{champ("montant_tva", "TVA", "number", { step: "0.01", min: "0" })}{champ("montant_ttc", "Montant TTC", "number", { step: "0.01", min: "0" })}
                    <div style={{ gridColumn: "span 2" }}><div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>Catégorie de dépense</div>
                      <Sel value={form.categorie} onChange={(e: any) => { const c = categories.find(x => x.id === e.target.value); setForm(f => ({ ...f, categorie: e.target.value, compte_charge: c?.compte?.[0] || f.compte_charge, nature: c?.nature || f.nature })); }} style={{ width: "100%" }}> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                        {categories.map(c => <option key={c.id} value={c.id}>{c.libelle}{c.compte ? ` — ${c.compte[0]}` : ""}</option>)}</Sel></div>
                    {champ("compte_charge", "Compte (modifiable par votre comptable)")}
                    <div><div style={{ fontSize: 10, color: C.muted, marginBottom: 3 }}>Nature (règle de TVA)</div><Sel value={form.nature} onChange={(e: any) => setForm(f => ({ ...f, nature: e.target.value }))} style={{ width: "100%" }}><option value="services">Services (TVA déductible au paiement)</option><option value="biens">Biens (TVA déductible à la facture)</option></Sel></div> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                  </div>
                  {Number(form.montant_ht) > 500 && ["petit_equipement", "fournitures", "autre"].includes(form.categorie) && <div style={{ marginTop: 8, fontSize: 11, color: C.blue }}>ℹ️ Plus de 500 € HT : s’il s’agit d’un bien durable (ordinateur, mobilier, machine), il devrait être immobilisé et amorti. Votre comptable confirmera.</div>}
                  <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                    <button disabled={occupe} onClick={() => agir(a, "valider", { champs: champs() })} style={btn(C.gold, "#000")} data-testid="valider-achat">✓ Valider et comptabiliser</button>
                    <button disabled={occupe} onClick={() => agir(a, "modifier", { champs: champs() })} style={btn("transparent", C.text)}>Enregistrer sans valider</button>
                    <button disabled={occupe} onClick={() => voirFichier(a)} style={btn("transparent", C.text)}>📄 Voir la facture</button>
                    <button disabled={occupe} onClick={() => agir(a, "rejeter")} style={btn("transparent", C.muted)}>Rejeter (pas une facture de l’entreprise)</button>
                    <button disabled={occupe} onClick={() => window.confirm("Supprimer cette facture et son fichier ?") && agir(a, "supprimer")} style={btn("transparent", C.red)}>Supprimer</button>
                  </div>
                </> : <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8, fontSize: 12, color: C.text }}>
                    <div><span style={{ color: C.muted }}>Échéance : </span>{dateFr(a.date_echeance)}</div>
                    <div><span style={{ color: C.muted }}>Compte : </span>{a.compte_charge} {a.lib_compte || ""}</div>
                    <div><span style={{ color: C.muted }}>Nature : </span>{a.nature === "biens" ? "Biens" : "Services"}</div>
                    <div><span style={{ color: C.muted }}>IBAN : </span>{a.fournisseur_iban || "non renseigné"}</div>
                    <div style={{ gridColumn: "span 4", color: C.muted, fontSize: 11 }}>{a.statut === "rejetee" ? "Rejetée : hors comptabilité." : a.valide_par ? `Validée le ${dateFr(a.valide_le)}.` : `Validée par le robot le ${dateFr(a.valide_le)} (règle connue pour ce fournisseur, lecture complète et cohérente).`}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
                    <button disabled={occupe} onClick={() => voirFichier(a)} style={btn("transparent", C.text)}>📄 Voir la facture</button>
                    {p.code === "a_payer" && <>
                      <button disabled={occupe} onClick={() => agir(a, "preparer_virement")} style={btn(C.gold, "#000")}>💸 Préparer le virement (Wallet)</button>
                      <span style={{ fontSize: 11, color: C.muted }}>ou déjà payée le</span>
                      <input type="date" value={datePaiement} max={aujourdhui()} onChange={e => setDatePaiement(e.target.value)} style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 6, color: C.text, padding: "5px 8px", fontSize: 12 }} />
                      <button disabled={occupe} onClick={() => agir(a, "payer_hors_wallet", { date_paiement: datePaiement })} style={btn("transparent", C.text)}>Marquer payée</button>
                    </>}
                    {a.statut === "payee" && <button disabled={occupe} onClick={() => agir(a, "annuler_paiement")} style={btn("transparent", C.muted)}>Annuler le paiement</button>}
                    {(a.statut === "validee" || a.statut === "rejetee") && !a.paiement_wallet && <button disabled={occupe} onClick={() => agir(a, "remettre")} style={btn("transparent", C.muted)}>↩ Remettre à vérifier</button>}
                    {a.statut === "rejetee" && <button disabled={occupe} onClick={() => window.confirm("Supprimer cette facture et son fichier ?") && agir(a, "supprimer")} style={btn("transparent", C.red)}>Supprimer</button>}
                  </div>
                  {(a.statut === "validee" || a.statut === "payee") && a.type_document !== "avoir" && Number(a.montant_ttc) > 0 && blocImmo(a)}
                </>}
              </td></tr>];
            })}</tbody></table></div>}
    </Card>
  </div>;
}

function btn(bg: string, color: string): CSSProperties {
  return { background: bg, color, border: `1px solid ${bg === "transparent" ? C.border : bg}`, borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" };
}
