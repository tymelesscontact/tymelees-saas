"use client";
import { useState, useEffect, useRef } from "react";
import { C, Card, Btn, BtnGhost, Pill, Inp, Sel } from "../lib/ui";
import { CLIENTS, PARTENAIRES } from "../lib/seedData";

const PageChat=({plan,showToast,Chat,activeCompany})=>{
  const[espace,setEspace]=useState("equipe");
  const[convs,setConvs]=useState([]);
  const[loadingConvs,setLoadingConvs]=useState(true);
  const[selConv,setSelConv]=useState(null);
  const[contexte,setContexte]=useState(null);
  const[contexteOuvert,setContexteOuvert]=useState(true);
  const[showReception,setShowReception]=useState(false);
  const[recherche,setRecherche]=useState("");
  const[resultats,setResultats]=useState(null);
  const[rechercheEnCours,setRechercheEnCours]=useState(false);
  const[showGroupe,setShowGroupe]=useState(false);
  const[groupeForm,setGroupeForm]=useState({titre:"",participants:[{nom:"",tel:"",email:""}]});
  const[participants,setParticipants]=useState([]);
  const[articlesStock,setArticlesStock]=useState([]);
  const[receptionForm,setReceptionForm]=useState({article_id:"",quantite:"",numero_lot:"",date_peremption:""});
  const[msgInput,setMsgInput]=useState("");
  const[showNewConv,setShowNewConv]=useState(false);
  const[newConvForm,setNewConvForm]=useState({contact_nom:"",contact_type:"client",contact_tel:"",contact_email:"",premier_contact:true});
  const[suggestion,setSuggestion]=useState("");
  const[suggestionLoading,setSuggestionLoading]=useState(false);
  const[resume,setResume]=useState("");
  const[resumeLoading,setResumeLoading]=useState(false);
  const[swipingId,setSwipingId]=useState(null);
  const[dragX,setDragX]=useState(0);
  const dragStartX=useRef(0);
  const fileRef=useRef(null);
  const audioRef=useRef(null);
  const[recording,setRecording]=useState(false);
  const recoRef=useRef(null);
  const transcriptionRef=useRef("");
  const endRef=useRef();

  const espaces=[{id:"equipe",label:"👥 Équipe"},{id:"externe",label:"💬 Clients & Partenaires"},{id:"visio",label:"🎥 Visio Jitsi"}];

  const loadConvs=async()=>{
    try{
      const companyParam=activeCompany?.id?`&company_id=${activeCompany.id}`:'';
      const res=await fetch(`/api/chat?espace=${espace==="visio"?"externe":espace}`+companyParam);
      const data=await res.json();
      if(data.conversations){
        setConvs(data.conversations);
        const aOuvrir=sessionStorage.getItem("xyra_ouvrir_conv");
        if(aOuvrir){
          const trouvee=data.conversations.find(c=>c.id===aOuvrir);
          if(trouvee)setSelConv(trouvee);
          sessionStorage.removeItem("xyra_ouvrir_conv");
          sessionStorage.removeItem("xyra_ouvrir_conv_espace");
        }
      }
    }catch(e){console.error("Chat:",e);}
    setLoadingConvs(false);
  };
  useEffect(()=>{if(espace!=="visio"){setLoadingConvs(true);setSelConv(null);loadConvs();}},[espace,activeCompany]);
  useEffect(()=>{const i=setInterval(()=>{if(espace!=="visio")loadConvs();},15000);return()=>clearInterval(i);},[espace]);
  useEffect(()=>{if(selConv)setSelConv(c=>convs.find(x=>x.id===c.id)||null);},[convs]);
  useEffect(()=>{endRef.current?.scrollIntoView({behavior:"smooth"});},[selConv?.messages?.length]);
  useEffect(()=>{
    if(!selConv?.id){setContexte(null);return;}
    (async()=>{
      try{
        const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'contexte',conversation_id:selConv.id})});
        const d=await r.json();
        setContexte(d.success?d:null);
      }catch(e){setContexte(null);}
    })();
  },[selConv?.id]);
  useEffect(()=>{
    if(selConv?.est_groupe)chargerParticipants(selConv.id);
    else setParticipants([]);
  },[selConv?.id,selConv?.est_groupe]);

  // Vérifie l'inactivité 1h toutes les 5 minutes
  useEffect(()=>{
    const check=()=>{fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'verifier_inactivite'})}).catch(()=>{});};
    const i=setInterval(check,5*60*1000);
    return()=>clearInterval(i);
  },[]);

  const creerConversation=async()=>{
    if(!newConvForm.contact_nom)return showToast("⚠️ Nom du contact requis");
    try{
      const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'creer_conversation',espace,...newConvForm})});
      const data=await res.json();
      if(data.success){showToast(`✅ Conversation créée avec ${newConvForm.contact_nom}`+(newConvForm.premier_contact?" — message de bienvenue envoyé":""));setShowNewConv(false);setNewConvForm({contact_nom:"",contact_type:"client",contact_tel:"",contact_email:"",premier_contact:true});loadConvs();}
      else showToast("❌ "+(data.error||"Erreur"));
    }catch(e){showToast("❌ Erreur de connexion");}
  };

  const envoyerMsg=async()=>{
    if(!msgInput.trim()||!selConv)return;
    const texte=msgInput;setMsgInput("");setSuggestion("");
    try{
      const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'envoyer_message',conversation_id:selConv.id,contenu:texte,contact_tel:selConv.contact_tel,contact_email:selConv.contact_email})});
      const data=await res.json();
      if(data.success){
        loadConvs();
        if(data.echecTotal)showToast("⚠️ Message enregistre mais aucun canal (WhatsApp/email/SMS) n a pu joindre le contact");
      }
      else showToast("❌ "+(data.error||"Erreur"));
    }catch(e){showToast("❌ Erreur de connexion");}
  };

  const demanderSuggestion=async()=>{
    if(!selConv?.messages?.length)return showToast("⚠️ Aucun historique pour suggérer une réponse");
    setSuggestionLoading(true);
    try{
      const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'suggestion_reponse',conversation_id:selConv.id,derniers_messages:selConv.messages.slice(-8)})});
      const data=await res.json();
      if(data.success)setSuggestion(data.suggestion);
      else showToast("❌ "+(data.error||"Erreur"));
    }catch(e){showToast("❌ Erreur");}
    setSuggestionLoading(false);
  };

  const demanderResume=async()=>{
    if(!selConv?.messages?.length)return showToast("⚠️ Conversation vide");
    setResumeLoading(true);
    try{
      const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'resume_conversation',messages:selConv.messages})});
      const data=await res.json();
      if(data.success)setResume(data.resume);
      else showToast("❌ "+(data.error||"Erreur"));
    }catch(e){showToast("❌ Erreur");}
    setResumeLoading(false);
  };

  const ouvrirReception=async()=>{
    setShowReception(true);
    try{
      const r=await fetch('/api/stock');
      const d=await r.json();
      setArticlesStock(d.articles||[]);
    }catch(e){setArticlesStock([]);}
  };
  const validerReception=async()=>{
    if(!receptionForm.article_id||!receptionForm.quantite)return showToast("⚠️ Article et quantite necessaires");
    try{
      const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        action:'creer_action', type:'reception',
        contact_nom:selConv?.contact_nom,
        ...receptionForm, quantite:Number(receptionForm.quantite),
      })});
      const d=await r.json();
      if(d.success){
        showToast("✅ Reception enregistree en stock");
        setShowReception(false);
        setReceptionForm({article_id:"",quantite:"",numero_lot:"",date_peremption:""});
      }else showToast("❌ "+(d.error||"Erreur"));
    }catch(e){showToast("❌ Erreur de connexion");}
  };
  // Les fichiers sont dans un bucket prive : il faut un lien temporaire
  const FichierChat=({url,type,conversationId})=>{
    const[lien,setLien]=useState(null);
    useEffect(()=>{
      if(!url)return;
      // Ancien fichier hors du stockage prive du chat : son adresse s'ouvre telle quelle
      if(!String(url).includes('/chat-fichiers/')){setLien(url);return;}
      const chemin=String(url).split('/chat-fichiers/').pop()?.split('?')[0];
      if(!chemin){setLien(url);return;}
      (async()=>{
        try{
          const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'lien_fichier',chemin,conversation_id:conversationId})});
          const d=await r.json();
          setLien(d.url||null);
        }catch(e){setLien(null);}
      })();
    },[url]);
    if(!lien)return <div style={{fontSize:10,color:C.muted,marginBottom:4}}>Chargement du fichier...</div>;
    if(type==="image")return <img src={lien} alt="" style={{maxWidth:200,borderRadius:6,marginBottom:4,display:"block"}}/>;
    if(type==="fichier")return <a href={lien} target="_blank" rel="noopener noreferrer" style={{fontSize:11,color:C.gold,display:"block",marginBottom:4}}>Ouvrir le fichier ↗</a>;
    return <audio controls src={lien} style={{maxWidth:220,marginBottom:4}}/>;
  };

  const creerActionDepuis=async(type)=>{
    if(!selConv)return;
    showToast(`⏳ Création ${type}...`);
    try{
      const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'creer_action',type,conversation_id:selConv.id,contact_nom:selConv.contact_nom,contact_email:selConv.contact_email,contact_tel:selConv.contact_tel})});
      const data=await res.json();
      if(data.success)showToast(`✅ ${type==='deal'?'Deal':'Devis'} créé pour ${selConv.contact_nom}`);
      else showToast("❌ "+(data.error||"Erreur"));
    }catch(e){showToast("❌ Erreur");}
  };

  const supprimerConv=async(id)=>{
    try{
      await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'supprimer_conversation',id})});
      setConvs(cs=>cs.filter(c=>c.id!==id));
      if(selConv?.id===id)setSelConv(null);
      showToast("🗑 Conversation supprimée");
    }catch(e){showToast("❌ Erreur");}
  };

  // Fichiers : envoyes au serveur, qui verifie la conversation et les range dans le stockage prive
  const deposerFichierChat=async(fichier:Blob,nom:string)=>{
    if(!selConv)throw new Error("Aucune conversation ouverte");
    const f=new FormData();f.append("conversation_id",(selConv as {id:string}).id);f.append("fichier",fichier,nom);
    const r=await fetch('/api/chat',{method:'POST',body:f});
    const d=await r.json().catch(()=>({}));
    if(!r.ok||!d.fichier_url)throw new Error(d.error||"Envoi impossible");
    return d.fichier_url;
  };
  const handleFile=async(e)=>{
    const file=e.target.files?.[0];
    e.target.value="";
    if(!file||!selConv)return;
    showToast("⏳ Envoi du fichier...");
    try{
      const fichier_url=await deposerFichierChat(file,file.name);
      const type=file.type.startsWith("image/")?"image":file.type.startsWith("audio/")?"audio":"fichier";
      await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'envoyer_message',conversation_id:selConv.id,contenu:"📎 "+file.name,type,fichier_url})});
      loadConvs();showToast("✅ Fichier envoyé");
    }catch(err){showToast("❌ "+((err as Error)?.message||"Erreur d'envoi"));}
  };

  const startRecording=async()=>{
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      const recorder=new MediaRecorder(stream);
      const chunks=[];
      recorder.ondataavailable=ev=>chunks.push(ev.data);
      recorder.onstop=async()=>{
        const blob=new Blob(chunks,{type:"audio/webm"});
        if(!selConv)return;
        showToast("⏳ Envoi du message vocal...");
        try{
          const fichier_url=await deposerFichierChat(blob,`vocal_${Date.now()}.webm`);
          await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'envoyer_message',conversation_id:selConv.id,contenu:transcriptionRef.current?`🎤 ${transcriptionRef.current}`:"🎤 Message vocal",type:"audio",fichier_url})});
          loadConvs();showToast("✅ Message vocal envoyé");
        }catch(err){showToast("❌ "+((err as Error)?.message||"Erreur d'envoi"));}
        stream.getTracks().forEach(t=>t.stop());
      };
      // Le navigateur transcrit pendant que le micro enregistre — gratuit
      try{
        const Reco=window.SpeechRecognition||window.webkitSpeechRecognition;
        if(Reco){
          const reco=new Reco();
          reco.lang="fr-FR";reco.continuous=true;reco.interimResults=false;
          let texte="";
          reco.onresult=ev=>{
            for(let i=ev.resultIndex;i<ev.results.length;i++){
              if(ev.results[i].isFinal)texte+=ev.results[i][0].transcript+" ";
            }
            transcriptionRef.current=texte.trim();
          };
          reco.onerror=()=>{};
          reco.start();
          recoRef.current=reco;
        }
      }catch(e){/* la transcription est un bonus, jamais bloquante */}

      recorder.start();audioRef.current=recorder;setRecording(true);
    }catch(e){showToast("⚠️ Micro non accessible");}
  };
  const stopRecording=()=>{audioRef.current?.stop();try{recoRef.current?.stop();}catch(e){}setRecording(false);};
  const creerGroupe=async()=>{
    const valides=groupeForm.participants.filter(p=>p.nom.trim());
    if(!groupeForm.titre.trim())return showToast("⚠️ Donnez un nom au groupe");
    if(valides.length<2)return showToast("⚠️ Au moins deux participants");
    try{
      const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        action:'creer_groupe', titre:groupeForm.titre, participants:valides, espace,
        company_id:activeCompany?.id||null,
      })});
      const d=await r.json();
      if(d.success){
        showToast(`✅ Groupe cree avec ${d.participants} participants`);
        setShowGroupe(false);
        setGroupeForm({titre:"",participants:[{nom:"",tel:"",email:""}]});
        loadConvs();
      }else showToast("❌ "+(d.error||"Erreur"));
    }catch(e){showToast("❌ Erreur de connexion");}
  };
  const chargerParticipants=async(convId)=>{
    try{
      const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'participants',conversation_id:convId})});
      const d=await r.json();
      setParticipants(d.participants||[]);
    }catch(e){setParticipants([]);}
  };
  const lancerRecherche=async()=>{
    if(recherche.trim().length<2){setResultats(null);return;}
    setRechercheEnCours(true);
    try{
      const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'rechercher',terme:recherche})});
      const d=await r.json();
      setResultats(d.success?d.resultats:[]);
    }catch(e){setResultats([]);}
    setRechercheEnCours(false);
  };

  const catColor={nouveau_lead:C.orange,suivi:C.blue,vip:C.gold,cloture:C.muted};
  const catLabel={nouveau_lead:"🆕 Nouveau lead",suivi:"💬 Suivi",vip:"⭐ VIP",cloture:"✅ Clôturé"};

  // Swipe handlers pour la liste de conversations
  const onSwipeStart=(id,x)=>{setSwipingId(id);dragStartX.current=x;setDragX(0);};
  const onSwipeMove=(id,x)=>{if(swipingId!==id)return;setDragX(Math.max(-72,Math.min(0,x-dragStartX.current)));};
  const onSwipeEnd=(id)=>{if(dragX<-36){setDragX(-72);}else{setDragX(0);setSwipingId(null);}};

  return <div style={{padding:20}}>
    <div style={{fontSize:18,fontWeight:700,color:C.text,fontFamily:"Georgia,serif",marginBottom:4}}>💬 Chat</div>
    <div style={{fontSize:11,color:C.muted,marginBottom:16}}>Équipe interne · Clients & Partenaires · Visio Jitsi · IA quand tu es absent</div>
    <div style={{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap"}}>{espaces.map(e=><button key={e.id} onClick={()=>setEspace(e.id)} style={{background:espace===e.id?C.card:C.card2,color:espace===e.id?C.gold:C.muted,border:`1px solid ${espace===e.id?C.gold+"44":C.border}`,borderRadius:8,padding:"6px 14px",cursor:"pointer",fontFamily:"inherit",fontSize:12}}>{e.label}</button>)}</div>

    {/* ── VISIO ── */}
    {espace==="visio"&&<Card style={{height:460,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:16}}>
      <div style={{fontSize:48}}>🎥</div>
      <div style={{fontSize:14,fontWeight:700,color:C.text}}>Visioconférence Jitsi</div>
      <div style={{fontSize:11,color:C.muted}}>Crée une salle pour une réunion d'équipe ou avec un client/partenaire</div>
      <div style={{display:"flex",gap:10}}>
        <Btn onClick={()=>{const room=`xyra-${Date.now().toString(36)}`;window.open(`https://meet.jit.si/${room}`,"_blank");showToast("🎥 Salle Jitsi ouverte dans un nouvel onglet");}}>🎥 Nouvelle salle</Btn>
        <BtnGhost onClick={()=>{const room=`xyra-${Date.now().toString(36)}`;navigator.clipboard?.writeText(`https://meet.jit.si/${room}`);showToast("📋 Lien copié — partage-le pour inviter quelqu'un");}}>📋 Copier un lien à partager</BtnGhost>
      </div>
      {convs.length>0&&<div style={{marginTop:10,width:"100%",maxWidth:400}}>
        <div style={{fontSize:10,color:C.muted,marginBottom:6,textAlign:"center"}}>Ou rejoindre la salle dédiée d'une conversation existante</div>
        {convs.filter(c=>c.jitsi_room).slice(0,5).map(c=><div key={c.id} onClick={()=>window.open(`https://meet.jit.si/${c.jitsi_room}`,"_blank")} style={{background:C.card2,borderRadius:8,padding:"8px 12px",marginBottom:6,cursor:"pointer",display:"flex",justifyContent:"space-between",fontSize:11}}>
          <span>{c.contact_nom}</span><span style={{color:C.gold}}>Rejoindre →</span>
        </div>)}
      </div>}
    </Card>}

    {/* ── ÉQUIPE / EXTERNE ── */}
    {espace!=="visio"&&<div style={{marginBottom:12,display:"flex",gap:8,alignItems:"center"}}>
      <Inp value={recherche} onChange={e=>{setRecherche(e.target.value);if(!e.target.value)setResultats(null);}} onKeyDown={e=>e.key==="Enter"&&lancerRecherche()} placeholder="Rechercher dans toutes les conversations..."/>
      <Btn onClick={lancerRecherche} style={{fontSize:11,whiteSpace:"nowrap"}}>{rechercheEnCours?"...":"Rechercher"}</Btn>
      {resultats&&<BtnGhost onClick={()=>{setRecherche("");setResultats(null);}} style={{fontSize:11,whiteSpace:"nowrap"}}>Effacer</BtnGhost>}
    </div>}

    {resultats&&<Card style={{marginBottom:12,padding:0,overflow:"hidden",maxHeight:400,overflowY:"auto"}}>
      <div style={{padding:"10px 16px",borderBottom:`1px solid ${C.border}`,fontSize:11,color:C.muted}}>
        {resultats.length} resultat{resultats.length>1?"s":""} pour « {recherche} »
      </div>
      {resultats.length===0&&<div style={{padding:24,textAlign:"center",fontSize:12,color:C.muted}}>Aucun message trouve.</div>}
      {resultats.map(r=><div key={r.message_id} onClick={()=>{const c=convs.find(x=>x.id===r.conversation_id);if(c){setSelConv(c);setResultats(null);setRecherche("");}}}
        style={{padding:"10px 16px",borderBottom:`1px solid ${C.border}44`,cursor:"pointer"}}>
        <div style={{display:"flex",justifyContent:"space-between",marginBottom:3}}>
          <span style={{fontSize:12,fontWeight:600,color:C.text}}>{r.contact_nom}</span>
          <span style={{fontSize:10,color:C.muted}}>{r.created_at?new Date(r.created_at).toLocaleDateString("fr"):""}</span>
        </div>
        <div style={{fontSize:11,color:C.muted,lineHeight:1.5}}>
          <span style={{color:r.moi?C.gold:C.blue}}>{r.moi?"Moi":r.auteur} : </span>
          {String(r.contenu||"").slice(0,140)}{String(r.contenu||"").length>140?"...":""}
        </div>
      </div>)}
    </Card>}

    {espace!=="visio"&&<div style={{display:"grid",gridTemplateColumns:selConv?(contexteOuvert?"240px 1fr 260px":"260px 1fr"):"1fr",gap:12}}>
      <Card style={{padding:0,overflow:"hidden",height:520}}>
        <div style={{padding:"10px 14px",borderBottom:`1px solid ${C.border}`,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <span style={{fontSize:11,fontWeight:700,color:C.muted}}>{espace==="equipe"?"ÉQUIPE":"CLIENTS & PARTENAIRES"}</span>
          <button onClick={()=>setShowNewConv(s=>!s)} style={{background:"transparent",border:"none",color:C.gold,cursor:"pointer",fontSize:16}}>+</button>
          <button onClick={()=>setShowGroupe(s=>!s)} title="Nouveau groupe" style={{background:"transparent",border:"none",color:C.blue,cursor:"pointer",fontSize:15,padding:"0 4px"}}>⊕</button>
        </div>
        {showGroupe&&<div style={{padding:10,borderBottom:`1px solid ${C.border}`,background:C.card2}}>
          <div style={{fontSize:11,fontWeight:700,color:C.blue,marginBottom:8}}>Nouveau groupe</div>
          <Inp value={groupeForm.titre} onChange={e=>setGroupeForm(f=>({...f,titre:e.target.value}))} placeholder="Nom du groupe" style={{marginBottom:8}}/>
          {groupeForm.participants.map((p,i)=><div key={i} style={{display:"flex",gap:4,marginBottom:6}}>
            <Inp value={p.nom} onChange={e=>setGroupeForm(f=>{const l=[...f.participants];l[i]={...l[i],nom:e.target.value};return{...f,participants:l};})} placeholder="Nom" style={{fontSize:11}}/>
            <Inp value={p.tel} onChange={e=>setGroupeForm(f=>{const l=[...f.participants];l[i]={...l[i],tel:e.target.value};return{...f,participants:l};})} placeholder="Telephone" style={{fontSize:11}}/>
            {groupeForm.participants.length>1&&<button onClick={()=>setGroupeForm(f=>({...f,participants:f.participants.filter((_,j)=>j!==i)}))} style={{background:"transparent",border:"none",color:C.red,cursor:"pointer",fontSize:14}}>×</button>}
          </div>)}
          <BtnGhost onClick={()=>setGroupeForm(f=>({...f,participants:[...f.participants,{nom:"",tel:"",email:""}]}))} style={{fontSize:10,marginBottom:8,width:"100%"}}>+ Ajouter un participant</BtnGhost>
          <div style={{display:"flex",gap:6}}>
            <Btn onClick={creerGroupe} style={{fontSize:11,flex:1}}>Creer le groupe</Btn>
            <BtnGhost onClick={()=>setShowGroupe(false)} style={{fontSize:11}}>Annuler</BtnGhost>
          </div>
        </div>}
        {showNewConv&&<div style={{padding:10,borderBottom:`1px solid ${C.border}`,background:C.card2}}>
          <Inp value={newConvForm.contact_nom} onChange={e=>setNewConvForm(f=>({...f,contact_nom:e.target.value}))} placeholder="Nom du contact" style={{marginBottom:6,fontSize:11}}/>
          {espace==="externe"&&<Sel value={newConvForm.contact_type} onChange={e=>setNewConvForm(f=>({...f,contact_type:e.target.value}))} style={{width:"100%",marginBottom:6,fontSize:11}}>
            <option value="client">Client</option><option value="lead">Nouveau lead</option><option value="partenaire">Partenaire</option><option value="fournisseur">Fournisseur</option>
          </Sel>}
          <Inp value={newConvForm.contact_tel} onChange={e=>setNewConvForm(f=>({...f,contact_tel:e.target.value}))} placeholder="Téléphone WhatsApp" style={{marginBottom:6,fontSize:11}}/>
          <Inp value={newConvForm.contact_email} onChange={e=>setNewConvForm(f=>({...f,contact_email:e.target.value}))} placeholder="Email (optionnel)" style={{marginBottom:6,fontSize:11}}/>
          {(newConvForm.contact_type==="client"||newConvForm.contact_type==="lead")&&<label style={{display:"flex",alignItems:"center",gap:6,fontSize:10,color:C.muted,marginBottom:8,cursor:"pointer"}}><input type="checkbox" checked={newConvForm.premier_contact} onChange={e=>setNewConvForm(f=>({...f,premier_contact:e.target.checked}))}/>Envoyer le message de bienvenue automatique</label>}
          <div style={{display:"flex",gap:6}}><Btn onClick={creerConversation} style={{fontSize:10,padding:"5px 10px"}}>Créer</Btn><BtnGhost onClick={()=>setShowNewConv(false)} style={{fontSize:10,padding:"5px 10px"}}>Annuler</BtnGhost></div>
        </div>}
        <div style={{overflowY:"auto",height:"calc(100% - 44px)"}}>
          {loadingConvs&&<div style={{padding:14,fontSize:11,color:C.muted}}>Chargement...</div>}
          {!loadingConvs&&convs.length===0&&<div style={{padding:14,fontSize:11,color:C.muted,textAlign:"center"}}>Aucune conversation. Clique sur + pour commencer.</div>}
          {convs.map(c=><div key={c.id} style={{position:"relative",overflow:"hidden"}}>
            <div onClick={()=>supprimerConv(c.id)} style={{position:"absolute",top:0,right:0,bottom:0,width:72,background:C.red,display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",color:"#fff",fontSize:10,fontWeight:700}}>🗑 Suppr.</div>
            <div
              onClick={()=>{if(swipingId===c.id&&dragX!==0)return;setSelConv(c);if(c.id)fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'marquer_lu',conversation_id:c.id})}).then(loadConvs);}}
              onTouchStart={e=>onSwipeStart(c.id,e.touches[0].clientX)}
              onTouchMove={e=>onSwipeMove(c.id,e.touches[0].clientX)}
              onTouchEnd={()=>onSwipeEnd(c.id)}
              onMouseDown={e=>onSwipeStart(c.id,e.clientX)}
              onMouseMove={e=>{if(swipingId===c.id)onSwipeMove(c.id,e.clientX);}}
              onMouseUp={()=>onSwipeEnd(c.id)}
              onMouseLeave={()=>{if(swipingId===c.id)onSwipeEnd(c.id);}}
              style={{display:"flex",alignItems:"center",gap:8,padding:"10px 14px",cursor:"grab",background:selConv?.id===c.id?`${C.gold}0D`:C.card,borderBottom:`1px solid ${C.border}22`,transform:`translateX(${swipingId===c.id?dragX:0}px)`,transition:swipingId===c.id?"none":"transform .2s"}}>
              <div style={{width:30,height:30,borderRadius:"50%",background:`${C.blue}22`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontWeight:700,color:C.blue,flexShrink:0}}>{c.contact_nom?.[0]||"?"}</div>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontSize:11,fontWeight:c.nonLus>0?700:600,color:C.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{c.contact_nom}</div>
                <div style={{fontSize:9,color:C.muted,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{c.dernierMsg?.contenu||"Aucun message"}</div>
              </div>
              {c.nonLus>0&&<span style={{background:C.red,color:"#fff",borderRadius:20,padding:"0 5px",fontSize:9,fontWeight:700,flexShrink:0}}>{c.nonLus}</span>}
            </div>
          </div>)}
        </div>
      </Card>

      {selConv?<Card style={{padding:0,overflow:"hidden",height:520,display:"flex",flexDirection:"column"}}>
        <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,background:C.card2,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <div>
            <div style={{fontSize:13,fontWeight:700,color:C.text}}>{selConv.contact_nom}</div>
            <div style={{fontSize:10,color:C.muted,display:"flex",gap:6,alignItems:"center"}}>{selConv.contact_type||"équipe"}{selConv.categorie&&<Pill color={catColor[selConv.categorie]}>{catLabel[selConv.categorie]}</Pill>}</div>
          </div>
          <div style={{display:"flex",gap:6}}>
            <button onClick={()=>window.open(`https://meet.jit.si/${selConv.jitsi_room||"xyra-"+selConv.id}`,"_blank")} title="Lancer une visio" style={{background:"transparent",border:`1px solid ${C.border}`,borderRadius:6,padding:"4px 8px",cursor:"pointer",color:C.green,fontSize:12}}>🎥</button>
            <button onClick={demanderResume} title="Résumer la conversation" style={{background:"transparent",border:`1px solid ${C.border}`,borderRadius:6,padding:"4px 8px",cursor:"pointer",color:C.purple,fontSize:12}}>{resumeLoading?"⏳":"📝"}</button>
          </div>
        </div>
        {resume&&<div style={{background:`${C.purple}11`,borderBottom:`1px solid ${C.purple}33`,padding:10,fontSize:11,color:C.text,lineHeight:1.6}}>🤖 <b>Résumé :</b> {resume} <span onClick={()=>setResume("")} style={{cursor:"pointer",color:C.muted,marginLeft:6}}>✕</span></div>}
        <div style={{flex:1,overflowY:"auto",padding:16,display:"flex",flexDirection:"column",gap:10}}>
          {(selConv.messages||[]).map((m,i)=><div key={m.id||i} style={{display:"flex",gap:8,flexDirection:m.moi?"row-reverse":"row"}}>
            <div style={{width:26,height:26,borderRadius:"50%",background:m.moi?`${C.gold}22`:`${C.blue}22`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,fontWeight:700,color:m.moi?C.gold:C.blue,flexShrink:0}}>{m.moi?(m.type==="auto_ia"?"🤖":"C"):selConv.contact_nom?.[0]}</div>
            <div style={{maxWidth:"70%"}}>
              <div style={{background:m.moi?(m.type==="auto_ia"?`${C.purple}18`:`${C.gold}18`):C.card2,border:`1px solid ${m.moi?(m.type==="auto_ia"?C.purple+"33":C.gold+"33"):C.border}`,borderRadius:10,padding:"8px 12px"}}>
                {m.type==="image"&&m.fichier_url&&<FichierChat url={m.fichier_url} type="image" conversationId={selConv.id}/>}
                {m.type==="audio"&&m.fichier_url&&<FichierChat url={m.fichier_url} type="audio" conversationId={selConv.id}/>}
                {m.type==="fichier"&&m.fichier_url&&<FichierChat url={m.fichier_url} type="fichier" conversationId={selConv.id}/>}
                <div style={{fontSize:12,color:C.text,lineHeight:1.5}}>{m.contenu}</div>
              </div>
              <div style={{fontSize:9,color:C.muted,textAlign:m.moi?"right":"left",marginTop:2}}>{m.created_at?new Date(m.created_at).toLocaleString("fr",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):""}{m.type==="auto_ia"?" · réponse IA":""}</div>
            </div>
          </div>)}
          <div ref={endRef}/>
        </div>
        {suggestion&&<div style={{background:`${C.blue}11`,border:`1px solid ${C.blue}33`,borderRadius:8,padding:10,margin:"0 16px 10px",fontSize:11,color:C.text}}>
          <div style={{color:C.blue,fontWeight:700,marginBottom:4}}>💡 Suggestion Claude</div>
          {suggestion}
          <div style={{marginTop:8,display:"flex",gap:6}}><Btn onClick={()=>{setMsgInput(suggestion);setSuggestion("");}} style={{fontSize:10,padding:"4px 10px"}}>Utiliser</Btn><BtnGhost onClick={()=>setSuggestion("")} style={{fontSize:10,padding:"4px 10px"}}>Ignorer</BtnGhost></div>
        </div>}
        <div style={{padding:"8px 16px",borderTop:`1px solid ${C.border}`,display:"flex",gap:6,flexWrap:"wrap"}}>
          {espace==="externe"&&selConv?.contact_type!=="fournisseur"&&<>
            <BtnGhost onClick={()=>creerActionDepuis("deal")} style={{fontSize:9,padding:"3px 8px"}}>+ Deal</BtnGhost>
            <BtnGhost onClick={()=>creerActionDepuis("devis")} style={{fontSize:9,padding:"3px 8px"}}>+ Devis</BtnGhost>
          </>}
          {selConv?.contact_type==="fournisseur"&&<BtnGhost onClick={ouvrirReception} style={{fontSize:9,padding:"3px 8px",color:C.green,borderColor:`${C.green}44`}}>+ Reception stock</BtnGhost>}
          <BtnGhost onClick={demanderSuggestion} style={{fontSize:9,padding:"3px 8px",color:C.blue,borderColor:`${C.blue}44`}}>{suggestionLoading?"⏳":"💡 Suggestion IA"}</BtnGhost>
        </div>
        <div style={{padding:"10px 16px",borderTop:`1px solid ${C.border}`,display:"flex",gap:8,alignItems:"center"}}>
          <input ref={fileRef} type="file" accept="image/*,application/pdf" style={{display:"none"}} onChange={handleFile}/>
          <button onClick={()=>fileRef.current?.click()} title="Joindre une photo/fichier" style={{background:"transparent",border:"none",color:C.muted,cursor:"pointer",fontSize:16}}>📎</button>
          <button onClick={recording?stopRecording:startRecording} title="Message vocal" style={{background:recording?C.red:"transparent",border:"none",color:recording?"#fff":C.muted,cursor:"pointer",fontSize:16,borderRadius:"50%",width:28,height:28}}>🎤</button>
          <Inp value={msgInput} onChange={e=>setMsgInput(e.target.value)} placeholder="Écrire un message..." style={{flex:1}} onKeyDown={e=>{if(e.key==="Enter")envoyerMsg();}}/>
          <Btn onClick={envoyerMsg} style={{padding:"8px 14px",flexShrink:0}}>↗</Btn>
        </div>
      </Card>:<Card style={{height:520,display:"flex",alignItems:"center",justifyContent:"center"}}>
        <div style={{textAlign:"center",color:C.muted}}><div style={{fontSize:32,marginBottom:8}}>💬</div><div style={{fontSize:12}}>Sélectionne une conversation</div></div>
      </Card>}
      {selConv&&contexteOuvert&&<div style={{display:"flex",flexDirection:"column",gap:10}}>
        <Card style={{padding:14}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
            <div style={{fontSize:10,color:C.muted,letterSpacing:"0.08em"}}>LE CONTACT</div>
            <span onClick={()=>setContexteOuvert(false)} style={{fontSize:14,color:C.muted,cursor:"pointer"}}>×</span>
          </div>
          <div style={{fontSize:13,fontWeight:700,color:C.text}}>{selConv.contact_nom}</div>
          {selConv.contact_email&&<div style={{fontSize:10,color:C.muted,marginTop:3}}>{selConv.contact_email}</div>}
          {selConv.contact_tel&&<div style={{fontSize:10,color:C.muted}}>{selConv.contact_tel}</div>}
          {contexte?.employe&&<div style={{fontSize:10,color:C.blue,marginTop:6}}>Membre de l&apos;equipe</div>}
          {contexte?.partenaire&&<div style={{fontSize:10,color:C.gold,marginTop:6}}>Partenaire · {contexte.partenaire.commission}% de commission</div>}
        </Card>

        {contexte?.resume&&(Number(contexte.resume.ca_facture)>0||Number(contexte.resume.impaye)>0)&&<Card style={{padding:14}}>
          <div style={{fontSize:10,color:C.muted,letterSpacing:"0.08em",marginBottom:10}}>FINANCIER</div>
          {Number(contexte.resume.ca_facture)>0&&<div style={{display:"flex",justifyContent:"space-between",fontSize:11,marginBottom:6}}>
            <span style={{color:C.muted}}>Facture paye</span><span style={{color:C.green,fontWeight:700}}>{Number(contexte.resume.ca_facture).toLocaleString("fr")} €</span>
          </div>}
          {Number(contexte.resume.impaye)>0&&<div style={{display:"flex",justifyContent:"space-between",fontSize:11}}>
            <span style={{color:C.muted}}>Impaye</span><span style={{color:C.red,fontWeight:700}}>{Number(contexte.resume.impaye).toLocaleString("fr")} €</span>
          </div>}
        </Card>}

        {contexte?.devis?.length>0&&<Card style={{padding:14}}>
          <div style={{fontSize:10,color:C.muted,letterSpacing:"0.08em",marginBottom:10}}>DEVIS ({contexte.devis.length})</div>
          {contexte.devis.map((d)=><div key={d.id} style={{fontSize:11,padding:"6px 0",borderBottom:`1px solid ${C.border}44`}}>
            <div style={{display:"flex",justifyContent:"space-between"}}>
              <span style={{color:C.text}}>{d.reference||"—"}</span>
              <span style={{color:C.gold}}>{Number(d.montant||0).toLocaleString("fr")} €</span>
            </div>
            <div style={{fontSize:9,color:C.muted,marginTop:2}}>{d.statut}</div>
          </div>)}
        </Card>}

        {contexte?.factures?.length>0&&<Card style={{padding:14}}>
          <div style={{fontSize:10,color:C.muted,letterSpacing:"0.08em",marginBottom:10}}>FACTURES ({contexte.factures.length})</div>
          {contexte.factures.map((f)=><div key={f.id} style={{fontSize:11,padding:"6px 0",borderBottom:`1px solid ${C.border}44`}}>
            <div style={{display:"flex",justifyContent:"space-between"}}>
              <span style={{color:C.text}}>{f.numero||"—"}</span>
              <span style={{color:f.statut==="payée"?C.green:C.orange}}>{Number(f.montant_ttc||0).toLocaleString("fr")} €</span>
            </div>
            <div style={{fontSize:9,color:C.muted,marginTop:2}}>{f.statut}</div>
          </div>)}
        </Card>}

        {contexte?.commandes?.length>0&&<Card style={{padding:14}}>
          <div style={{fontSize:10,color:C.muted,letterSpacing:"0.08em",marginBottom:10}}>COMMANDES ({contexte.commandes.length})</div>
          {contexte.commandes.map((c)=><div key={c.id} style={{fontSize:11,padding:"6px 0",borderBottom:`1px solid ${C.border}44`}}>
            <div style={{display:"flex",justifyContent:"space-between"}}>
              <span style={{color:C.text}}>{c.reference||"—"}</span>
              <span style={{color:C.gold}}>{Number(c.montant_total||0).toLocaleString("fr")} €</span>
            </div>
            <div style={{fontSize:9,color:C.muted,marginTop:2}}>{c.statut}</div>
          </div>)}
        </Card>}

        {contexte?.deals?.length>0&&<Card style={{padding:14}}>
          <div style={{fontSize:10,color:C.muted,letterSpacing:"0.08em",marginBottom:10}}>DEALS ({contexte.deals.length})</div>
          {contexte.deals.map((d)=><div key={d.id} style={{fontSize:11,padding:"6px 0",borderBottom:`1px solid ${C.border}44`}}>
            <div style={{display:"flex",justifyContent:"space-between"}}>
              <span style={{color:C.text}}>{d.nom}</span>
              <span style={{color:C.gold}}>{Number(d.valeur||0).toLocaleString("fr")} €</span>
            </div>
            <div style={{fontSize:9,color:C.muted,marginTop:2}}>{d.etape}</div>
          </div>)}
        </Card>}

        {contexte&&!contexte.devis?.length&&!contexte.factures?.length&&!contexte.commandes?.length&&!contexte.deals?.length&&
          <Card style={{padding:20,textAlign:"center"}}>
            <div style={{fontSize:11,color:C.muted,lineHeight:1.6}}>Aucun historique commercial pour ce contact.</div>
          </Card>}
      </div>}
    </div>}
  {showReception&&<div onClick={()=>setShowReception(false)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,.7)",zIndex:9999,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
    <div onClick={e=>e.stopPropagation()} style={{width:"100%",maxWidth:440,background:C.card,border:`1px solid ${C.border}`,borderRadius:12,padding:22}}>
      <div style={{fontSize:15,fontWeight:700,marginBottom:4}}>Reception de marchandise</div>
      <div style={{fontSize:11,color:C.muted,marginBottom:18}}>Annoncee par {selConv?.contact_nom}</div>
      <div style={{display:"flex",flexDirection:"column",gap:12}}>
        <div>
          <label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Article</label>
          <Sel value={receptionForm.article_id} onChange={e=>setReceptionForm(f=>({...f,article_id:e.target.value}))}>
            <option value="">— Choisir —</option>
            {articlesStock.map(a=><option key={a.id} value={a.id}>{a.art} ({a.qte} {a.u})</option>)}
          </Sel>
        </div>
        <div>
          <label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Quantite recue</label>
          <Inp type="number" value={receptionForm.quantite} onChange={e=>setReceptionForm(f=>({...f,quantite:e.target.value}))}/>
        </div>
        <div>
          <label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>N° de lot (facultatif)</label>
          <Inp value={receptionForm.numero_lot} onChange={e=>setReceptionForm(f=>({...f,numero_lot:e.target.value}))}/>
        </div>
        <div>
          <label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Date de peremption (facultatif)</label>
          <Inp type="date" value={receptionForm.date_peremption} onChange={e=>setReceptionForm(f=>({...f,date_peremption:e.target.value}))}/>
        </div>
        <div style={{display:"flex",gap:8,marginTop:6}}>
          <Btn onClick={validerReception} style={{background:C.green}}>✅ Enregistrer</Btn>
          <BtnGhost onClick={()=>setShowReception(false)}>Annuler</BtnGhost>
        </div>
      </div>
    </div>
  </div>}
  </div>;
};

export const SwipeableNotif=({n,i,onOpen,onDelete,typeColor})=>{
  const[dragX,setDragX]=useState(0);
  const[dragging,setDragging]=useState(false);
  const startX=useRef(0);
  const DELETE_W=72;

  const onStart=(clientX)=>{startX.current=clientX;setDragging(true);};
  const onMove=(clientX)=>{
    if(!dragging)return;
    const delta=clientX-startX.current;
    setDragX(Math.max(-DELETE_W,Math.min(0,delta)));
  };
  const onEnd=()=>{
    setDragging(false);
    if(dragX<-DELETE_W/2)setDragX(-DELETE_W);else setDragX(0);
  };

  return <div style={{position:"relative",overflow:"hidden",borderRadius:10}}>
    <div onClick={()=>{onDelete();}} style={{position:"absolute",top:0,right:0,bottom:0,width:DELETE_W,background:C.red,display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",color:"#fff",fontSize:11,fontWeight:700}}>🗑 Suppr.</div>
    <div
      onClick={()=>{if(dragX===0)onOpen();}}
      onTouchStart={e=>onStart(e.touches[0].clientX)}
      onTouchMove={e=>onMove(e.touches[0].clientX)}
      onTouchEnd={onEnd}
      onMouseDown={e=>onStart(e.clientX)}
      onMouseMove={e=>{if(dragging)onMove(e.clientX);}}
      onMouseUp={onEnd}
      onMouseLeave={()=>{if(dragging)onEnd();}}
      style={{background:n.lu?C.card2:C.card,border:`1px solid ${n.lu?C.border:typeColor[n.type]||C.border}44`,borderRadius:10,padding:"12px 16px",cursor:"grab",display:"flex",gap:12,alignItems:"center",transform:`translateX(${dragX}px)`,transition:dragging?"none":"transform .2s",position:"relative",userSelect:"none"}}>
      <div style={{fontSize:22,flexShrink:0}}>{n.icon}</div>
      <div style={{flex:1}}>
        <div style={{fontSize:12,fontWeight:n.lu?400:700,color:C.text}}>{n.titre}</div>
        <div style={{fontSize:10,color:C.muted,marginTop:2}}>{n.heure}</div>
      </div>
      <div style={{display:"flex",gap:6,alignItems:"center"}}>
        {!n.lu&&<div style={{width:8,height:8,borderRadius:"50%",background:typeColor[n.type]||C.blue}}/>}
        <Pill color={typeColor[n.type]||C.blue}>{n.type}</Pill>
      </div>
    </div>
  </div>;
};


export default PageChat;
