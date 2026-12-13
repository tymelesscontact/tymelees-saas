"use client";
import { ouvrirWalletOnglet } from "../lib/ouvrirWallet";
import { encaissementsCA, deviseTx } from "../lib/chiffreAffaires";
import { useState, useEffect } from "react";
import { C, fmt, Card, CT, STitle, conv } from "../lib/ui";
import { chargesFixesMensuelles } from "../lib/coutEquipe";

const PageAccueil=({notifs,setNotifs,profil,setPage,activeCompany,vueGlobale})=>{
  const nonLus=notifs.filter(n=>!n.lu).length;
  useEffect(()=>{
    fetch("/api/signalements").then(r=>r.json()).then(d=>{
      if(d.signalements)setSignalementsOuverts(d.signalements.filter((s)=>s.statut!=="resolu"));
    }).catch(()=>{});
  },[]);
  const[loading,setLoading]=useState(true);
  const[caReel,setCaReel]=useState(0);
  const[caMoisDernier,setCaMoisDernier]=useState(0);
  const[margeNette,setMargeNette]=useState(0);
  const[commissionsAVirer,setCommissionsAVirer]=useState(0);
  const[leadsEnAttente,setLeadsEnAttente]=useState(0);
  const[prochainRdv,setProchainRdv]=useState<any>(null);
  const[ca7j,setCa7j]=useState([]);
  const[aiMsg,setAiMsg]=useState("");
  const[aiLoading,setAiLoading]=useState(false);
  const[aiInfo,setAiInfo]=useState("");
  const[alertes,setAlertes]=useState([]);
  const[scoreBusiness,setScoreBusiness]=useState(0);
  const[tendance,setTendance]=useState("stable");
  const[totalCharges,setTotalCharges]=useState(0);
  const[signalementsOuverts,setSignalementsOuverts]=useState([]);
  const[infoTenant,setInfoTenant]=useState(null);
  useEffect(()=>{
    fetch('/api/tenant-info').then(r=>r.json()).then(d=>{setInfoTenant(d);}).catch(()=>{});
  },[]);

  useEffect(()=>{
    const load=async()=>{
      try{
        const cid=(!vueGlobale&&activeCompany?.id)?`&company_id=${activeCompany.id}`:"";
        // Le CA du mois et du mois dernier doit couvrir toutes les transactions de la periode (pas seulement les 100 dernieres).
        const dm=new Date();const depuis=new Date(dm.getFullYear(),dm.getMonth()-1,1).toISOString().slice(0,10);
        const[wRes,fRes,chRes,trRes]=await Promise.all([
          fetch(`/api/wallet?action=list&depuis=${depuis}${cid}`).then(r=>r.json()).catch(()=>({})),
          fetch(`/api/factures?action=list${cid}`).then(r=>r.json()).catch(()=>({})),
          fetch(`/api/charges${cid?"?"+cid.slice(1):""}`).then(r=>r.json()).catch(()=>({})),
          fetch(`/api/tresorerie${cid?"?"+cid.slice(1):""}`).then(r=>r.json()).catch(()=>({})),
        ]);
        const now=new Date();
        const moisActuel=now.getMonth(),anneeActuelle=now.getFullYear();
        const moisPrecedent=moisActuel===0?11:moisActuel-1;
        const anneePrecedente=moisActuel===0?anneeActuelle-1:anneeActuelle;
        const txs=wRes.transactions||[];
        let caM=0,caMp=0;
        // CA : regle commune (app/lib/chiffreAffaires.ts), chaque encaissement compte une seule fois
        // Montants affiches en euros : chaque encaissement converti depuis sa devise (inchange si deja en EUR)
        const encaissements=encaissementsCA(txs,fRes.factures||[],{vers:"EUR",conv});
        encaissements.forEach(e=>{
          const d=e.date,m=e.montant;
          if(d.getMonth()===moisActuel&&d.getFullYear()===anneeActuelle)caM+=m;
          if(d.getMonth()===moisPrecedent&&d.getFullYear()===anneePrecedente)caMp+=m;
        });
        setCaReel(caM);setCaMoisDernier(caMp);
        setTendance(caM>caMp?"hausse":caM<caMp?"baisse":"stable");
        const charges=(chRes.charges||[]);
        const totalCh=Math.round(chargesFixesMensuelles(charges,{vers:"EUR",conv})); // en euros, comme le CA
        setTotalCharges(totalCh);
        const marge=caM>0?Math.round(((caM-totalCh)/caM)*100):0;
        setMargeNette(Math.max(0,Math.min(100,marge)));
        const comm=txs.filter(t=>t.type==="commission"&&t.statut==="à_virer").reduce((a,t)=>{const d=deviseTx(t);return a+(d==="EUR"?Number(t.montant||0):conv(Number(t.montant||0),d,"EUR"));},0);
        setCommissionsAVirer(comm);
        try{
          const crmRes=await fetch(`/api/crm${cid?"?"+cid.slice(1):""}`).then(r=>r.json()).catch(()=>({}));
          setLeadsEnAttente((crmRes.leads||[]).filter(l=>l.etape==="Nouveau").length);
        }catch(e){}
        try{
          // Les vraies missions du Planning sont dans la table `missions`, lue par l'API (filtree par tenant).
          const auj=now.toISOString().slice(0,10);
          const mRes=await fetch(`/api/planning-missions?date_debut=${auj}`).then(r=>r.json()).catch(()=>({}));
          const prochaine=(mRes.missions||[])
            .filter((m:any)=>!["termine","annule","refusee"].includes(m.statut))
            .filter((m:any)=>vueGlobale||!activeCompany?.id||m.company_id===activeCompany.id)
            .sort((a:any,b:any)=>String(a.date_mission).localeCompare(String(b.date_mission))||String(a.heure||"").localeCompare(String(b.heure||"")))[0];
          // Le collaborateur est relie via missions_collaborateurs (collaborateur_nom n'est pas rempli a la creation).
          const nomsCollab=(prochaine?.missions_collaborateurs||[]).map((c:any)=>[c.equipe?.prenom,c.equipe?.nom].filter(Boolean).join(" ")).filter(Boolean).join(", ");
          setProchainRdv(prochaine?{date_mission:prochaine.date_mission,heure_debut:prochaine.heure,client_nom:prochaine.client_nom,service:prochaine.service,collaborateur:prochaine.collaborateur_nom||nomsCollab}:null);
        }catch(e){}
        const derniers7j=[];
        for(let i=6;i>=0;i--){
          const d=new Date();d.setDate(d.getDate()-i);
          const label=d.toLocaleDateString("fr",{weekday:"short"});
          const ca=encaissements.filter(e=>e.date.toDateString()===d.toDateString()).reduce((a,e)=>a+e.montant,0);
          derniers7j.push({label,ca});
        }
        setCa7j(derniers7j);
        // Score santé : le même partout, calculé par la Trésorerie
        setScoreBusiness(Number(trRes.scoreFinancier||0));
      }catch(e){console.error("Accueil:",e);}
      setLoading(false);
    };
    load();
  },[vueGlobale,activeCompany?.id]);

  const genererBrief=async()=>{
    setAiLoading(true);setAiInfo("");
    try{
      const res=await fetch("/api/brief-ia",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"generer"})});
      if(res.status===429){setAiInfo("Patientez une minute avant de régénérer.");setAiLoading(false);return;}
      const data=await res.json();
      if(data.texte){setAiMsg(data.texte);setAlertes(data.alertes||[]);}
      else{
        // Les alertes sont calculees sans l'IA : elles restent affichees meme quand l'assistant est en panne.
        setAiMsg("L'assistant IA est momentanément indisponible.");
        if(data.alertes)setAlertes(data.alertes);
      }
    }catch(e){setAiMsg("L'assistant IA est momentanément indisponible.");}
    setAiLoading(false);
  };
  useEffect(()=>{
    fetch("/api/brief-ia").then(r=>r.json()).then(d=>{
      if(d.texte){setAiMsg(d.texte);setAlertes(d.alertes||[]);}
      else genererBrief();
    }).catch(()=>genererBrief());
  },[]);

  const priorites=[];
  if(commissionsAVirer>0)priorites.push({icon:"🟠",txt:`${fmt(commissionsAVirer)} de commissions partenaires à virer`,act:"wallet",onglet:"commissions"});
  if(leadsEnAttente>0)priorites.push({icon:"🔴",txt:`${leadsEnAttente} lead(s) CRM en attente`,act:"crm"});
  if(priorites.length===0)priorites.push({icon:"🟢",txt:"Tout est à jour — bonne journée !",act:null});

  const meteo=tendance==="hausse"?{icon:"☀️",txt:`CA en hausse (+${caMoisDernier>0?Math.round(((caReel-caMoisDernier)/caMoisDernier)*100):0}%)`,color:C.green}:tendance==="baisse"?{icon:"🌧️",txt:"CA en baisse vs mois dernier",color:C.red}:{icon:"⛅",txt:"CA stable",color:C.gold};
  const maxCa=Math.max(...ca7j.map(d=>d.ca),1);

  return <div style={{padding:20}}>
    {signalementsOuverts.length>0 && <div onClick={()=>setPage("planning")} style={{background:`${C.red}18`,border:`1px solid ${C.red}`,borderRadius:8,padding:12,marginBottom:14,cursor:"pointer",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <div style={{fontSize:13,fontWeight:600}}>🚨 {signalementsOuverts.length} signalement{signalementsOuverts.length>1?"s":""} en attente</div>
      <div style={{fontSize:11,color:C.red}}>Voir →</div>
    </div>}
    <div style={{background:`linear-gradient(135deg,${C.card},#0A1A14)`,border:`1px solid ${C.gold}33`,borderRadius:16,padding:24,marginBottom:16}}>
      <div style={{fontSize:9,color:C.gold,letterSpacing:"0.2em",marginBottom:6}}>XYRA · OWNER DASHBOARD</div>
      {!vueGlobale&&activeCompany?<div style={{fontSize:11,color:C.muted,marginBottom:4}}>{activeCompany.nom}{activeCompany.siret&&<span> · SIRET {activeCompany.siret}</span>}</div>
      :infoTenant?.societe&&<div style={{fontSize:11,color:C.muted,marginBottom:4}}>{infoTenant.societe}{infoTenant.siret&&<span> · SIRET {infoTenant.siret}</span>}</div>}
      <div style={{fontSize:26,fontWeight:700,color:C.text,fontFamily:"Georgia,serif",marginBottom:4}}>Bonjour ✦</div>
      <div style={{fontSize:11,color:C.muted,marginBottom:16,display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        {new Date().toLocaleDateString("fr-FR",{weekday:"long",year:"numeric",month:"long",day:"numeric"})} · Paris
        <span style={{background:`${meteo.color}22`,color:meteo.color,border:`1px solid ${meteo.color}44`,borderRadius:20,padding:"2px 10px",fontSize:10,fontWeight:600}}>{meteo.icon} {meteo.txt}</span>
      </div>
      <div style={{background:`${C.purple}11`,border:`1px solid ${C.purple}33`,borderRadius:10,padding:12,marginBottom:16,minHeight:52}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
          <div style={{fontSize:10,color:C.purple,fontWeight:600}}>🤖 Brief IA du matin — Claude · connecté à tous les modules</div>
          <div onClick={()=>!aiLoading&&genererBrief()} style={{fontSize:10,color:C.muted,cursor:aiLoading?"default":"pointer",opacity:aiLoading?0.5:1}}>🔄 Régénérer</div>
        </div>
        {aiLoading?<div style={{fontSize:11,color:C.muted}}>⏳ Analyse en cours...</div>:<div style={{fontSize:12,color:C.text,lineHeight:1.7}}>{aiMsg||"—"}</div>}
        {!aiLoading&&aiInfo&&<div style={{fontSize:10,color:C.muted,marginTop:6}}>{aiInfo}</div>}
        {!aiLoading&&alertes.length>0&&<div style={{display:"flex",flexWrap:"wrap",gap:6,marginTop:10}}>
          {alertes.map((a,i)=><div key={i} onClick={()=>setPage(a.page)} style={{fontSize:10,background:C.card2,border:`1px solid ${C.border}`,borderRadius:20,padding:"4px 10px",cursor:"pointer",display:"flex",alignItems:"center",gap:4}}><span>{a.icone}</span><span>{a.texte}</span></div>)}
        </div>}
      </div>
      <div style={{display:"flex",gap:20,flexWrap:"wrap"}}>
        <div style={{borderLeft:`2px solid ${C.gold}`,paddingLeft:12}}><div style={{fontSize:9,color:C.muted}}>Score santé</div><div style={{fontSize:16,fontWeight:700,color:C.gold}}>{loading?"—":scoreBusiness+"/100"}</div></div>
        <div style={{borderLeft:`2px solid ${C.green}`,paddingLeft:12}}><div style={{fontSize:9,color:C.muted}}>CA ce mois</div><div style={{fontSize:16,fontWeight:700,color:C.green}}>{loading?"—":fmt(caReel)}</div></div>
        <div style={{borderLeft:`2px solid ${C.teal}`,paddingLeft:12}}><div style={{fontSize:9,color:C.muted}}>Marge nette</div><div style={{fontSize:16,fontWeight:700,color:C.teal}}>{loading?"—":margeNette+"%"}</div></div>
        <div style={{borderLeft:`2px solid ${C.orange}`,paddingLeft:12}}><div style={{fontSize:9,color:C.muted}}>Messages</div><div style={{fontSize:16,fontWeight:700,color:C.orange}}>{nonLus} non lus</div></div>
        {!loading&&commissionsAVirer>0&&<div style={{borderLeft:`2px solid ${C.red}`,paddingLeft:12}}><div style={{fontSize:9,color:C.muted}}>Commissions à virer</div><div style={{fontSize:16,fontWeight:700,color:C.red}}>{fmt(commissionsAVirer)}</div></div>}
      </div>
    </div>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
      <Card>
        <STitle>🔥 Priorités du jour (calculées)</STitle>
        {priorites.map((p,i)=><div key={i} onClick={()=>{if(!p.act)return;if(p.onglet)ouvrirWalletOnglet(p.onglet,setPage);else setPage(p.act);}} style={{display:"flex",gap:8,padding:"7px 8px",borderRadius:6,marginBottom:5,cursor:p.act?"pointer":"default",background:C.card2,border:`1px solid ${C.border}`}}><span>{p.icon}</span><span style={{fontSize:11,flex:1}}>{p.txt}</span>{p.act&&<span style={{fontSize:10,color:C.gold,fontWeight:600}}>→</span>}</div>)}
        {prochainRdv&&<div style={{marginTop:8,background:`${C.blue}11`,border:`1px solid ${C.blue}33`,borderRadius:8,padding:"8px 10px",fontSize:11}}><div style={{color:C.blue,fontWeight:600,marginBottom:2}}>📅 Prochain RDV</div><div style={{color:C.text}}>{prochainRdv.client_nom}{prochainRdv.service?` — ${prochainRdv.service}`:""}</div><div style={{color:C.muted,fontSize:10}}>{prochainRdv.date_mission}{prochainRdv.heure_debut?` à ${prochainRdv.heure_debut}`:""}{prochainRdv.collaborateur?` · ${prochainRdv.collaborateur}`:""}</div></div>}
      </Card>
      <Card>
        <STitle>📊 Métriques clés (réelles)</STitle>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
          <CT style={{textAlign:"center"}}><div style={{fontSize:9,color:C.muted,marginBottom:3}}>CA Mois</div><div style={{fontSize:16,fontWeight:700,color:C.green}}>{loading?"—":fmt(caReel)}</div>{!loading&&caMoisDernier>0&&<div style={{fontSize:9,color:caReel>=caMoisDernier?C.green:C.red}}>{caReel>=caMoisDernier?"↗":"↘"} vs mois dernier</div>}</CT>
          <CT style={{textAlign:"center"}}><div style={{fontSize:9,color:C.muted,marginBottom:3}}>Leads CRM</div><div style={{fontSize:16,fontWeight:700,color:C.orange}}>{loading?"—":leadsEnAttente}</div><div style={{fontSize:9,color:C.muted}}>Nouveaux</div></CT>
          <CT style={{textAlign:"center"}}><div style={{fontSize:9,color:C.muted,marginBottom:3}}>Marge</div><div style={{fontSize:16,fontWeight:700,color:C.teal}}>{loading?"—":margeNette+"%"}</div><div style={{fontSize:9,color:C.muted}}>Estimée</div></CT>
          <CT style={{textAlign:"center"}}><div style={{fontSize:9,color:C.muted,marginBottom:3}}>Score</div><div style={{fontSize:16,fontWeight:700,color:C.gold}}>{loading?"—":scoreBusiness+"/100"}</div><div style={{fontSize:9,color:scoreBusiness>=70?C.green:scoreBusiness>=50?C.gold:C.red}}>{loading?"—":scoreBusiness>=70?"🟢 Bon":scoreBusiness>=50?"🟡 Correct":"🔴 À améliorer"}</div></CT>
        </div>
      </Card>
    </div>
    <Card style={{marginBottom:12}}>
      <STitle>📈 CA 7 derniers jours (temps réel)</STitle>
      {ca7j.every(d=>d.ca===0)?<div style={{fontSize:12,color:C.muted,textAlign:"center",padding:"20px 0"}}>Aucune transaction confirmée — les paiements apparaîtront ici automatiquement.</div>
      :<div style={{display:"flex",alignItems:"flex-end",gap:6,height:100,padding:"10px 0"}}>{ca7j.map((d,i)=>{const h=Math.round((d.ca/maxCa)*80)+4;return <div key={i} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:3}}><div style={{fontSize:9,color:d.ca>0?C.gold:C.muted,fontWeight:600}}>{d.ca>0?fmt(d.ca).replace(" €",""):""}</div><div style={{width:"100%",height:h,background:d.ca>0?`linear-gradient(180deg,${C.gold},${C.gold}88)`:`${C.border}44`,borderRadius:"3px 3px 0 0",minHeight:4}}/><div style={{fontSize:9,color:C.muted}}>{d.label}</div></div>;})}
      </div>}
    </Card>
    <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10}}>
      {[{icon:"💳",label:"Wallet",page:"wallet",val:loading?"—":commissionsAVirer>0?`⚠ ${fmt(commissionsAVirer)} à virer`:"À jour",color:commissionsAVirer>0?C.orange:C.teal},{icon:"◎",label:"CRM",page:"crm",val:loading?"—":`${leadsEnAttente} leads`,color:C.blue},{icon:"◧",label:"Devis",page:"devis",val:"Créer un devis",color:C.gold},{icon:"📊",label:"Analytique",page:"analytique",val:loading?"—":tendance==="hausse"?"CA ↗":"CA stable",color:tendance==="hausse"?C.green:C.gold}].map((c,i)=><Card key={i} style={{cursor:"pointer",borderColor:`${c.color}33`,textAlign:"center"}} onClick={()=>setPage(c.page)}><div style={{fontSize:24,marginBottom:6}}>{c.icon}</div><div style={{fontSize:11,fontWeight:600,color:C.text,marginBottom:2}}>{c.label}</div><div style={{fontSize:11,fontWeight:700,color:c.color}}>{c.val}</div></Card>)}
    </div>
  </div>;
};


export default PageAccueil;
