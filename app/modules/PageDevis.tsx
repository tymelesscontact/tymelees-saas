"use client";
import { useState, useEffect } from "react";
import { C, fmt as fmtBase, Card, CT, Btn, BtnGhost, TH, Td, KPI, STitle, Pill, Inp, Sel, SM } from "../lib/ui";
import { hasAccess } from "../lib/plans";
import { generateDevisHTML, tenantDevisDepuisSnapshot } from "../lib/generateDevis";
import { reglesPays, snapshotSociete } from "../lib/pays";

const PageDevis=({plan, modulesActifs,showToast,profil,activeCompany,UpgradeWall})=>{
  // Pays et devise de la societe active : montants et TVA proposee (France et euro par defaut)
  const reglesDevis=reglesPays(activeCompany?.pays);
  const deviseDevis=activeCompany?.devise||reglesDevis.devise;
  const tvaPays=activeCompany?reglesDevis.tauxDefaut:20;
  const fmt=(v,d?)=>fmtBase(v,d||deviseDevis);
  const MODELES=[
    {id:"airbnb",label:"Nettoyage Airbnb",lignes:[{desc:"Nettoyage complet appartement",qte:1,pu:180,tva:tvaPays},{desc:"Blanchisserie linge de lit",qte:1,pu:45,tva:tvaPays},{desc:"Réassort produits accueil",qte:1,pu:25,tva:tvaPays}]},
    {id:"bureau",label:"Nettoyage bureaux",lignes:[{desc:"Nettoyage bureaux (surface)",qte:1,pu:280,tva:tvaPays},{desc:"Nettoyage sanitaires",qte:1,pu:80,tva:tvaPays},{desc:"Vitrerie intérieure",qte:1,pu:120,tva:tvaPays}]},
    {id:"jet",label:"Jet privé",lignes:[{desc:"Nettoyage cabine jet privé",qte:1,pu:1200,tva:tvaPays},{desc:"Désinfection complète",qte:1,pu:400,tva:tvaPays},{desc:"Réassort catering bord",qte:1,pu:800,tva:tvaPays}]},
    {id:"yacht",label:"Yacht / Bateau",lignes:[{desc:"Nettoyage pont et coque",qte:1,pu:1800,tva:tvaPays},{desc:"Entretien intérieur yacht",qte:1,pu:1200,tva:tvaPays}]},
    {id:"rapatriement",label:"Rapatriement de corps",lignes:[{desc:"Prise en charge et transport",qte:1,pu:3200,tva:0},{desc:"Formalités administratives",qte:1,pu:800,tva:0},{desc:"Accompagnement famille",qte:1,pu:400,tva:0}]},
    {id:"custom",label:"Personnalisé",lignes:[{desc:"",qte:1,pu:0,tva:tvaPays}]},
  ];

  const[devis,setDevis]=useState([]);
  const[loadingDevis,setLoadingDevis]=useState(true);
  const loadDevis=async()=>{
    try{
      const companyParam=activeCompany?.id?`&company_id=${activeCompany.id}`:'';
      const res=await fetch('/api/devis?action=list'+companyParam);
      const data=await res.json();
      if(data.devis)setDevis(data.devis.map(d=>({
        id:d.reference,dbId:d.id,client:d.client_nom,email:d.client_email,tel:d.client_tel,
        service:d.service,montant:Number(d.montant),statut:d.statut,
        date:new Date(d.created_at).toLocaleDateString("fr"),
        lignes:d.lignes||[],remise:0,note:d.notes||"",vu:!!d.validé_at,
        tauxTva:Number(d.taux_tva ?? 20),description:d.description||"",
        html:d.html||"",
      })));
    }catch(e){console.error("Devis:",e);}
    setLoadingDevis(false);
  };
  useEffect(()=>{loadDevis();},[activeCompany?.id]);
  const[branding,setBranding]=useState(null);
  useEffect(()=>{
    fetch('/api/branding').then(r=>r.json()).then(d=>{if(d.branding)setBranding(d.branding);}).catch(()=>{});
  },[]);
  const[peutSignerDevisManuel,setPeutSignerDevisManuel]=useState(false);
  useEffect(()=>{
    fetch('/api/whoami').then(r=>r.json()).then(d=>setPeutSignerDevisManuel(!!d.peutSignerDevisManuel)).catch(()=>{});
  },[]);
  const[catalogue,setCatalogue]=useState([]);
  useEffect(()=>{
    fetch('/api/services-catalogue?action=catalogue').then(r=>r.json()).then(d=>{if(d.services)setCatalogue(d.services);}).catch(()=>{});
  },[]);
  const[produits,setProduits]=useState([]);
  useEffect(()=>{
    fetch('/api/produits-catalogue?action=liste').then(r=>r.json()).then(d=>{if(d.produits)setProduits(d.produits.filter(p=>p.vente_active!==false));}).catch(()=>{});
  },[]);
  const[onglet,setOnglet]=useState("liste");
  const[showCreate,setShowCreate]=useState(false);
  const[modeleId,setModeleId]=useState("airbnb");
  const[form,setForm]=useState({client:"",email:"",tel:"",adresse:"",objet:"",validite:"30",remise:0,note:""});
  const[lignes,setLignes]=useState(MODELES[0].lignes.map(l=>({...l})));
  const[signEtape,setSignEtape]=useState(null);
  const[relanceId,setRelanceId]=useState(null);
  const[filtreStatut,setFiltreStatut]=useState("tous");

  const tabs=[{id:"liste",label:"📋 Tous les devis"},{id:"creer",label:"✍ Créer un devis"},{id:"modeles",label:"📁 Modèles"},{id:"relances",label:"🤖 Relances IA"},{id:"stats",label:"📊 Stats"}];

  const totalHT=lignes.reduce((a,l)=>a+l.qte*l.pu,0);
  const totalTVA=lignes.reduce((a,l)=>a+l.qte*l.pu*(l.tva/100),0);
  const totalRemise=totalHT*(form.remise/100);
  const totalTTC=totalHT+totalTVA-totalRemise;

  const statutColor={brouillon:C.muted,envoyé:C.blue,vu:C.purple,signé:C.green,payé:C.teal,refusé:C.red,en_attente:C.orange};

  const handleModele=(id)=>{
    setModeleId(id);
    const m=MODELES.find(x=>x.id===id);
    if(m) setLignes(m.lignes.map(l=>({...l})));
  };

  const ajouterLigne=()=>setLignes(ls=>[...ls,{desc:"",qte:1,pu:0,tva:tvaPays}]);
  const ajouterLigneDepuisCatalogue=(cle)=>{
    const[type,id]=cle.split(":");
    if(type==="svc"){
      const service=catalogue.find(s=>s.id===id);
      if(!service)return;
      setLignes(ls=>[...ls,{desc:service.nom,qte:1,pu:Number(service.prix_standard)||0,tva:tvaPays}]);
    }else if(type==="prod"){
      const produit=produits.find(p=>p.id===id);
      if(!produit)return;
      setLignes(ls=>[...ls,{desc:produit.nom,qte:1,pu:Number(produit.prix_vente)||0,tva:tvaPays}]);
    }
  };
  const supprimerLigne=(i)=>setLignes(ls=>ls.filter((_,j)=>j!==i));
  const updateLigne=(i,k,v)=>setLignes(ls=>ls.map((l,j)=>j===i?{...l,[k]:v}:l));

  const creerDevis=async(statut="brouillon")=>{
    if(!form.client)return showToast("⚠️ Remplissez le nom du client");
    const serviceLabel=form.objet||MODELES.find(m=>m.id===modeleId)?.label||"Devis";
    const descriptionResume=lignes.map(l=>`${l.desc||"Ligne"} x${l.qte} — ${fmt(Number(l.pu)||0)}`).join("; ");
    try{
      const tauxTvaMoyen=totalHT>0?Math.round((totalTVA/totalHT)*100):20;
      const res=await fetch('/api/devis',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          clientName:form.client,clientPhone:form.tel,clientEmail:form.email,clientAdresse:form.adresse,
          service:serviceLabel,description:descriptionResume,
          montant:Math.round(totalTTC),lignes,notes:form.note,taux_tva:tauxTvaMoyen,statut,
          validite:Number(form.validite)||30,remise:Number(form.remise)||0,
          company_id:activeCompany?.id||null,
        }),
      });
      const data=await res.json();
      if(!data.success){showToast("❌ "+(data.error||"Erreur lors de la creation du devis"));return null;}
      const nd={id:data.numeroDevis,client:form.client,email:form.email,tel:form.tel,service:serviceLabel,montant:Math.round(totalTTC),statut,date:new Date().toLocaleDateString("fr"),lignes:[...lignes],remise:form.remise,note:form.note,vu:false};
      loadDevis();
      return nd;
    }catch(e){showToast("❌ Erreur de connexion");return null;}
  };

  const resetForm=()=>{
    setForm({client:"",email:"",tel:"",adresse:"",objet:"",validite:"30",remise:0,note:""});
    setLignes(MODELES[0].lignes.map(l=>({...l})));
    setOnglet("liste");
  };

  // Repart des lignes/objet d'un devis existant pour en creer un nouveau --
  // le client est laisse vide volontairement (on duplique la prestation,
  // pas forcement pour le meme client).
  const dupliquerDevis=(d)=>{
    setModeleId("custom");
    setLignes((d.lignes&&d.lignes.length>0?d.lignes:[{desc:d.service||"",qte:1,pu:d.montant||0,tva:d.tauxTva||20}]).map(l=>({...l})));
    setForm(f=>({...f,client:"",email:"",tel:"",adresse:"",objet:d.service||"",validite:"30",remise:0,note:d.note||""}));
    setOnglet("creer");
    showToast("📋 Devis duplique — renseignez le client et verifiez les lignes");
  };

  const boutonImprimerApercu=`<button onclick="window.print()" style="position:fixed;bottom:24px;right:24px;background:#C9A84C;color:#000;border:none;padding:10px 24px;border-radius:6px;font-weight:700;cursor:pointer;font-family:sans-serif;" class="btn-imprimer-apercu">🖨 Imprimer / Enregistrer en PDF</button><style>@media print{.btn-imprimer-apercu{display:none;}}</style>`;
  const ouvrirApercu=(html)=>{
    const win=window.open("","_blank");
    if(!win)return showToast("⚠️ Autorisez les pop-ups pour voir l'aperçu");
    const avecBouton=html.includes("</body>")?html.replace("</body>",boutonImprimerApercu+"</body>"):html+boutonImprimerApercu;
    win.document.write(avecBouton);
    win.document.close();
  };

  // Apercu du brouillon en cours de creation : meme fonction generateDevisHTML
  // que celle utilisee reellement a l'enregistrement -- ce qui est affiche ici
  // est exactement ce qui sera genere si on sauvegarde maintenant.
  const apercuPDF=()=>{
    if(!form.client)return showToast("⚠️ Remplissez le nom du client");
    const tauxTvaMoyen=totalHT>0?Math.round((totalTVA/totalHT)*100):20;
    const html=generateDevisHTML({
      clientName:form.client,clientPhone:form.tel,clientEmail:form.email,clientAdresse:form.adresse,
      service:form.objet||MODELES.find(m=>m.id===modeleId)?.label||"Devis",
      description:lignes.map(l=>`${l.desc||"Ligne"} x${l.qte} — ${fmt(Number(l.pu)||0)}`).join("; "),
      montant:String(Math.round(totalTTC)),
      dateDevis:new Date().toLocaleDateString("fr-FR"),
      dateExpiration:new Date(Date.now()+(Number(form.validite)||30)*86400000).toLocaleDateString("fr-FR"),
      numeroDevis:"APERÇU (brouillon)",
      lignes,tauxTva:tauxTvaMoyen,remise:Number(form.remise)||0,
      // Meme identite que celle qui sera enregistree (societe active, sinon le compte)
      tenant:tenantDevisDepuisSnapshot(snapshotSociete(activeCompany||null,branding||null,reglesDevis)),
    });
    ouvrirApercu(html);
  };

  // Apercu d'un devis deja enregistre : on affiche le document reellement
  // stocke (generateDevisHTML au moment de la creation) -- exactement ce que
  // le client a recu et signe, plutot qu'un resume reconstruit a part qui
  // pourrait diverger de l'original.
  const apercuPDFExistant=(d)=>{
    if(!d.html){
      showToast("⚠️ Document non disponible pour ce devis (cree avant cette fonctionnalite)");
      return;
    }
    ouvrirApercu(d.html);
  };

  const relancerDevis=async(d)=>{
    showToast("📤 Envoi en cours...");
    try{
      const res=await fetch('/api/devis/notify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:d.id})});
      const data=await res.json();
      if(data.success){
        const sent=[];
        if(data.results?.email)sent.push("email");
        if(data.results?.whatsapp)sent.push("WhatsApp");
        showToast(sent.length?`✅ Relance envoyée à ${d.client} par ${sent.join(" et ")}`:"⚠️ Échec de l'envoi — vérifiez la config");
      }else showToast("❌ "+(data.error||"Erreur d'envoi"));
    }catch(e){showToast("❌ Erreur de connexion");}
  };

  const creerEtEnvoyer=async()=>{
    if(!form.client)return showToast("⚠️ Remplissez le nom du client");
    if(!form.email&&!form.tel)return showToast("⚠️ Ajoutez un email ou un téléphone pour envoyer le devis");
    const nd=await creerDevis("envoyé");
    if(!nd)return;
    showToast("📤 Envoi en cours...");
    try{
      const res=await fetch('/api/devis/notify',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:nd.id,client:nd.client,email:nd.email,tel:nd.tel,service:nd.service,montant:nd.montant,lignes:nd.lignes,note:nd.note}),
      });
      const data=await res.json();
      if(data.success){
        const sent=[];
        if(data.results?.email)sent.push("email");
        if(data.results?.whatsapp)sent.push("WhatsApp");
        showToast(sent.length?`✅ Devis ${nd.id} envoyé par ${sent.join(" et ")} !`:"⚠️ Devis créé mais l'envoi a échoué — vérifiez la config");
      }else{
        showToast("⚠️ Devis créé mais l'envoi a échoué");
      }
    }catch(e){
      showToast("⚠️ Devis créé mais erreur de connexion lors de l'envoi");
    }
    resetForm();
  };

  const filtred=filtreStatut==="tous"?devis:devis.filter(d=>d.statut===filtreStatut);
  const[editDevis,setEditDevis]=useState(null);
  const majStatutDevis=async(dbId,champs,msgSucces)=>{
    try{
      const res=await fetch('/api/devis',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:dbId,...champs})});
      const data=await res.json();
      if(data.success){showToast(msgSucces);loadDevis();}
      else showToast("❌ "+(data.error||"Erreur"));
    }catch(e){showToast("❌ Erreur de connexion");}
  };
  const convertirEnFacture=async(d)=>{
    const taux=d.tauxTva||20;
    const montantHT=Math.round((d.montant/(1+taux/100))*100)/100;
    try{
      const res=await fetch('/api/factures',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          action:'creer',client_nom:d.client,client_email:d.email,client_tel:d.tel,
          description:d.description||d.service,montant_ht:montantHT,taux_tva:taux,devis_id:d.dbId,
        }),
      });
      const data=await res.json();
      if(data.success&&data.facture){
        showToast("✅ Facture "+data.facture.numero+" creee — en attente de paiement");
        loadDevis();
      }else{
        showToast("❌ Erreur creation facture: "+(data.error||"inconnue"));
      }
    }catch(e){showToast("❌ Erreur de connexion facture");}
  };
  const sauverEditDevis=async()=>{
    if(!editDevis)return;
    await majStatutDevis(editDevis.dbId,{client_nom:editDevis.client,client_email:editDevis.email,client_tel:editDevis.tel,service:editDevis.service,montant:editDevis.montant,notes:editDevis.note},"✅ Devis mis à jour");
    setEditDevis(null);
  };
  const supprimerDevis=async()=>{
    if(!editDevis)return;
    if(!window.confirm("Supprimer definitivement le devis "+editDevis.id+" ?"))return;
    try{
      const res=await fetch("/api/devis?id="+editDevis.dbId,{method:"DELETE"});
      const data=await res.json();
      if(data.success){showToast("🗑 Devis "+editDevis.id+" supprime");setEditDevis(null);loadDevis();}
      else showToast("❌ "+(data.error||"Erreur inconnue"));
    }catch(e){showToast("❌ Erreur de connexion");}
  };

  if(!hasAccess(plan,"devis",modulesActifs))return <div style={{padding:20}}><UpgradeWall page="devis" plan={plan}/></div>;

  return <div style={{padding:20}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
      <div><div style={{fontSize:18,fontWeight:700,color:C.text,fontFamily:"Georgia,serif"}}>◧ {profil?.termes?.devis||"Devis"}</div>
        <div style={{fontSize:11,color:C.muted}}>Créateur complet · PDF · WhatsApp · Signature électronique · {devis.length} {(profil?.termes?.devis||"devis").toLowerCase()}</div></div>
      <div style={{display:"flex",gap:8}}>
        <Btn onClick={()=>setOnglet("creer")}>+ Nouveau devis</Btn>
      </div>
    </div>

    <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:10,marginBottom:14}}>
      {[["Total",devis.length,C.blue],["Signés",devis.filter(d=>d.statut==="signé"||d.statut==="payé").length,C.green],["En attente",devis.filter(d=>d.statut==="en_attente"||d.statut==="envoyé").length,C.orange],["CA signé",fmt(devis.filter(d=>d.statut==="signé"||d.statut==="payé").reduce((a,d)=>a+d.montant,0)),C.gold],["Taux conversion",Math.round(devis.filter(d=>d.statut==="signé"||d.statut==="payé").length/devis.length*100)+"%",C.teal]].map(([l,v,c],i)=><CT key={i}><div style={{fontSize:9,color:C.muted,textTransform:"uppercase",letterSpacing:"0.1em",marginBottom:6}}>{l}</div><div style={{fontSize:18,fontWeight:700,color:c}}>{v}</div></CT>)}
    </div>

    <div style={{marginBottom:14,display:"flex",gap:4,background:C.card2,borderRadius:8,padding:4,flexWrap:"wrap"}}>
      {tabs.map(t=><button key={t.id} onClick={()=>setOnglet(t.id)} style={{background:onglet===t.id?C.card:"transparent",color:onglet===t.id?C.gold:C.muted,border:onglet===t.id?`1px solid ${C.border}`:"1px solid transparent",borderRadius:6,padding:"5px 10px",cursor:"pointer",fontSize:11,fontFamily:"inherit",fontWeight:onglet===t.id?600:400,whiteSpace:"nowrap"}}>{t.label}</button>)}
    </div>

    {/* ── LISTE ── */}
    {onglet==="liste"&&<div>
      <div style={{display:"flex",gap:6,marginBottom:12,flexWrap:"wrap"}}>
        {["tous","brouillon","envoyé","vu","signé","payé","refusé"].map(s=><button key={s} onClick={()=>setFiltreStatut(s)} style={{background:filtreStatut===s?C.gold:"transparent",color:filtreStatut===s?"#000":C.muted,border:`1px solid ${filtreStatut===s?C.gold:C.border}`,borderRadius:20,padding:"4px 12px",cursor:"pointer",fontSize:11,fontFamily:"inherit",fontWeight:filtreStatut===s?700:400,textTransform:"capitalize"}}>{s}</button>)}
      </div>
      <Card>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><TH>N° {profil?.termes?.devis||"Devis"}</TH><TH>{profil?.termes?.client||"Client"}</TH><TH>Service</TH><TH>Montant TTC</TH><TH>Date</TH><TH>Statut</TH><TH>Actions</TH></tr></thead>
          <tbody>{filtred.map((d,i)=><tr key={i} onClick={()=>setEditDevis({...d})} style={{cursor:"pointer"}}>
            <Td style={{color:C.gold,fontWeight:700}}>{d.id}</Td>
            <Td style={{fontWeight:600}}>{d.client}</Td>
            <Td style={{color:C.muted,fontSize:11}}>{d.service}</Td>
            <Td style={{color:C.green,fontWeight:700,fontSize:14}}>{fmt(d.montant)}</Td>
            <Td style={{color:C.muted,fontSize:10}}>{d.date}</Td>
            <Td><Pill color={statutColor[d.statut]||C.muted}>{d.statut}</Pill></Td>
            <Td onClick={e=>e.stopPropagation()}><div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
              {d.statut==="brouillon"&&<Btn onClick={()=>majStatutDevis(d.dbId,{statut:"envoyé"},`📤 Devis ${d.id} marqué envoyé`)} style={{fontSize:9,padding:"3px 7px"}}>📤 Envoyer</Btn>}
              {(d.statut==="envoyé"||d.statut==="vu")&&<Btn onClick={()=>setSignEtape({id:d.id,dbId:d.dbId,client:d.client})} style={{fontSize:9,padding:"3px 7px",background:C.green}}>🔗 Lien signature</Btn>}
              {d.statut==="signé"&&<Btn onClick={()=>convertirEnFacture(d)} style={{fontSize:9,padding:"3px 7px",background:C.teal}}>🧾 Facturer</Btn>}
              <BtnGhost onClick={()=>apercuPDFExistant(d)} style={{fontSize:9,padding:"3px 7px"}}>PDF</BtnGhost>
              <BtnGhost onClick={()=>relancerDevis(d)} style={{fontSize:9,padding:"3px 7px"}}>WA</BtnGhost>
              <BtnGhost onClick={()=>dupliquerDevis(d)} style={{fontSize:9,padding:"3px 7px"}} title="Dupliquer">📋</BtnGhost>
            </div></Td>
          </tr>)}</tbody>
        </table>
      </Card>
      {signEtape&&<div style={{position:"fixed",inset:0,background:"#000000AA",display:"flex",alignItems:"center",justifyContent:"center",zIndex:999}}>
        <Card style={{width:440,maxWidth:"90vw"}}>
          <div style={{fontSize:14,fontWeight:700,marginBottom:4}}>🔗 Lien de signature</div>
          <div style={{fontSize:11,color:C.muted,marginBottom:14}}>Devis {signEtape.id} · {signEtape.client}</div>
          <div style={{fontSize:11,color:C.text,lineHeight:1.7,marginBottom:14}}>Le client signe lui-même en ligne, via le lien qui lui a été envoyé. Ce bouton renvoie ce lien par email et/ou WhatsApp — rien n'est signé ici.</div>
          <div style={{display:"flex",gap:8,marginBottom:peutSignerDevisManuel?14:0}}>
            <Btn onClick={async()=>{await relancerDevis({id:signEtape.id,dbId:signEtape.dbId,client:signEtape.client});setSignEtape(null);}}>📤 Renvoyer le lien</Btn>
            <BtnGhost onClick={()=>setSignEtape(null)}>Fermer</BtnGhost>
          </div>
          {peutSignerDevisManuel&&<div style={{borderTop:`1px solid ${C.border}`,paddingTop:12}}>
            <div style={{fontSize:10,color:C.muted,marginBottom:8}}>Le client a signé autrement (papier, accord téléphonique) ? Aucun email ni WhatsApp ne sera envoyé.</div>
            <Btn onClick={async()=>{await majStatutDevis(signEtape.dbId,{statut:"signé"},"✅ Devis marqué signé manuellement (aucun email/WhatsApp envoyé)");setSignEtape(null);}} style={{background:C.orange,width:"100%"}}>✍ Marquer signé manuellement</Btn>
          </div>}
        </Card>
      </div>}
      {editDevis&&<div style={{position:"fixed",inset:0,background:"#000000AA",display:"flex",alignItems:"center",justifyContent:"center",zIndex:999}}>
        <Card style={{width:480,maxWidth:"90vw",maxHeight:"85vh",overflowY:"auto"}}>
          <div style={{fontSize:14,fontWeight:700,marginBottom:4}}>✏ Modifier le devis {editDevis.id}</div>
          <div style={{fontSize:11,color:C.muted,marginBottom:14}}>Statut actuel : <Pill color={statutColor[editDevis.statut]||C.muted}>{editDevis.statut}</Pill></div>
          <div style={{display:"flex",flexDirection:"column",gap:10}}>
            <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Client</label><Inp value={editDevis.client} onChange={e=>setEditDevis(d=>({...d,client:e.target.value}))}/></div>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
              <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Email</label><Inp value={editDevis.email||""} onChange={e=>setEditDevis(d=>({...d,email:e.target.value}))}/></div>
              <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Téléphone</label><Inp value={editDevis.tel||""} onChange={e=>setEditDevis(d=>({...d,tel:e.target.value}))}/></div>
            </div>
            <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Service / Objet</label><Inp value={editDevis.service||""} onChange={e=>setEditDevis(d=>({...d,service:e.target.value}))}/></div>
            <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>{`Montant TTC (${deviseDevis})`}</label><Inp value={editDevis.montant} onChange={e=>setEditDevis(d=>({...d,montant:Number(e.target.value)||0}))}/></div>
            <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Note</label><Inp value={editDevis.note||""} onChange={e=>setEditDevis(d=>({...d,note:e.target.value}))} placeholder="Conditions, précisions..."/></div>
          </div>
          <div style={{display:"flex",gap:8,marginTop:16}}>
            <Btn onClick={sauverEditDevis}>💾 Enregistrer</Btn>
            <BtnGhost onClick={()=>setEditDevis(null)}>Annuler</BtnGhost>
            <BtnGhost onClick={supprimerDevis} style={{color:C.red,borderColor:C.red+"44"}}>🗑 Supprimer</BtnGhost>
          </div>
        </Card>
      </div>}
    </div>}

    {/* ── CRÉER ── */}
    {onglet==="creer"&&<div style={{display:"grid",gridTemplateColumns:"1fr 360px",gap:14}}>
      <div>
        <Card style={{marginBottom:12}}>
          <STitle>👤 Informations client</STitle>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
            {[["Client *","client","Nom ou raison sociale"],["Email","email","email@client.com"],["Téléphone WhatsApp","tel","+33 6..."],["Objet du devis","objet","Ex: Nettoyage Airbnb Montmartre"],["Adresse du client","adresse","12 rue de la Paix, 75002 Paris"]].map(([l,k,ph])=><div key={k}><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>{l}</label><Inp value={form[k]} onChange={e=>setForm(f=>({...f,[k]:e.target.value}))} placeholder={ph}/></div>)}
          </div>
        </Card>
        <Card style={{marginBottom:12}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10,gap:8,flexWrap:"wrap"}}>
            <STitle>📦 Lignes de prestation</STitle>
            <div style={{display:"flex",gap:8,alignItems:"center"}}>
              {(catalogue.length>0||produits.length>0) && (
                <Sel value="" onChange={e=>{if(e.target.value)ajouterLigneDepuisCatalogue(e.target.value);}} style={{fontSize:11}}>
                  <option value="">+ Depuis mon catalogue...</option>
                  {catalogue.length>0 && <optgroup label="Prestations">
                    {catalogue.map(s=><option key={"svc:"+s.id} value={"svc:"+s.id}>{s.nom} — {fmt(Number(s.prix_standard)||0)}</option>)}
                  </optgroup>}
                  {produits.length>0 && <optgroup label="Produits">
                    {produits.map(p=><option key={"prod:"+p.id} value={"prod:"+p.id}>{p.nom} — {fmt(Number(p.prix_vente)||0)}</option>)}
                  </optgroup>}
                </Sel>
              )}
              <Btn onClick={ajouterLigne} style={{fontSize:11,padding:"5px 12px"}}>+ Ligne vide</Btn>
            </div>
          </div>
          {catalogue.length===0 && produits.length===0 && <div style={{fontSize:10,color:C.muted,marginBottom:10}}>Aucune prestation ni produit dans votre catalogue pour l'instant — ajoutez-en dans "Services" ou "Produits" pour les retrouver ici a chaque devis, ou continuez avec des lignes libres.</div>}
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><TH>Description</TH><TH>Qté</TH><TH>{`PU HT (${deviseDevis})`}</TH><TH>TVA %</TH><TH>Total HT</TH><TH></TH></tr></thead>
            <tbody>{lignes.map((l,i)=><tr key={i}>
              <Td><Inp value={l.desc} onChange={e=>updateLigne(i,"desc",e.target.value)} placeholder="Description..." style={{fontSize:11}}/></Td>
              <Td><Inp value={l.qte} onChange={e=>updateLigne(i,"qte",Number(e.target.value))} style={{width:50,fontSize:11}}/></Td>
              <Td><Inp value={l.pu} onChange={e=>updateLigne(i,"pu",Number(e.target.value))} style={{width:80,fontSize:11}}/></Td>
              <Td><Sel value={l.tva} onChange={e=>updateLigne(i,"tva",Number(e.target.value))} style={{width:60,fontSize:10}}><option value={20}>20%</option><option value={10}>10%</option><option value={5.5}>5.5%</option><option value={0}>0%</option></Sel></Td>
              <Td style={{color:C.green,fontWeight:700}}>{fmt(l.qte*l.pu)}</Td>
              <Td><button onClick={()=>supprimerLigne(i)} style={{background:"transparent",border:"none",color:C.red,cursor:"pointer",fontSize:16}}>✕</button></Td>
            </tr>)}</tbody>
          </table>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginTop:12}}>
            <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Remise (%)</label><Inp value={form.remise} onChange={e=>setForm(f=>({...f,remise:Number(e.target.value)}))} placeholder="0"/></div>
            <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Validité (jours)</label><Inp value={form.validite} onChange={e=>setForm(f=>({...f,validite:e.target.value}))} placeholder="30"/></div>
          </div>
          <div style={{marginTop:8}}><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Note / conditions</label><Inp value={form.note} onChange={e=>setForm(f=>({...f,note:e.target.value}))} placeholder="Conditions de paiement, délais..."/></div>
        </Card>
        <div style={{display:"flex",gap:8}}>
          <Btn onClick={async()=>{const nd=await creerDevis("brouillon");if(nd){showToast(`✅ Devis ${nd.id} créé en brouillon`);resetForm();}}} style={{flex:1}}>✅ Créer le devis</Btn>
          <BtnGhost onClick={apercuPDF} style={{flex:1}}>👁 Aperçu PDF</BtnGhost>
          <BtnGhost onClick={creerEtEnvoyer} style={{flex:1}}>📤 Créer & Envoyer</BtnGhost>
        </div>
      </div>
      {/* Récap */}
      <div style={{display:"flex",flexDirection:"column",gap:10}}>
        <Card style={{background:`${C.gold}08`,borderColor:`${C.gold}33`}}>
          <STitle>💰 Récapitulatif</STitle>
          {[["Sous-total HT",fmt(totalHT),C.text],["TVA",fmt(totalTVA),C.orange],form.remise>0?["Remise "+form.remise+"%","-"+fmt(totalRemise),C.red]:null,["TOTAL TTC",fmt(totalTTC),C.gold]].filter(Boolean).map(([l,v,c],i)=><div key={i} style={{display:"flex",justifyContent:"space-between",padding:"6px 0",borderBottom:`1px solid ${C.border}22`,fontSize:i===3?14:12,fontWeight:i===3?700:400}}><span style={{color:C.muted}}>{l}</span><span style={{color:c,fontWeight:i===3?700:400}}>{v}</span></div>)}
        </Card>
        <Card>
          <STitle>📁 Modèle utilisé</STitle>
          <div style={{display:"flex",flexDirection:"column",gap:5}}>
            {MODELES.map(m=><button key={m.id} onClick={()=>handleModele(m.id)} style={{background:modeleId===m.id?`${C.gold}15`:"transparent",border:`1px solid ${modeleId===m.id?C.gold:C.border}`,borderRadius:7,padding:"7px 10px",cursor:"pointer",fontSize:11,fontFamily:"inherit",color:modeleId===m.id?C.gold:C.muted,textAlign:"left",fontWeight:modeleId===m.id?700:400}}>{m.label}</button>)}
          </div>
        </Card>
        <Card style={{background:`${C.purple}11`,borderColor:`${C.purple}33`}}>
          <div style={{fontSize:10,color:C.purple,fontWeight:600,marginBottom:6}}>📱 Envoi par email / WhatsApp</div>
          <div style={{fontSize:11,color:C.text,lineHeight:1.6}}>Avec "Créer & Envoyer" (ou "Renvoyer le lien" plus tard), le client reçoit un lien vers ce devis par email et/ou WhatsApp selon les coordonnées renseignées. Il consulte et signe depuis cette page — la signature ne se fait pas dans WhatsApp lui-même.</div>
        </Card>
      </div>
    </div>}

    {/* ── MODÈLES ── */}
    {onglet==="modeles"&&<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(280px,1fr))",gap:12}}>
      {MODELES.map((m,i)=><Card key={i} style={{cursor:"pointer",borderColor:`${C.gold}22`}} onClick={()=>{handleModele(m.id);setOnglet("creer");}}>
        <div style={{fontSize:14,fontWeight:700,color:C.text,marginBottom:8}}>{m.label}</div>
        <div style={{fontSize:20,fontWeight:700,color:C.gold,marginBottom:8}}>{fmt(m.lignes.reduce((a,l)=>a+l.qte*l.pu,0))}<span style={{fontSize:11,color:C.muted}}> HT</span></div>
        <div style={{marginBottom:10}}>
          {m.lignes.map((l,j)=><div key={j} style={{display:"flex",justifyContent:"space-between",fontSize:11,padding:"3px 0",borderBottom:`1px solid ${C.border}22`}}><span style={{color:C.muted}}>{l.desc||"Ligne personnalisée"}</span><span style={{color:C.green}}>{fmt(l.qte*l.pu)}</span></div>)}
        </div>
        <Btn style={{width:"100%",fontSize:11}} onClick={()=>{handleModele(m.id);setOnglet("creer");}}>Utiliser ce modèle</Btn>
      </Card>)}
    </div>}

    {/* ── RELANCES IA ── */}
    {onglet==="relances"&&<div>
      <div style={{background:`${C.purple}11`,border:`1px solid ${C.purple}33`,borderRadius:12,padding:14,marginBottom:14}}>
        <div style={{fontSize:10,color:C.purple,fontWeight:600,marginBottom:6}}>🤖 Relances automatiques — Claude IA + Bot WhatsApp</div>
        <div style={{fontSize:12,color:C.text,lineHeight:1.7}}>Les relances sont envoyées automatiquement via le bot WhatsApp Xyra selon les règles ci-dessous. Vous pouvez personnaliser chaque message.</div>
      </div>
      {devis.filter(d=>d.statut==="envoyé"||d.statut==="vu").map((d,i)=><Card key={i} style={{marginBottom:10,borderColor:`${C.orange}33`}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
          <div><div style={{fontSize:13,fontWeight:700}}>{d.client}</div><div style={{fontSize:10,color:C.muted}}>{d.id} · {fmt(d.montant)} · Envoyé le {d.date}</div></div>
          <Pill color={C.orange}>{d.statut}</Pill>
        </div>
        <div style={{background:C.card2,borderRadius:8,padding:12,fontSize:11,color:C.text,lineHeight:1.7,marginBottom:10,fontStyle:"italic"}}>
          "Bonjour {d.client}, je me permets de vous relancer concernant notre devis {d.id} de {fmt(d.montant)} pour {d.service}. Avez-vous eu l'occasion de le consulter ? Je reste disponible pour tout ajustement."
        </div>
        <div style={{display:"flex",gap:8}}>
          <Btn onClick={()=>relancerDevis(d)} style={{fontSize:11}}>🔁 Relancer (email + WhatsApp)</Btn>
        </div>
      </Card>)}
      <Card>
        <STitle>⚙ Règles de relance automatique</STitle>
        {[["J+3 après envoi","Relance douce WhatsApp","Activée",C.green],["J+7 après envoi","Relance email + WhatsApp","Activée",C.green],["J+14 après envoi","Appel + message personnalisé","Activée",C.green],["J+21 après envoi","Devis marqué 'sans suite'","Activée",C.gold]].map(([t,a,s,c],i)=><div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 0",borderBottom:`1px solid ${C.border}22`,fontSize:12}}>
          <div><div style={{fontWeight:600}}>{t}</div><div style={{fontSize:10,color:C.muted}}>{a}</div></div>
          <Pill color={c}>{s}</Pill>
        </div>)}
      </Card>
    </div>}

    {/* ── STATS ── */}
    {onglet==="stats"&&<div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
        <Card>
          <STitle>📊 Devis par statut</STitle>
          {["brouillon","envoyé","vu","signé","payé","refusé"].map((s,i)=>{const n=devis.filter(d=>d.statut===s).length;const colors=[C.muted,C.blue,C.purple,C.green,C.teal,C.red];return <div key={s} style={{marginBottom:8}}><div style={{display:"flex",justifyContent:"space-between",fontSize:11,marginBottom:3}}><span style={{textTransform:"capitalize"}}>{s}</span><span style={{color:colors[i],fontWeight:700}}>{n}</span></div><SM val={n} max={devis.length} color={colors[i]}/></div>;})}
        </Card>
        <Card>
          <STitle>💰 Performance commerciale</STitle>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
            <KPI label="CA total devis" val={fmt(devis.reduce((a,d)=>a+d.montant,0))} color={C.gold}/>
            <KPI label="CA signé" val={fmt(devis.filter(d=>["signé","payé"].includes(d.statut)).reduce((a,d)=>a+d.montant,0))} color={C.green}/>
            <KPI label="Panier moyen" val={fmt(Math.round(devis.reduce((a,d)=>a+d.montant,0)/devis.length))} color={C.blue}/>
            <KPI label="Taux closing" val={Math.round(devis.filter(d=>["signé","payé"].includes(d.statut)).length/devis.length*100)+"%"} color={C.teal}/>
          </div>
        </Card>
      </div>
    </div>}
  </div>;
};
// ─── PAGE INVESTISSEMENT ──────────────────────────────────────

export default PageDevis;
