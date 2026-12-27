"use client";
// Onglet « Banque » de la Comptabilité (etape 3b) : comptes bancaires de l'entreprise (les IBAN
// enregistres, modifiables), lecture directe par connexion agreee, import de releve en secours,
// et pointage : le robot relie chaque mouvement a sa facture, et explique pourquoi.
import { useState, useEffect, useRef } from "react";
import { C, fmt, Card, STitle, Pill, Inp, Sel, KPI, Tabs, TH, Td } from "../lib/ui";

type L = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const dateFr = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("fr-FR") : "—");
const quand = (d?: string | null) => (d ? new Date(d).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "jamais");
const masque = (iban?: string) => { const s = String(iban || "").replace(/\s/g, ""); return s.length > 8 ? `${s.slice(0, 4)} •••• ${s.slice(-4)}` : s; };
const PAYS = [["FR", "France"], ["BE", "Belgique"], ["LU", "Luxembourg"], ["ES", "Espagne"], ["IT", "Italie"], ["DE", "Allemagne"], ["NL", "Pays-Bas"], ["PT", "Portugal"], ["IE", "Irlande"], ["AT", "Autriche"], ["FI", "Finlande"], ["SE", "Suède"], ["DK", "Danemark"], ["NO", "Norvège"], ["PL", "Pologne"], ["LT", "Lituanie"], ["LV", "Lettonie"], ["EE", "Estonie"]];
const SANS_DOC = ["Virement entre mes comptes", "Frais bancaires", "Apport ou prêt", "Impôts ou cotisations", "Paiement de TVA", "Paiement d’impôt sur les sociétés", "Salaire", "Remboursement personnel"];
const NOMS_DOC: Record<string, string> = { facture: "Facture client", achat: "Facture fournisseur", wallet: "Paiement Wallet" };
const bouton = (couleur: string, plein = false) => ({ background: plein ? couleur : "transparent", color: plein ? "#000" : couleur, border: `1px solid ${couleur}`, borderRadius: 6, padding: "4px 10px", fontSize: 11, cursor: "pointer", fontFamily: "inherit", fontWeight: 600 as const });

