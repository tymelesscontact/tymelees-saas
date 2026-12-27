"use client";
import { useState, useEffect, useRef } from "react";
import { C, fmt, Card, CT, BtnGhost, TH, Td, KPI, STitle, Pill, Tabs, conv } from "../lib/ui";
import { hasAccess } from "../lib/plans";
import { journalCompta, tvaCollecteeEncaissee, tvaDeductibleNotes, tvaDeductibleAchats, genererFEC, donneesEnDevise, achatsEnDevise, banqueEnDevise, type BanqueCompta } from "../lib/comptabilite";
import { achatComptabilise, paiementsWalletParAchat, achatPaye } from "../lib/achats";
import { TabAchats } from "./PageAchats";
import { TabBanque } from "./PageBanque";
import { TabImmobilisations } from "./PageImmobilisations";
import { TabOuverture, BandeauSante, sourceEntreprise } from "./PageOuverture";
import { TabTva, sourceTvaEntreprise } from "./PageTva";
import { TabCloture, sourceClotureEntreprise } from "./PageCloture";
import { TabCharges, TabFournisseurs } from "./PageInvestissement";
import { reglesPays, aIdentiteLegale, sommeFactures } from "../lib/pays";

const PageCompta=({plan, modulesActifs,showToast,UpgradeWall,activeCompany})=>{
  const[onglet,setOnglet]=useState("journal");
  const[wallet,setWallet]=useState([]);
  const[factures,setFactures]=useState([]);
  const[soldeReel,setSoldeReel]=useState(0);
  const[notesFrais,setNotesFrais]=useState([]);
  const[achats,setAchats]=useState<any[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[banqueCompta,setBanqueCompta]=useState<BanqueCompta>({comptes:[],lignes:[]});
  const[immos,setImmos]=useState<any[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[ouverture,setOuverture]=useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[sante,setSante]=useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[declarationsTva,setDeclarationsTva]=useState<any[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[clotures,setClotures]=useState<any[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[siren,setSiren]=useState("");
  const[anneeFEC,setAnneeFEC]=useState(new Date().getFullYear());
  const[loadingCompta,setLoadingCompta]=useState(true);
  // Societe affichee : une reponse arrivee apres un changement de societe est ignoree
  // (sinon les chiffres de la societe precedente pouvaient s'afficher sous le nom de la nouvelle)
  const societeCompta=useRef("");
  useEffect(()=>{societeCompta.current=activeCompany?.id||"";},[activeCompany?.id]);

  const loadCompta=async()=>{
    const pour=activeCompany?.id||"";
    const actuelle=()=>societeCompta.current===pour;
    try{
      const companyParam=pour?`&company_id=${pour}`:'';
      const[wRes,fRes]=await Promise.all([
        fetch('/api/wallet?action=list'+companyParam).then(r=>r.json()).catch(()=>({})),
        fetch('/api/factures?action=list'+companyParam).then(r=>r.json()).catch(()=>({})),
      ]);
      if(!actuelle())return;
      if(wRes.transactions)setWallet(wRes.transactions);
      if(wRes.solde!=null)setSoldeReel(wRes.solde);
      if(fRes.factures)setFactures(fRes.factures);
      fetch('/api/branding').then(r=>r.json()).then(d=>{if(d.branding?.siren)setSiren(d.branding.siren);}).catch(()=>{});
      try{
        // Passe par la route API (filtree par tenant cote serveur) au lieu
        // d'un acces Supabase direct depuis le navigateur.
        const nfUrl=pour?`/api/notefrais?company_id=${pour}`:'/api/notefrais';
        const nfRes=await fetch(nfUrl).then(r=>r.json()).catch(()=>({}));
        if(actuelle())setNotesFrais(nfRes.notes||[]);
      }catch(e){/* module Notes de Frais optionnel */}
      // Factures fournisseurs (etape 3a) : vides tant que la base n'est pas a jour
      const aRes=await fetch(`/api/achats?action=list${pour?`&company_id=${pour}`:""}`).then(r=>r.json()).catch(()=>({}));
      if(actuelle())setAchats(aRes.achats||[]);
      // Comptes et mouvements de banque (etape 3b) : chaque banque a son compte (512100, 512200...)
      const bRes=await fetch(`/api/banque?action=compta${pour?`&company_id=${pour}`:""}`).then(r=>r.json()).catch(()=>({}));
      if(actuelle())setBanqueCompta({comptes:bRes.comptes||[],lignes:bRes.lignes||[]});
      // Immobilisations (etape 3d) : dotations du mois et biens sortis dans le resultat
      const iRes=await fetch(`/api/immobilisations${pour?`?company_id=${pour}`:""}`).then(r=>r.json()).catch(()=>({}));
      if(actuelle())setImmos(iRes.immobilisations||[]);
      // Bilan d'ouverture (etape 3e) : rien avant la date de debut, soldes repris en a-nouveaux
      const oRes=await fetch(`/api/ouverture${pour?`?company_id=${pour}`:""}`).then(r=>r.json()).catch(()=>({}));
      if(actuelle())setOuverture(oRes.ouverture||null);
      // Declarations de TVA deposees (etape 4a) : leur ecriture entre dans le FEC
      const dRes=await fetch(`/api/tva?declarations=1${pour?`&company_id=${pour}`:""}`).then(r=>r.json()).catch(()=>({}));
      if(actuelle())setDeclarationsTva(Array.isArray(dRes.declarations)?dRes.declarations:[]);
      // Clotures d'exercice (etape 4b) : inventaire, impot et affectation entrent dans le FEC
      const clRes=await fetch(`/api/cloture?clotures=1${pour?`&company_id=${pour}`:""}`).then(r=>r.json()).catch(()=>({}));
      if(actuelle())setClotures(Array.isArray(clRes.clotures)?clRes.clotures:[]);
    }catch(e){console.error("Compta:",e);}
    if(actuelle())setLoadingCompta(false);
  };
  useEffect(()=>{loadCompta();},[activeCompany?.id]);

  // Compta enregistree (etape 1) : enregistrement a chaque ouverture + verrouillage des mois termines
  const moisPrecedent=(()=>{const d=new Date();d.setDate(1);d.setMonth(d.getMonth()-1);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;})();
  const[etatCompta,setEtatCompta]=useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[moisAVerrouiller,setMoisAVerrouiller]=useState(moisPrecedent);
  const[verrouEnCours,setVerrouEnCours]=useState(false);
  const enregistrerCompta=async()=>{
    const pour=activeCompany?.id||"";
    try{
      const r=await fetch('/api/comptabilite',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'synchroniser',company_id:pour||null})});
      const d=await r.json().catch(()=>({}));
      if(societeCompta.current===pour)setEtatCompta(r.ok?d:{erreur:d.error||"Comptabilité enregistrée indisponible"});
      // Note de sante (etape 3e), une fois la compta a jour
      const sRes=await fetch(`/api/comptabilite?action=sante${pour?`&company_id=${pour}`:""}`).then(x=>x.ok?x.json():null).catch(()=>null);
      if(societeCompta.current===pour)setSante(sRes?.sante||null);
    }catch{if(societeCompta.current===pour)setEtatCompta({erreur:"Comptabilité enregistrée indisponible"});}
  };
  useEffect(()=>{enregistrerCompta();},[activeCompany?.id]);
  const nomMois=(p:string)=>{const[a,m]=String(p).split("-");return new Date(Number(a),Number(m)-1,1).toLocaleDateString("fr-FR",{month:"long",year:"numeric"});};
  const verrouillerMois=async()=>{
    if(verrouEnCours)return;
    const avertDecembre=moisAVerrouiller.endsWith("-12")?"\n\nDécembre : fais plutôt la clôture (onglet 🔒 Clôture). Elle passe l’inventaire et l’impôt au 31/12 puis verrouille décembre elle-même ; verrouiller maintenant les en empêchera.":"";
    if(!window.confirm(`Verrouiller ${nomMois(moisAVerrouiller)} ? Plus aucune écriture de ce mois ne pourra être modifiée : une correction passera dans le mois en cours.${avertDecembre}`))return;
    setVerrouEnCours(true);
    try{
      const r=await fetch('/api/comptabilite',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'verrouiller',periode:moisAVerrouiller,company_id:activeCompany?.id||null})});
      const d=await r.json().catch(()=>({}));
      if(!r.ok)showToast(`⚠️ ${d.error||"Verrouillage impossible"}`);
      else showToast(d.deja?`ℹ️ ${nomMois(moisAVerrouiller)} était déjà verrouillé`:`🔒 ${nomMois(moisAVerrouiller)} verrouillé (${d.numerotees} écriture(s) numérotée(s))`);
      await enregistrerCompta();
    }catch{showToast("⚠️ Verrouillage impossible");}
    setVerrouEnCours(false);
  };

  const tabs=[{id:"journal",label:"📋 Journal"},{id:"bilan",label:"📊 Bilan"},{id:"tva",label:"💶 TVA"},{id:"calendrier",label:"📅 Calendrier fiscal"},{id:"achats",label:"🧾 Achats"},{id:"banque",label:"🏦 Banque"},{id:"immobilisations",label:"🏗️ Immobilisations"},{id:"ouverture",label:"🏁 Bilan d’ouverture"},{id:"cloture",label:"🔒 Clôture"},{id:"charges",label:"💸 Charges"},{id:"fournisseurs",label:"🏭 Fournisseurs"},{id:"ia",label:"🤖 IA Fiscale"},{id:"export",label:"📤 Export"},{id:"cabinet",label:"🧑‍💼 Mon cabinet"}];
  if(!hasAccess(plan,"compta",modulesActifs))return <div style={{padding:20}}><UpgradeWall page="compta" plan={plan}/></div>;

  // Journal hors taxes, chaque mouvement une seule fois : factures payées (HT), encaissements sans
  // facture, paiements sortants, commission Xyra, notes de frais validées (app/lib/comptabilite.ts)
  // Tout est ramene dans la devise de l'ecran avant calcul : euros en vue globale, devise de la
  // societe sinon (ex. francs CFA). Un compte tout en euros garde exactement ses donnees.
  const deviseCompta=String(activeCompany?.devise||reglesPays(activeCompany?.pays).devise||"EUR").toUpperCase();
  const cd=donneesEnDevise(wallet,factures,notesFrais,{vers:deviseCompta,conv});
  const achatsCompta=achatsEnDevise(achats,{vers:deviseCompta,conv});
  const banqueEcran=banqueEnDevise(banqueCompta,{vers:deviseCompta,conv});
  const planJournal=reglesPays(activeCompany?.pays).planComptable;
  const journal=journalCompta(cd.wallet,cd.factures,cd.notes,achatsCompta,banqueEcran,immos,planJournal==="LIBRE"?"PCG":planJournal,undefined,ouverture);
  // Biens durables a l'actif : valeur restante (achat - amortissements) des biens en service
  const immosNettes=immos.filter(i=>i.statut==="en_service"&&i.en_compta).reduce((a,i)=>a+Number(i.situation?.vnc||0),0);

  const recettes=journal.filter(j=>j.type==="recette").reduce((a,j)=>a+j.montant,0);
  const depenses=journal.filter(j=>j.type==="depense").reduce((a,j)=>a+j.montant,0);
  const resultatNet=recettes-depenses;
  const marge=recettes>0?Math.round((resultatNet/recettes)*100):0;

  // Bilan dans la devise de l'ecran : chaque facture et chaque ligne Wallet convertie depuis sa devise
  const creancesClients=sommeFactures(factures.filter(f=>f.type_document!=="avoir"&&f.statut!=="payée"&&f.statut!=="annulée"),"montant_ttc",deviseCompta,conv);
  // Dettes fournisseurs : factures d'achat comptabilisees pas encore payees + paiements Wallet a virer sans facture reliee
  const payesWallet=paiementsWalletParAchat(cd.wallet);
  const dettesFournisseurs=achatsCompta.filter(a=>achatComptabilise(a)&&!achatPaye(a,payesWallet)).reduce((s,a)=>s+Number(a.montant_ttc||0),0)
    +(cd.wallet as any[]).filter(w=>w.type==="fournisseur"&&w.statut==="à_virer"&&!(w.facture_achat_id&&achatsCompta.some(a=>a.id===w.facture_achat_id&&achatComptabilise(a)))).reduce((a,w)=>a+Number(w.montant),0); // eslint-disable-line @typescript-eslint/no-explicit-any
  const commissionsDues=cd.wallet.filter(w=>w.type==="commission"&&w.statut==="à_virer").reduce((a,w)=>a+Number(w.montant),0);

  // TVA sur les encaissements (prestations de services) : factures payées seulement
  const tvaCollectee=tvaCollecteeEncaissee(cd.factures);
  const tvaDeductible=tvaDeductibleNotes(cd.notes)+tvaDeductibleAchats(achatsCompta,cd.wallet);
  const tvaAReverser=Math.max(0,tvaCollectee-tvaDeductible);

  // Plan comptable du pays de la societe active (PCG = FEC francais) ; SIREN de la societe si elle a sa propre identite
  const reglesCompta=reglesPays(activeCompany?.pays);
  const planCompta=reglesCompta.planComptable==="LIBRE"?"PCG":reglesCompta.planComptable;
  const sirenExport=activeCompany&&aIdentiteLegale(activeCompany)?String(activeCompany.immatriculation||activeCompany.siret||""):siren;
  const exportFEC=()=>{
    const fec=genererFEC(cd.wallet,cd.factures,cd.notes,Number(anneeFEC),sirenExport,planCompta,activeCompany?.nom,achatsCompta,banqueEcran,immos,undefined,ouverture,declarationsTva,clotures);
    if(fec.nbEcritures===0)return showToast(`⚠️ Aucune écriture en ${anneeFEC}`);
    if(fec.desequilibres>0)return showToast(`❌ ${fec.desequilibres} écriture(s) déséquilibrée(s) : export bloqué, contactez le support`);
    const blob=new Blob([fec.contenu],{type:"text/plain;charset=utf-8"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=fec.nomFichier;a.click();
    if(planCompta!=="PCG")return showToast(`✅ Journal ${planCompta} ${anneeFEC} téléchargé (${fec.nbEcritures} écritures)`);
    showToast(fec.sirenManquant?`✅ FEC ${anneeFEC} téléchargé — ajoutez votre SIREN dans Paramètres pour un nom de fichier conforme`:`✅ FEC ${anneeFEC} téléchargé (${fec.nbEcritures} écritures)`);
  };

  const exportCSV=()=>{
    const lignes=[`Date,Libellé,Type,Montant (${deviseCompta})`];
    journal.forEach(j=>{lignes.push(`${j.date},"${j.libelle}",${j.type},${j.montant.toFixed(2)}`);});
    const blob=new Blob([lignes.join("\n")],{type:"text/csv;charset=utf-8"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=`Journal_Xyra_${new Date().getFullYear()}.csv`;a.click();
    showToast("✅ CSV téléchargé");
  };

  const apercuBilanPDF=()=>{
    const win=window.open("","_blank");
    if(!win)return showToast("⚠️ Autorisez les pop-ups");
    win.document.write(`<!DOCTYPE html><html><head><title>Bilan</title><style>body{font-family:sans-serif;padding:40px;max-width:700px;margin:0 auto;}h1{color:#C9A84C;font-family:Georgia,serif;}table{width:100%;border-collapse:collapse;margin-top:16px;}td{padding:8px 0;border-bottom:1px solid #eee;}.btn{background:#C9A84C;color:#000;border:none;padding:10px 24px;border-radius:6px;font-weight:700;cursor:pointer;margin-top:30px;}@media print{.btn{display:none;}}</style></head><body>
      <h1>XYRA — Bilan</h1>
      <h3>ACTIF</h3>
      <table>${immosNettes?`<tr><td>Immobilisations (valeur restante)</td><td style="text-align:right;">${fmt(immosNettes,deviseCompta)}</td></tr>`:""}<tr><td>Trésorerie</td><td style="text-align:right;">${fmt(soldeReel,deviseCompta)}</td></tr><tr><td>Créances clients</td><td style="text-align:right;">${fmt(creancesClients,deviseCompta)}</td></tr><tr><td><b>TOTAL ACTIF</b></td><td style="text-align:right;"><b>${fmt((immosNettes+soldeReel+creancesClients),deviseCompta)}</b></td></tr></table>
      <h3>PASSIF</h3>
      <table><tr><td>Résultat net</td><td style="text-align:right;">${fmt(resultatNet,deviseCompta)}</td></tr><tr><td>Dettes fournisseurs</td><td style="text-align:right;">${fmt(dettesFournisseurs,deviseCompta)}</td></tr><tr><td>Commissions partenaires à virer</td><td style="text-align:right;">${fmt(commissionsDues,deviseCompta)}</td></tr><tr><td><b>TOTAL PASSIF</b></td><td style="text-align:right;"><b>${fmt((resultatNet+dettesFournisseurs+commissionsDues),deviseCompta)}</b></td></tr></table>
      <button class="btn" onclick="window.print()">🖨 Imprimer / Enregistrer en PDF</button>
    </body></html>`);
    win.document.close();
  };

  return <div style={{padding:20}}>
    <div style={{fontSize:18,fontWeight:700,color:C.text,fontFamily:"Georgia,serif",marginBottom:4}}>◉ Comptabilité</div>
    <div style={{fontSize:11,color:C.muted,marginBottom:16}}>Journal · Bilan · TVA · Calendrier fiscal · Achats · Banque · Immobilisations · Bilan d’ouverture · Clôture · Charges · Fournisseurs · IA Fiscale — données réelles</div>
    <BandeauSante sante={sante} onOnglet={setOnglet}/>
    <div style={{marginBottom:16}}><Tabs tabs={tabs} active={onglet} onChange={setOnglet}/></div>
    {loadingCompta&&<div style={{fontSize:11,color:C.muted,marginBottom:12}}>Chargement des données réelles...</div>}
    {onglet==="journal"&&<Card>
      <div style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:10,justifyContent:"space-between",background:`${C.gold}11`,border:`1px solid ${C.gold}33`,borderRadius:8,padding:"10px 12px",marginBottom:14,fontSize:11}}>
        <div style={{color:C.text}}>
          {!etatCompta&&<span style={{color:C.muted}}>🗂 Enregistrement de la comptabilité…</span>}
          {etatCompta?.erreur&&<span style={{color:C.muted}}>🗂 {etatCompta.erreur}</span>}
          {etatCompta&&!etatCompta.erreur&&<span>🗂 <b>Compta enregistrée</b> : {etatCompta.nbEcritures} écriture(s) · {etatCompta.periodesVerrouillees?.length?`${etatCompta.periodesVerrouillees.length} mois verrouillé(s), dernier : ${nomMois(etatCompta.periodesVerrouillees[etatCompta.periodesVerrouillees.length-1])}`:"aucun mois verrouillé"} · {etatCompta.desequilibrees>0?<span style={{color:C.red,fontWeight:700}}>⚠️ {etatCompta.desequilibrees} écriture(s) déséquilibrée(s)</span>:<span style={{color:C.green}}>✅ toutes équilibrées</span>}</span>}
        </div>
        {etatCompta&&!etatCompta.erreur&&<div style={{display:"flex",gap:6,alignItems:"center"}}>
          <input type="month" value={moisAVerrouiller} max={moisPrecedent} onChange={e=>setMoisAVerrouiller(e.target.value)} style={{background:C.card,border:`1px solid ${C.border}`,borderRadius:6,color:C.text,fontSize:11,padding:"4px 6px"}}/>
          <BtnGhost onClick={verrouillerMois}>{verrouEnCours?"…":"🔒 Verrouiller le mois"}</BtnGhost>
        </div>}
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:16}}>
        <KPI label="Recettes" val={fmt(recettes,deviseCompta)} color={C.green}/>
        <KPI label="Dépenses" val={fmt(depenses,deviseCompta)} color={C.red}/>
        <KPI label="Résultat net" val={fmt(resultatNet,deviseCompta)} color={C.gold}/>
        <KPI label="Marge" val={marge+"%"} color={C.teal}/>
      </div>
      {!loadingCompta&&journal.length===0&&<div style={{fontSize:12,color:C.muted,textAlign:"center",padding:16}}>Aucune écriture pour le moment — les paiements confirmés et factures payées apparaîtront ici automatiquement.</div>}
      <table style={{width:"100%",borderCollapse:"collapse"}}>
        <thead><tr><TH>Date</TH><TH>Libellé</TH><TH>Débit</TH><TH>Crédit</TH><TH>Type</TH></tr></thead>
        <tbody>{journal.slice(0,15).map((h,i)=><tr key={i}>
          <Td style={{color:C.muted,fontSize:10}}>{new Date(h.date).toLocaleDateString("fr")}</Td>
          <Td style={{fontWeight:600}}>{h.libelle}</Td>
          <Td style={{color:C.red}}>{h.type==="depense"?fmt(h.montant,deviseCompta):"—"}</Td>
          <Td style={{color:C.green}}>{h.type==="recette"?fmt(h.montant,deviseCompta):"—"}</Td>
          <Td><Pill color={h.type==="recette"?C.green:C.red}>{h.type==="recette"?"Recette":"Dépense"}</Pill></Td>
        </tr>)}</tbody>
      </table>
    </Card>}
    {onglet==="bilan"&&<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
      <Card><STitle>📈 ACTIF</STitle>
        {[...(immosNettes?[["Immobilisations (valeur restante)",immosNettes,C.teal]]:[]),["Trésorerie",soldeReel,C.green],["Créances clients",creancesClients,C.blue]].map(([n,v,c],i)=><div key={i} style={{display:"flex",justifyContent:"space-between",padding:"7px 0",borderBottom:`1px solid ${C.border}22`,fontSize:12}}><span>{n}</span><span style={{color:c,fontWeight:700}}>{fmt(v,deviseCompta)}</span></div>)}
        <div style={{marginTop:8,display:"flex",justifyContent:"space-between",fontWeight:700}}><span style={{color:C.gold}}>TOTAL ACTIF</span><span style={{color:C.gold}}>{fmt(immosNettes+soldeReel+creancesClients,deviseCompta)}</span></div>
      </Card>
      <Card><STitle>📉 PASSIF</STitle>
        {[["Résultat net",resultatNet,C.green],["Dettes fournisseurs",dettesFournisseurs,C.red],["Commissions partenaires à virer",commissionsDues,C.orange]].map(([n,v,c],i)=><div key={i} style={{display:"flex",justifyContent:"space-between",padding:"7px 0",borderBottom:`1px solid ${C.border}22`,fontSize:12}}><span>{n}</span><span style={{color:c,fontWeight:700}}>{fmt(v,deviseCompta)}</span></div>)}
        <div style={{marginTop:8,display:"flex",justifyContent:"space-between",fontWeight:700}}><span style={{color:C.gold}}>TOTAL PASSIF</span><span style={{color:C.gold}}>{fmt(resultatNet+dettesFournisseurs+commissionsDues,deviseCompta)}</span></div>
      </Card>
      <div style={{gridColumn:"span 2"}}><BtnGhost onClick={apercuBilanPDF}>👁 Aperçu / Imprimer le bilan</BtnGhost></div>
    </div>}
    {onglet==="tva"&&<><Card><STitle>💶 TVA collectée / déductible</STitle>
      <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:10}}>
        <KPI label="TVA collectée" val={fmt(tvaCollectee,deviseCompta)} color={C.red}/>
        <KPI label="TVA déductible" val={fmt(tvaDeductible,deviseCompta)} color={C.green}/>
        <KPI label="TVA à reverser" val={fmt(tvaAReverser,deviseCompta)} color={C.orange}/>
      </div>
      <div style={{marginTop:12,fontSize:11,color:C.muted}}>TVA collectée sur tes factures payées (TVA sur les encaissements, règle des prestations de services ; avoirs déduits). TVA déductible : notes de frais validées et factures fournisseurs comptabilisées (biens : dès la facture ; services : une fois payés).</div>
    </Card>
      <div style={{marginTop:12}}><TabTva key={activeCompany?.id||"global"} cle={activeCompany?.id||"global"} showToast={showToast} source={sourceTvaEntreprise(activeCompany?.id)} vue="tva" onOnglet={setOnglet} onChange={()=>{loadCompta();enregistrerCompta();}}/></div>
    </>}
    {onglet==="calendrier"&&<TabTva key={`cal-${activeCompany?.id||"global"}`} cle={activeCompany?.id||"global"} showToast={showToast} source={sourceTvaEntreprise(activeCompany?.id)} vue="calendrier" onOnglet={setOnglet} onChange={()=>{loadCompta();enregistrerCompta();}}/>}
    {onglet==="achats"&&<TabAchats key={activeCompany?.id||"global"} showToast={showToast} activeCompany={activeCompany} onChange={()=>{loadCompta();enregistrerCompta();}}/>}
    {onglet==="banque"&&<TabBanque key={activeCompany?.id||"global"} showToast={showToast} activeCompany={activeCompany} onChange={()=>{loadCompta();enregistrerCompta();}}/>}
    {onglet==="immobilisations"&&<TabImmobilisations key={activeCompany?.id||"global"} showToast={showToast} activeCompany={activeCompany} onChange={()=>{loadCompta();enregistrerCompta();}}/>}
    {onglet==="cloture"&&<TabCloture key={`clo-${activeCompany?.id||"global"}`} cle={activeCompany?.id||"global"} showToast={showToast} source={sourceClotureEntreprise(activeCompany?.id)} onChange={()=>{loadCompta();enregistrerCompta();}}/>}
    {onglet==="ouverture"&&<TabOuverture key={activeCompany?.id||"global"} cle={activeCompany?.id||"global"} showToast={showToast} source={sourceEntreprise(activeCompany?.id)} onChange={()=>{loadCompta();enregistrerCompta();}}/>}
    {onglet==="charges"&&<TabCharges showToast={showToast} activeCompany={activeCompany} onOnglet={setOnglet}/>}
    {onglet==="fournisseurs"&&<TabFournisseurs showToast={showToast} activeCompany={activeCompany}/>}
    {onglet==="cabinet"&&<TabCabinet showToast={showToast} activeCompany={activeCompany}/>}
    {onglet==="ia"&&<Card><STitle>🤖 Conseils IA Fiscale — Claude</STitle>
      <div style={{display:"flex",flexDirection:"column",gap:10}}>
        {[{t:"Marge actuelle",c:`Ta marge nette est de ${marge}% sur la période. ${marge<20?"C'est en dessous de la moyenne du secteur services (25-35%) — vérifie tes charges fixes.":"C'est une bonne marge pour ton secteur."}`,col:marge<20?C.orange:C.green},{t:"TVA à anticiper",c:`Tu as ${fmt(tvaAReverser,deviseCompta)} de TVA à reverser sur la période. Mets cette somme de côté pour ta prochaine déclaration.`,col:C.gold},{t:"Créances en attente",c:creancesClients>0?`Tu as ${fmt(creancesClients,deviseCompta)} de factures non encore payées. Pense à relancer les clients en retard depuis le module Facturation.`:"Aucune créance en attente, bien joué.",col:C.blue}].map((a,i)=><div key={i} style={{background:`${a.col}11`,border:`1px solid ${a.col}33`,borderRadius:8,padding:12}}>
          <div style={{fontSize:11,fontWeight:700,color:a.col,marginBottom:4}}>💡 {a.t}</div>
          <div style={{fontSize:12,color:C.text,lineHeight:1.7}}>{a.c}</div>
        </div>)}
      </div>
    </Card>}
    {onglet==="export"&&<Card><STitle>📤 Exports comptables réels</STitle>
      <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:10}}>
        <CT>
          <div onClick={exportFEC} style={{cursor:"pointer"}}>
            <div style={{fontSize:11,fontWeight:700,color:C.gold,marginBottom:2}}>{planCompta==="PCG"?"FEC":`Journal ${planCompta}`} <Pill color={C.blue}>.txt</Pill></div>
            <div style={{fontSize:10,color:C.muted}}>{planCompta==="PCG"?"Fichier des Écritures Comptables — format légal":`Écritures au plan ${planCompta==="SYSCOHADA"?"SYSCOHADA révisé (OHADA)":"comptable marocain (CGNC)"}, ${reglesCompta.nom}`}{reglesCompta.code==="AUTRE"||reglesCompta.planComptable==="LIBRE"?" — comptes du plan français, à faire transposer par votre comptable":""}</div>
          </div>
          <select value={anneeFEC} onChange={e=>setAnneeFEC(Number(e.target.value))} style={{marginTop:6,background:C.card2,color:C.text,border:`1px solid ${C.border}`,borderRadius:6,padding:"3px 6px",fontSize:10}}>
            {[0,1,2].map(k=>new Date().getFullYear()-k).map(y=><option key={y} value={y}>Exercice {y}</option>)}
          </select>
        </CT>
        <CT style={{cursor:"pointer"}} onClick={exportCSV}>
          <div style={{fontSize:11,fontWeight:700,color:C.gold,marginBottom:2}}>Journal <Pill color={C.blue}>.csv</Pill></div>
          <div style={{fontSize:10,color:C.muted}}>Toutes les écritures, format tableur</div>
        </CT>
        <CT style={{cursor:"pointer"}} onClick={apercuBilanPDF}>
          <div style={{fontSize:11,fontWeight:700,color:C.gold,marginBottom:2}}>Bilan <Pill color={C.blue}>.pdf</Pill></div>
          <div style={{fontSize:10,color:C.muted}}>Bilan comptable complet</div>
        </CT>
      </div>
      <div style={{marginTop:12,fontSize:10,color:C.muted}}>FEC par année civile : ventes (411/706/44571), encaissements (512, frais 6278), paiements (622/604/628), notes de frais (6xx/44566/421). Montants HT, TVA sur les encaissements. Communique-le à ton expert-comptable pour vérification avant déclaration officielle.</div>
    </Card>}
  </div>;
};

// Mon cabinet (etape 2a) : invitation de l'expert-comptable et auto-revue par le robot
// (les memes controles que ceux que voit le cabinet dans /cabinet).
const TabCabinet=({showToast,activeCompany})=>{
  const[d,setD]=useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[form,setForm]=useState({email:"",nom_cabinet:""});
  const[envoi,setEnvoi]=useState(false);
  const[demandes,setDemandes]=useState<any[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const[rep,setRep]=useState<Record<string,string>>({});
  const[fic,setFic]=useState<Record<string,File|null>>({});
  const[voirFermees,setVoirFermees]=useState(false);
  // Societe affichee : une reponse arrivee apres un changement de societe est ignoree
  const societe=useRef("");
  useEffect(()=>{societe.current=activeCompany?.id||"";},[activeCompany?.id]);
  const chargerDemandes=async()=>{
    const pour=activeCompany?.id||"";
    try{
      const r=await fetch(`/api/comptabilite?action=demandes_cabinet${pour?`&company_id=${pour}`:""}`);
      const x=await r.json().catch(()=>({}));
      if(societe.current===pour)setDemandes(r.ok?(x.demandes||[]):[]);
    }catch{if(societe.current===pour)setDemandes([]);}
  };
  const charger=async()=>{
    const pour=activeCompany?.id||"";
    try{
      const r=await fetch(`/api/comptabilite?action=cabinet${pour?`&company_id=${pour}`:""}`);
      const x=await r.json().catch(()=>({}));
      if(societe.current===pour)setD(r.ok?x:{erreur:x.error||"Indisponible pour le moment"});
    }catch{if(societe.current===pour)setD({erreur:"Indisponible pour le moment"});}
    chargerDemandes();
  };
  const repondre=async(dem:any)=>{ // eslint-disable-line @typescript-eslint/no-explicit-any
    if(envoi)return;
    const texte=(rep[dem.id]||"").trim(),fichier=fic[dem.id];
    if(!texte&&!fichier)return;
    setEnvoi(true);
    try{
      const f=new FormData();
      f.append("action","repondre_demande");f.append("demande_id",dem.id);f.append("texte",texte);
      if(activeCompany?.id)f.append("company_id",activeCompany.id);
      if(fichier)f.append("fichier",fichier);
      const r=await fetch('/api/comptabilite',{method:'POST',body:f});
      const x=await r.json().catch(()=>({}));
      if(!r.ok)showToast(`⚠️ ${x.error||"Envoi impossible"}`);
      else{showToast(x.statut==="resolue"?"✅ Pièce reçue : la demande est fermée":"✅ Réponse envoyée à votre cabinet");setRep({...rep,[dem.id]:""});setFic({...fic,[dem.id]:null});await chargerDemandes();}
    }catch{showToast("⚠️ Envoi impossible");}
    setEnvoi(false);
  };
  const ouvrirFichier=async(id:string)=>{
    const fenetre=window.open("","_blank");
    const r=await fetch(`/api/comptabilite?action=fichier_demande&message=${id}${activeCompany?.id?`&company_id=${activeCompany.id}`:""}`);
    const x=await r.json().catch(()=>({}));
    if(r.ok&&x.url){if(fenetre)fenetre.location.href=x.url;else window.location.assign(x.url);return;}
    fenetre?.close();showToast(`⚠️ ${x.error||"Fichier introuvable"}`);
  };
  useEffect(()=>{charger();},[activeCompany?.id]);
  const poster=async(corps)=>{
    if(envoi)return;
    setEnvoi(true);
    try{
      const r=await fetch('/api/comptabilite',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...corps,company_id:activeCompany?.id||null})});
      const x=await r.json().catch(()=>({}));
      if(!r.ok)showToast(`⚠️ ${x.error||"Action impossible"}`);
      else{
        showToast(corps.action==="retirer_cabinet"?"✅ Accès du cabinet retiré":x.renvoi?"✅ Invitation renvoyée":"✅ Invitation envoyée à votre cabinet");
        setForm({email:"",nom_cabinet:""});
        setD(null);
        await charger();
      }
    }catch{showToast("⚠️ Action impossible");}
    setEnvoi(false);
  };
  const dev=d?.devise||"EUR";
  const dateFr=(v)=>v?new Date(v).toLocaleDateString("fr-FR"):"—";
  if(!d)return <Card><div style={{fontSize:12,color:C.muted}}>Le robot met à jour et contrôle la comptabilité…</div></Card>;
  if(d.erreur)return <Card><div style={{fontSize:12,color:C.muted}}>{d.erreur}</div></Card>;
  const a=d.acces;
  const champ={background:C.card2,border:`1px solid ${C.border}`,borderRadius:6,color:C.text,fontSize:12,padding:"8px 10px",fontFamily:"inherit"};
  return <div style={{display:"flex",flexDirection:"column",gap:12}}>
    <Card><STitle>🧑‍💼 Mon expert-comptable</STitle>
      {!a&&<>
        <div style={{fontSize:12,color:C.muted,lineHeight:1.6,marginBottom:10}}>Invitez votre cabinet : il voit votre comptabilité en lecture seule (journal, balance mois par mois, grand livre, FEC avec les justificatifs) et les contrôles du robot Xyra. Il ne voit rien d&apos;autre de votre compte. C&apos;est gratuit pour le cabinet.{activeCompany?.nom?<> Dossier : <b style={{color:C.text}}>{activeCompany.nom}</b>.</>:null}</div>
        {d.peutGerer?<div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          <input value={form.email} onChange={e=>setForm({...form,email:e.target.value})} placeholder="Email de l'expert-comptable" style={{...champ,minWidth:240}}/>
          <input value={form.nom_cabinet} onChange={e=>setForm({...form,nom_cabinet:e.target.value})} placeholder="Nom du cabinet (facultatif)" style={{...champ,minWidth:200}}/>
          <BtnGhost onClick={()=>poster({action:"inviter_cabinet",...form})}>{envoi?"Envoi…":"📩 Inviter mon cabinet"}</BtnGhost>
        </div>:<div style={{fontSize:12,color:C.muted}}>Seul le propriétaire ou un Admin peut inviter le cabinet.</div>}
      </>}
      {a?.statut==="invitee"&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",fontSize:12}}>
        <span>📩 Invitation envoyée à <b>{a.email}</b>{a.nom?` (${a.nom})`:""} le {dateFr(a.invite_le)} — <span style={{color:C.orange}}>en attente</span></span>
        {d.peutGerer&&<div style={{display:"flex",gap:6}}><BtnGhost onClick={()=>poster({action:"inviter_cabinet",email:a.email})}>Renvoyer l&apos;invitation</BtnGhost><BtnGhost onClick={()=>window.confirm("Annuler l'invitation du cabinet ?")&&poster({action:"retirer_cabinet"})}>Annuler l&apos;invitation</BtnGhost></div>}
      </div>}
      {a?.statut==="active"&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",fontSize:12}}>
        <span>✅ <b>{a.nom||a.email}</b> a accès à votre comptabilité depuis le {dateFr(a.accepte_le)} · {a.derniere_revue?`dernière revue le ${dateFr(a.derniere_revue)}`:"pas encore de revue"}{a.mode?` · ${a.mode==="equipe"?"cabinet en équipe":"expert seul"}`:""}</span>
        {d.peutGerer&&<BtnGhost onClick={()=>window.confirm("Retirer l'accès du cabinet à votre comptabilité ?")&&poster({action:"retirer_cabinet"})}>Retirer l&apos;accès</BtnGhost>}
      </div>}
    </Card>
    {a?.statut==="active"&&(()=>{
      const actives=demandes.filter(x=>["ouverte","repondue"].includes(x.statut));
      const liste=voirFermees?demandes:actives;
      const attente=demandes.filter(x=>x.statut==="ouverte").length;
      return <Card style={attente?{borderColor:C.orange+"66"}:{}}><STitle>💬 Demandes de votre cabinet {attente>0&&<Pill color={C.orange}>{attente} en attente de votre réponse</Pill>}</STitle>
        <div style={{fontSize:11,color:C.muted,marginBottom:8}}>Répondez ici ou déposez la pièce demandée (PDF ou photo, 4 Mo max). Une pièce déposée pour une note de frais y est rattachée automatiquement.</div>
        {liste.length===0&&<div style={{fontSize:12,color:C.muted}}>{actives.length===0?"Aucune demande en cours : votre cabinet n'attend rien de vous.":"Rien à afficher."}</div>}
        {liste.map(x=><div key={x.id} style={{borderTop:`1px solid ${C.border}`,padding:"8px 0"}}>
          <div style={{fontSize:12}}>{x.type==="piece"?"📎":"❓"} <b>{x.titre}</b> <Pill color={x.statut==="ouverte"?C.orange:x.statut==="repondue"?C.blue:x.statut==="resolue"?C.green:C.muted}>{x.statut==="ouverte"?"À vous de répondre":x.statut==="repondue"?"Réponse envoyée":x.statut==="resolue"?"✅ Résolue":"Annulée"}</Pill><span style={{fontSize:10,color:C.muted}}> · {dateFr(x.created_at)}</span></div>
          {x.messages.map((msg:{id:string;auteur_type:string;texte:string|null;fichier:boolean;fichier_nom:string|null})=><div key={msg.id} style={{fontSize:11,marginTop:4,background:msg.auteur_type==="entreprise"?C.card2:"transparent",borderRadius:6,padding:"4px 8px"}}>
            <span style={{color:C.muted}}>{msg.auteur_type==="entreprise"?"Vous":msg.auteur_type==="robot"?"🤖 Robot Xyra":"Votre cabinet"} :</span> {msg.texte}{msg.fichier&&<button onClick={()=>ouvrirFichier(msg.id)} style={{background:"none",border:"none",color:C.gold,cursor:"pointer",fontSize:11,fontFamily:"inherit",marginLeft:6}}>📎 {msg.fichier_nom||"Pièce"}</button>}
          </div>)}
          {["ouverte","repondue"].includes(x.statut)&&<div style={{display:"flex",gap:6,marginTop:6,flexWrap:"wrap",alignItems:"center"}}>
            <input value={rep[x.id]||""} onChange={e=>setRep({...rep,[x.id]:e.target.value})} placeholder="Votre réponse" style={{...champ,flex:1,minWidth:180}}/>
            <input type="file" accept=".pdf,image/*" onChange={e=>setFic({...fic,[x.id]:e.target.files?.[0]||null})} style={{fontSize:11,color:C.muted,maxWidth:190}}/>
            <BtnGhost onClick={()=>repondre(x)}>{envoi?"Envoi…":"Envoyer"}</BtnGhost>
          </div>}
        </div>)}
        {demandes.length>actives.length&&<button onClick={()=>setVoirFermees(!voirFermees)} style={{background:"none",border:"none",color:C.gold,cursor:"pointer",fontSize:11,fontFamily:"inherit",padding:0,marginTop:6}}>{voirFermees?"Masquer les demandes fermées":`Voir l'historique (${demandes.length-actives.length} fermée(s))`}</button>}
      </Card>;
    })()}
    <Card><STitle>🤖 Ce que votre cabinet verra</STitle>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",marginBottom:10}}>
        {d.resume.bloquants>0?<Pill color={C.red}>🔴 {d.resume.bloquants} anomalie(s) bloquante(s)</Pill>:<Pill color={C.green}>🤖 Pré-révisé par le robot</Pill>}
        {d.resume.aVerifier>0&&<Pill color={C.orange}>🟠 {d.resume.aVerifier} point(s) à vérifier</Pill>}
        <Pill color={d.resume.ecartBanque?C.red:C.green}>{d.resume.ecartBanque?"⚠️ Compta ≠ Wallet":"✅ Compta = Wallet au centime"}</Pill>
        <span style={{fontSize:11,color:C.muted}}>{d.avancement.termines?`${d.avancement.verrouilles}/${d.avancement.termines} mois de ${d.avancement.annee} verrouillé(s)`:""}</span>
        {a?.statut==="active"&&d.resumeCycles?.total>0&&<Pill color={d.resumeCycles.aRevoir?C.red:C.gold}>🗂 Votre cabinet a validé {d.resumeCycles.supervises}/{d.resumeCycles.total} bloc(s){d.resumeCycles.aRevoir?` · ${d.resumeCycles.aRevoir} à revoir`:""}</Pill>}
        {a?.statut==="active"&&d.bilan?.visa&&<Pill color={d.bilan.statut==="vise"?C.gold:C.red}>{d.bilan.statut==="vise"?`🔏 Bilan ${d.bilan.annee} visé le ${dateFr(d.bilan.visa.le)}`:`⚠️ Bilan ${d.bilan.annee} modifié après le visa du cabinet`}</Pill>}
        {a?.statut==="active"&&d.moisValides?.filter((x:{statut:string})=>x.statut==="valide").length>0&&<Pill color={C.gold}>✅ {d.moisValides.filter((x:{statut:string})=>x.statut==="valide").length} mois validé(s) par le cabinet</Pill>}
      </div>
      {d.anomalies.length===0&&<div style={{fontSize:12,color:C.muted}}>Aucun point : votre comptabilité est prête pour votre cabinet.</div>}
      {d.anomalies.map(x=><details key={x.code} style={{borderTop:`1px solid ${C.border}`,padding:"8px 0"}}>
        <summary style={{cursor:"pointer",fontSize:12}}><span style={{color:x.niveau==="bloquant"?C.red:C.orange}}>{x.niveau==="bloquant"?"🔴":"🟠"}</span> <b>{x.titre}</b> <Pill color={x.niveau==="bloquant"?C.red:C.orange}>{x.nb}</Pill></summary>
        <div style={{fontSize:11,color:C.muted,margin:"6px 0"}}>{x.explication}</div>
        {x.elements.map((el,i)=><div key={i} style={{display:"flex",justifyContent:"space-between",gap:10,fontSize:11,padding:"3px 0"}}><span>{el.libelle}{el.date?<span style={{color:C.muted}}> · {dateFr(el.date)}</span>:null}</span><span>{el.montant!=null?fmt(el.montant,dev):""}</span></div>)}
        {x.nb>x.elements.length&&<div style={{fontSize:11,color:C.muted}}>… et {x.nb-x.elements.length} autre(s)</div>}
      </details>)}
    </Card>
  </div>;
};

// ─── PAGE TRESORERIE ──────────────────────────────────────────

export default PageCompta;