export function TabBanque({ showToast, activeCompany, onChange }: { showToast: (m: string) => void; activeCompany: any; onChange?: () => void }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const [d, setD] = useState<L>({ comptes: [], connexions: [], lignes: [], base_a_jour: true, configure: false });
  const [chargement, setChargement] = useState(true);
  const [occupe, setOccupe] = useState("");
  const [filtre, setFiltre] = useState("a_pointer");
  const [compteFiltre, setCompteFiltre] = useState("");
  const [edition, setEdition] = useState<L | null>(null);
  const [pays, setPays] = useState("FR");
  const [banques, setBanques] = useState<L[] | null>(null);
  const [recherche, setRecherche] = useState("");
  const [compteReleve, setCompteReleve] = useState("");
  const [choix, setChoix] = useState<{ ligne: string; candidats: L[] } | null>(null);
  const [sansDoc, setSansDoc] = useState<{ ligne: string; note: string } | null>(null);
  const fichierRef = useRef<HTMLInputElement>(null);
  const societe = useRef("");
  useEffect(() => { societe.current = activeCompany?.id || ""; }, [activeCompany?.id]);
  const cid = activeCompany?.id || null;
  const qs = cid ? `&company_id=${cid}` : "";

  const charger = async () => {
    const pour = cid || "";
    try {
      const r = await fetch(`/api/banque?action=list${qs}`);
      const x = await r.json().catch(() => ({}));
      if (societe.current !== pour) return;
      if (!r.ok) showToast(`❌ ${x.error || "Banque indisponible"}`);
      else setD(x);
    } catch { if (societe.current === pour) showToast("❌ Banque indisponible"); }
    if (societe.current === pour) setChargement(false);
  };
  useEffect(() => { Promise.resolve().then(charger); }, [cid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!d.configure || !d.gestion) return;
    let actif = true;
    Promise.resolve().then(() => { if (actif) setBanques(null); });
    fetch(`/api/banque?action=banques&pays=${pays}${qs}`).then(r => r.json()).then(x => { if (actif) setBanques(x.banques || []); }).catch(() => { if (actif) setBanques([]); });
    return () => { actif = false; };
  }, [pays, d.configure, d.gestion]); // eslint-disable-line react-hooks/exhaustive-deps

  const poster = async (action: string, extra: L = {}, message = "") => {
    setOccupe(action + (extra.ligne_id || extra.id || ""));
    try {
      const r = await fetch("/api/banque", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, company_id: cid, ...extra }) });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(`❌ ${x.error || "Action impossible"}`); return null; }
      if (message) showToast(message);
      await charger();
      onChange?.();
      return x;
    } catch { showToast("❌ Action impossible pour le moment"); return null; }
    finally { setOccupe(""); }
  };

  const connecter = async (banque: string) => {
    const x = await poster("connecter", { banque, pays });
    if (x?.url) window.location.assign(x.url);
  };
  const synchroniser = async () => {
    const x = await poster("synchroniser");
    if (x) showToast(x.erreurs?.length ? `⚠️ ${x.erreurs.join(" · ")}` : `✅ ${x.nouveaux} nouveau(x) mouvement(s), ${x.auto} pointé(s) par le robot`);
  };
  const importer = async (f: File | undefined) => {
    if (!f) return;
    setOccupe("import");
    try {
      const fd = new FormData();
      fd.append("fichier", f);
      if (cid) fd.append("company_id", cid);
      if (compteReleve) fd.append("compte_id", compteReleve);
      const r = await fetch("/api/banque", { method: "POST", body: fd });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) showToast(`❌ ${x.error || "Import impossible"}`);
      else { showToast(`✅ ${x.nouveaux} mouvement(s) ajouté(s)${x.doublons ? `, ${x.doublons} déjà connu(s)` : ""}, ${x.auto} pointé(s) par le robot`); await charger(); onChange?.(); }
    } catch { showToast("❌ Import impossible pour le moment"); }
    finally { setOccupe(""); if (fichierRef.current) fichierRef.current.value = ""; }
  };
  const autres = async (ligne: string) => {
    if (choix?.ligne === ligne) { setChoix(null); return; }
    const r = await fetch(`/api/banque?action=candidats&ligne_id=${ligne}${qs}`);
    const x = await r.json().catch(() => ({}));
    setChoix({ ligne, candidats: x.candidats || [] });
  };
  const enregistrerCompte = async () => {
    if (!edition) return;
    const { id, compteOrigine, ...champs } = edition;
    // Numero comptable envoye seulement s'il a change
    if (!id || champs.compte_comptable === compteOrigine) delete champs.compte_comptable;
    const x = await poster(id ? "modifier_compte" : "ajouter_compte", id ? { id, ...champs } : champs, id ? "✅ Compte modifié" : "✅ Compte ajouté");
    if (x) setEdition(null);
  };

  if (chargement) return <Card><div style={{ fontSize: 12, color: C.muted }}>Chargement de la banque…</div></Card>;
  if (!d.base_a_jour) return <Card><STitle>🏦 Banque</STitle><div style={{ fontSize: 12, color: C.orange }}>La base de données doit être mise à jour (script « banque » de l’étape 3b) avant d’utiliser la banque.</div></Card>;

  const comptes: L[] = d.comptes || [];
  const connexions = new Map<string, L>((d.connexions || []).map((c: L) => [c.id, c]));
  const lignes: L[] = (d.lignes || []).filter((l: L) => !compteFiltre || l.compte_id === compteFiltre);
  const visibles = lignes.filter(l => filtre === "toutes" || l.statut === filtre);
  const aPointer = lignes.filter(l => l.statut === "a_pointer");
  const robot = lignes.filter(l => l.statut === "pointee" && l.pointe_par === "robot").length;
  const devise = d.devise || "EUR";
  const soldeBanque = comptes.filter(c => c.actif !== false && c.solde_banque != null).reduce((a, c) => a + Number(c.solde_banque), 0);
  const connectes = comptes.filter(c => c.connexion_id && c.compte_externe_uid);
  const banquesVues = (banques || []).filter(b => !recherche || b.nom.toLowerCase().includes(recherche.toLowerCase())).slice(0, 12);

  return <div style={{ display: "grid", gap: 12 }}>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10 }}>
      <KPI label="À pointer" val={aPointer.length} sub={aPointer.length ? "mouvements sans document" : "tout est relié"} color={aPointer.length ? C.orange : C.green} icon="🔎" />
      <KPI label="Pointés par le robot" val={robot} sub="sans intervention" color={C.green} icon="🤖" />
      <KPI label="Solde lu à la banque" val={connectes.length ? fmt(soldeBanque, devise) : "—"} sub={connectes.length ? `${connectes.length} compte(s) connecté(s)` : "aucun compte connecté"} color={C.gold} icon="🏦" />
    </div>

    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <STitle>🏦 Mes comptes bancaires</STitle>
        <div style={{ display: "flex", gap: 6 }}>
          {connectes.length > 0 && <button style={bouton(C.gold, true)} disabled={!!occupe} onClick={synchroniser}>{occupe === "synchroniser" ? "Lecture…" : "🔄 Lire la banque maintenant"}</button>}
          {d.gestion && <button style={bouton(C.gold)} onClick={() => setEdition({ libelle: "", banque: "", iban: "", bic: "", devise })}>+ Ajouter un compte</button>}
        </div>
      </div>
      {!comptes.length && <div style={{ fontSize: 12, color: C.muted, marginBottom: 8 }}>Aucun compte pour l’instant. Connectez votre banque ci-dessous, ou ajoutez votre IBAN puis importez un relevé.</div>}
      {comptes.map(c => {
        const cx = c.connexion_id ? connexions.get(c.connexion_id) : null;
        const etat = c.actif === false ? [C.muted, "Fermé"] : cx?.statut === "active" && c.compte_externe_uid ? [C.green, "● Connecté"] : cx && ["expiree", "erreur"].includes(cx.statut) ? [C.orange, "À reconnecter"] : [C.muted, "Relevé manuel"];
        return <div key={c.id} style={{ background: C.card2, border: `1px solid ${C.border}`, borderRadius: 8, padding: 10, marginBottom: 8, opacity: c.actif === false ? 0.6 : 1 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{c.libelle || c.banque || "Compte"} {c.principal && <Pill color={C.gold}>Principal</Pill>} <Pill color={etat[0]}>{etat[1]}</Pill></div>
              <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>{[c.banque, masque(c.iban), c.devise, c.compte_comptable ? `compte ${c.compte_comptable} en compta` : null].filter(Boolean).join(" · ")}</div>
              {cx && <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>Dernière lecture : {quand(c.derniere_synchro || cx.derniere_synchro)}{cx.valide_jusqu ? ` · accord valable jusqu’au ${dateFr(cx.valide_jusqu)}` : ""}{cx.derniere_erreur && cx.statut !== "active" ? ` · ${cx.derniere_erreur}` : ""}</div>}
            </div>
            <div style={{ textAlign: "right" }}>
              {c.solde_banque != null && <div style={{ fontSize: 15, fontWeight: 700, color: C.text }}>{fmt(Number(c.solde_banque), c.devise || devise)}</div>}
              {c.solde_le && <div style={{ fontSize: 10, color: C.muted }}>solde au {quand(c.solde_le)}</div>}
            </div>
          </div>
          {d.gestion && <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
            <button style={bouton(C.blue)} onClick={() => setEdition({ id: c.id, libelle: c.libelle || "", banque: c.banque || "", iban: c.iban || "", bic: c.bic || "", devise: c.devise || "EUR", principal: !!c.principal, compte_comptable: c.compte_comptable || "", compteOrigine: c.compte_comptable || "" })}>✏️ Modifier</button>
            {c.actif !== false && !c.principal && <button style={bouton(C.gold)} onClick={() => poster("modifier_compte", { id: c.id, principal: true }, "✅ Compte principal : il sera indiqué sur vos factures")}>★ Mettre en principal</button>}
            {cx?.statut === "active" && <button style={bouton(C.muted)} onClick={() => poster("deconnecter", { connexion_id: cx.id }, "✅ Banque déconnectée : Xyra ne lit plus ce compte")}>Déconnecter</button>}
            <button style={bouton(c.actif === false ? C.green : C.red)} onClick={() => poster(c.actif === false ? "rouvrir_compte" : "fermer_compte", { id: c.id }, c.actif === false ? "✅ Compte rouvert" : "✅ Compte fermé : son historique est gardé")}>{c.actif === false ? "Rouvrir" : "Fermer le compte"}</button>
          </div>}
        </div>;
      })}
      {edition && <div style={{ background: C.card2, border: `1px solid ${C.gold}55`, borderRadius: 8, padding: 10, marginTop: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 8 }}>{edition.id ? "Modifier le compte" : "Nouveau compte"}</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <Inp value={edition.libelle} onChange={(e: any) => setEdition({ ...edition, libelle: e.target.value })} placeholder="Nom du compte (ex. Compte pro)" /> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
          <Inp value={edition.banque} onChange={(e: any) => setEdition({ ...edition, banque: e.target.value })} placeholder="Banque" /> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
          <Inp value={edition.iban} onChange={(e: any) => setEdition({ ...edition, iban: e.target.value })} placeholder="IBAN" /> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
          <Inp value={edition.bic} onChange={(e: any) => setEdition({ ...edition, bic: e.target.value })} placeholder="BIC (facultatif)" /> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
          {edition.id && <Inp value={edition.compte_comptable} onChange={(e: any) => setEdition({ ...edition, compte_comptable: e.target.value })} placeholder="Compte en comptabilité (ex. 512100)" />} {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
        </div>
        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
          <button style={bouton(C.gold, true)} disabled={!!occupe} onClick={enregistrerCompte}>Enregistrer</button>
          <button style={bouton(C.muted)} onClick={() => setEdition(null)}>Annuler</button>
        </div>
      </div>}
    </Card>

    {d.gestion && <Card>
      <STitle>🔗 Connecter une banque</STitle>
      {!d.configure ? <div style={{ fontSize: 12, color: C.muted }}>La lecture directe des banques arrive très bientôt. En attendant, importez le relevé de votre banque ci-dessous : le robot pointe de la même façon.</div> : <>
        <div style={{ fontSize: 11, color: C.muted, marginBottom: 8 }}>Vous donnez votre accord sur le site de votre banque. Xyra lit seulement vos soldes et mouvements (aucun paiement possible) grâce à un prestataire agréé par les banques européennes. Vos identifiants ne passent jamais par Xyra.</div>
        <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          <Sel value={pays} onChange={(e: any) => setPays(e.target.value)} style={{ width: 160 }}>{PAYS.map(([code, nom]) => <option key={code} value={code}>{nom}</option>)}</Sel> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
          <Inp value={recherche} onChange={(e: any) => setRecherche(e.target.value)} placeholder="Rechercher ma banque…" style={{ flex: 1, minWidth: 180 }} /> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(180px,1fr))", gap: 6 }}>
          {banquesVues.map(b => <button key={b.nom} disabled={!!occupe} onClick={() => connecter(b.nom)} style={{ display: "flex", alignItems: "center", gap: 8, background: C.card2, border: `1px solid ${C.border}`, borderRadius: 8, padding: 8, cursor: "pointer", color: C.text, fontFamily: "inherit", fontSize: 12, textAlign: "left" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {b.logo && <img src={b.logo} alt="" style={{ width: 22, height: 22, objectFit: "contain", borderRadius: 4, background: "#fff" }} />}<span>{b.nom}</span>
          </button>)}
          {!banquesVues.length && <div style={{ fontSize: 11, color: C.muted }}>{banques === null ? "Chargement de la liste des banques…" : "Aucune banque trouvée."}</div>}
        </div>
      </>}
    </Card>}

    <Card>
      <STitle>📄 Importer un relevé</STitle>
      <div style={{ fontSize: 11, color: C.muted, marginBottom: 8 }}>Export de votre banque au format CSV, OFX ou CAMT.053 (XML). Utile pour l’historique ancien ou une banque non connectée. Un relevé importé deux fois n’ajoute rien en double.</div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Sel value={compteReleve} onChange={(e: any) => setCompteReleve(e.target.value)} style={{ minWidth: 220 }}> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
          <option value="">Compte reconnu par l’IBAN du relevé</option>
          {comptes.filter(c => c.actif !== false).map(c => <option key={c.id} value={c.id}>{c.libelle || c.banque || "Compte"} · {masque(c.iban)}</option>)}
        </Sel>
        <input ref={fichierRef} type="file" accept=".csv,.txt,.ofx,.qfx,.xml,.sta" style={{ display: "none" }} onChange={e => importer(e.target.files?.[0])} />
        <button style={bouton(C.gold, true)} disabled={!!occupe || !comptes.length} onClick={() => fichierRef.current?.click()}>{occupe === "import" ? "Lecture…" : "Choisir le fichier"}</button>
        {!comptes.length && <span style={{ fontSize: 11, color: C.muted }}>Ajoutez d’abord le compte.</span>}
      </div>
    </Card>

    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <STitle>🔎 Mouvements et pointage</STitle>
        {comptes.length > 1 && <Sel value={compteFiltre} onChange={(e: any) => setCompteFiltre(e.target.value)} style={{ width: 220 }}> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
          <option value="">Tous les comptes</option>
          {comptes.map(c => <option key={c.id} value={c.id}>{c.libelle || c.banque || "Compte"} · {masque(c.iban)}</option>)}
        </Sel>}
      </div>
      <div style={{ marginBottom: 10 }}><Tabs tabs={[{ id: "a_pointer", label: `À pointer (${aPointer.length})` }, { id: "pointee", label: "Pointés" }, { id: "ignoree", label: "Sans document" }, { id: "toutes", label: "Tous" }]} active={filtre} onChange={setFiltre} /></div>
      {!visibles.length ? <div style={{ fontSize: 12, color: C.muted, padding: 12, textAlign: "center" }}>{filtre === "a_pointer" ? (lignes.length ? "✅ Tous les mouvements sont reliés." : "Aucun mouvement pour l’instant.") : "Rien ici."}</div> :
        <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><TH>Date</TH><TH>Libellé</TH><TH style={{ textAlign: "right" }}>Montant</TH><TH>Document</TH></tr></thead>
          <tbody>{visibles.slice(0, 300).map(l => {
            const s = l.suggestion as L | null;
            const ch = choix && choix.ligne === l.id ? choix : null;
            const sd = sansDoc && sansDoc.ligne === l.id ? sansDoc : null;
            return <tr key={l.id}>
              <Td style={{ whiteSpace: "nowrap" }}>{dateFr(l.date_operation)}</Td>
              <Td><div style={{ fontSize: 12 }}>{l.libelle}</div>{l.contrepartie && <div style={{ fontSize: 10, color: C.muted }}>{l.contrepartie}</div>}</Td>
              <Td style={{ textAlign: "right", fontWeight: 600, color: Number(l.montant) >= 0 ? C.green : C.red, whiteSpace: "nowrap" }}>{Number(l.montant) >= 0 ? "+" : ""}{fmt(Number(l.montant), l.devise || devise)}</Td>
              <Td style={{ minWidth: 260 }}>
                {l.statut === "pointee" && <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <Pill color={C.green}>✓ {s?.id === l.pointe_id && s?.libelle ? s.libelle : NOMS_DOC[l.pointe_type] || "Document"}</Pill>
                  <span style={{ fontSize: 10, color: C.muted }}>{l.pointe_par === "robot" ? "par le robot" : "à la main"}</span>
                  <button style={bouton(C.muted)} disabled={!!occupe} onClick={() => poster("depointer", { ligne_id: l.id }, "✅ Pointage annulé")}>Annuler</button>
                </div>}
                {l.statut === "ignoree" && <div style={{ display: "flex", gap: 6, alignItems: "center" }}><Pill color={C.muted}>{l.note || "Sans document"}</Pill><button style={bouton(C.muted)} onClick={() => poster("reprendre", { ligne_id: l.id })}>Reprendre</button></div>}
                {l.statut === "a_pointer" && <div>
                  {s ? <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 12, color: C.text }}>Proposition : <b>{s.libelle}</b> <span style={{ fontSize: 10, color: s.score >= 70 ? C.green : C.orange }}>({s.score} %)</span></div>
                    <div style={{ fontSize: 10, color: C.muted }}>{(s.raisons || []).join(" · ")}</div>
                  </div> : <div style={{ fontSize: 11, color: C.muted, marginBottom: 6 }}>Aucun document ne correspond pour l’instant.</div>}
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {s && <button style={bouton(C.green, true)} disabled={!!occupe} onClick={() => poster("pointer", { ligne_id: l.id, type: s.type, id: s.id }, "✅ Pointé")}>Valider</button>}
                    <button style={bouton(C.blue)} onClick={() => autres(l.id)}>{s ? "Autre document…" : "Chercher un document…"}</button>
                    <button style={bouton(C.muted)} onClick={() => setSansDoc(sansDoc?.ligne === l.id ? null : { ligne: l.id, note: SANS_DOC[0] })}>Sans document</button>
                  </div>
                  {ch && <div style={{ marginTop: 6, background: C.card2, borderRadius: 6, padding: 6 }}>
                    {!ch.candidats.length && <div style={{ fontSize: 11, color: C.muted }}>Aucun document ouvert de ce montant. Créez la facture ou déposez-la dans Achats, puis revenez.</div>}
                    {ch.candidats.map(c => <div key={c.type + c.id} style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center", padding: "4px 0", borderBottom: `1px solid ${C.border}` }}>
                      <div><div style={{ fontSize: 11, color: C.text }}>{c.libelle} · {fmt(Math.abs(c.montant), l.devise || devise)}</div><div style={{ fontSize: 10, color: C.muted }}>{(c.raisons || []).join(" · ")}</div></div>
                      <button style={bouton(C.green)} disabled={!!occupe} onClick={async () => { if (await poster("pointer", { ligne_id: l.id, type: c.type, id: c.id }, "✅ Pointé")) setChoix(null); }}>Choisir</button>
                    </div>)}
                  </div>}
                  {sd && <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <Sel value={SANS_DOC.includes(sd.note) ? sd.note : "autre"} onChange={(e: any) => setSansDoc({ ligne: l.id, note: e.target.value === "autre" ? "" : e.target.value })} style={{ width: 220 }}> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                      {SANS_DOC.map(n => <option key={n} value={n}>{n}</option>)}<option value="autre">Autre raison…</option>
                    </Sel>
                    {!SANS_DOC.includes(sd.note) && <Inp value={sd.note} onChange={(e: any) => setSansDoc({ ligne: l.id, note: e.target.value })} placeholder="Raison" style={{ width: 180 }} />} {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                    <button style={bouton(C.gold, true)} disabled={!!occupe} onClick={async () => { if (await poster("ignorer", { ligne_id: l.id, note: sd.note }, "✅ Mis de côté avec sa raison")) setSansDoc(null); }}>OK</button>
                  </div>}
                </div>}
              </Td>
            </tr>;
          })}</tbody>
        </table></div>}
      {visibles.length > 300 && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>300 premiers mouvements affichés : filtrez par compte pour voir le reste.</div>}
    </Card>
  </div>;
}
