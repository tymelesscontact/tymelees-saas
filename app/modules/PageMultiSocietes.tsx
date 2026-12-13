"use client";
import { useState, useEffect } from "react";
import { C, fmt, Card, CT, Btn, BtnGhost, TH, Td, STitle, Pill, Inp, Sel, DEVISES } from "../lib/ui";
import { PAYS, reglesPays, aIdentiteLegale } from "../lib/pays";

const CHAMPS_IDENTITE=["parent_id","pourcentage_detenu","forme_juridique","capital_social","adresse","code_postal","ville","immatriculation","rcs_ville","numero_tva","email","telephone","iban","date_cloture"];
const identiteDe=(c)=>Object.fromEntries(CHAMPS_IDENTITE.map(k=>[k,(k==="immatriculation"?(c?.immatriculation||c?.siret):c?.[k])??(k==="date_cloture"?"12-31":"")]).map(([k,v])=>[k,v===null?"":String(v)]));
const STATUT_ECH={fait:["✅ Fait","green"],en_retard:["⚠️ En retard","red"],bientot:["⏳ Dans moins de 30 jours","orange"],a_venir:["📅 À venir","muted"]};

const PageMultiSocietes=({plan,planReel,showToast,UpgradeWall})=>{
  const[onglet,setOnglet]=useState("consolidee");
  const[companies,setCompanies]=useState([]);
  const[consolidee,setConsolidee]=useState([]);
  const[totaux,setTotaux]=useState(null);
  const[transfers,setTransfers]=useState([]);
  const[loading,setLoading]=useState(true);
  const[devise,setDevise]=useState("EUR");
  const[showAddForm,setShowAddForm]=useState(false);
  const[showTransferForm,setShowTransferForm]=useState(false);
  const[newCompany,setNewCompany]=useState({nom:"",pays:"France",metier:"",devise:"EUR",couleur:"#C9A84C",siret:""});
  const[newTransfer,setNewTransfer]=useState({from_company_id:"",to_company_id:"",montant:"",devise:"EUR",libelle:"",nature:"tresorerie",echeance:"",transfert_origine_id:""});
  const[selectedCompany,setSelectedCompany]=useState(null);
  const[detail,setDetail]=useState(null);
  const[seuils,setSeuils]=useState({critique:2000,bas:5000});
  const[infoTaux,setInfoTaux]=useState(null);
  const[quota,setQuota]=useState(null);
  const[transfertEnCours,setTransfertEnCours]=useState(false);
  const[critere,setCritere]=useState("marge");
  const[intragroupe,setIntragroupe]=useState([]);
  const[showFactureForm,setShowFactureForm]=useState(false);
  const[newFacture,setNewFacture]=useState({emettrice_id:"",payeuse_id:"",montant_ht:"",taux_tva:"20",description:""});
  const[factureEnCours,setFactureEnCours]=useState("");
  const[membres,setMembres]=useState(null);
  const[droitsEdit,setDroitsEdit]=useState({});
  const[droitsEnCours,setDroitsEnCours]=useState("");
  const[identite,setIdentite]=useState(identiteDe(null));
  const[identiteEnCours,setIdentiteEnCours]=useState(false);
  const[comptesCourants,setComptesCourants]=useState(null);
  const[lea,setLea]=useState(null);
  const[leaEnCours,setLeaEnCours]=useState("");
  const[echeances,setEcheances]=useState(null);
  const[echEnCours,setEchEnCours]=useState("");

  const chargerMembres=async()=>{
    try{
      const res=await fetch('/api/multi-societes?action=membres');
      const d=await res.json();
      if(!res.ok){setMembres([]);showToast("❌ "+(d.error==="reserve_au_proprietaire_ou_admin"?"Réservé au propriétaire du compte":(d.error||"Erreur")));return;}
      setMembres(d.membres||[]);
      const brouillon={};
      for(const m of d.membres||[]){
        const roles=m.roles||{};
        const valeurs=Object.values(roles);
        const limite=valeurs.length>0&&!valeurs.includes("dirigeant");
        brouillon[m.user_id]={dirigeant:!limite,roles:limite?{...roles}:{}};
      }
      setDroitsEdit(brouillon);
    }catch{setMembres([]);}
  };

  const enregistrerDroits=async(userId)=>{
    const b=droitsEdit[userId];if(!b||droitsEnCours)return;
    setDroitsEnCours(userId);
    try{
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'droits_membre',user_id:userId,dirigeant:b.dirigeant,roles:b.roles})});
      const d=await res.json();
      if(d.success){showToast("✅ Droits enregistrés");chargerMembres();}
      else showToast("❌ "+(d.error||"Erreur"));
    }catch{showToast("❌ Erreur");}
    setDroitsEnCours("");
  };

  const load=async()=>{
    setLoading(true);
    try{
      const [listRes,consolRes,transfersRes,intraRes]=await Promise.all([
        fetch('/api/multi-societes?action=list'),
        fetch(`/api/multi-societes?action=consolidee&devise=${devise}`),
        fetch('/api/multi-societes?action=transfers'),
        fetch('/api/multi-societes?action=intragroupe'),
      ]);
      const [list,consol,trans,intra]=await Promise.all([listRes.json(),consolRes.json(),transfersRes.json(),intraRes.json()]);
      setIntragroupe(intra.factures||[]);
      setCompanies(list.companies||[]);
      setQuota(list.quota===undefined?null:list.quota);
      setConsolidee(consol.consolidee||[]);
      setTotaux(consol.totaux||null);
      setLea(consol.lea||null);
      if(consol.seuils)setSeuils(consol.seuils);
      setInfoTaux(consol.taux||null);
      setTransfers(trans.transfers||[]);
    }catch(e){console.error(e);}
    setLoading(false);
  };

  useEffect(()=>{load();},[devise]);

  // Reserve aux 3 forfaits Multi-Societes (pendant l'essai, planReel = le forfait choisi)
  const MULTI_PLANS=["multi_societes","multi_pro","multi_societes_pro","holding","owner"];
  if(!MULTI_PLANS.includes(plan)&&!MULTI_PLANS.includes(planReel))return <div style={{padding:20}}><UpgradeWall page="multi_societes" plan={planReel||plan}/></div>;
  const nbActives=companies.filter(c=>c.statut!=="archivée").length;
  const limiteAtteinte=typeof quota==="number"&&nbActives>=quota;
  const ouvrirAjout=()=>{
    if(limiteAtteinte)return showToast(`⚠️ Votre forfait permet ${quota} sociétés actives. Archivez-en une ou passez au forfait supérieur.`);
    setShowAddForm(true);
  };

  const ajouterSociete=async()=>{
    if(!newCompany.nom)return showToast("⚠️ Nom requis");
    try{
      const{createClient}=await import('@supabase/supabase-js');
      const sb=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
      const{data:{session}}=await sb.auth.getSession();
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${session?.access_token}`},body:JSON.stringify({action:'create_company',...newCompany})});
      const d=await res.json();
      if(d.success){showToast("✅ Société ajoutée");window.dispatchEvent(new Event("xyra:societes-maj"));setShowAddForm(false);setNewCompany({nom:"",pays:"France",metier:"",devise:"EUR",couleur:"#C9A84C",siret:""});load();}
      else showToast("❌ "+d.error);
    }catch(e){showToast("❌ Erreur");}
  };

  const supprimerSociete=async(id)=>{
    if(!confirm("Retirer cette société ?\n\nSi elle a déjà des données (factures, clients, transactions…), elle sera archivée : masquée du groupe, mais rien n'est effacé et vous pourrez la réactiver."))return;
    try{
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'delete_company',id})});
      const d=await res.json();
      if(d.success){showToast(d.archivee?"📦 Société archivée — ses données sont conservées":"✅ Société supprimée (elle était vide)");setSelectedCompany(null);window.dispatchEvent(new Event("xyra:societes-maj"));load();}
      else showToast("❌ "+(d.error||"Erreur"));
    }catch(e){showToast("❌ Erreur");}
  };

  const reactiverSociete=async(id)=>{
    try{
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'restore_company',id})});
      const d=await res.json();
      if(d.success){showToast("✅ Société réactivée");window.dispatchEvent(new Event("xyra:societes-maj"));load();}else showToast("❌ "+(d.error||"Erreur"));
    }catch(e){showToast("❌ Erreur");}
  };

  const ouvrirDetails=async(c)=>{
    setSelectedCompany(c);setDetail(null);setIdentite(identiteDe(c));
    try{
      const res=await fetch(`/api/multi-societes?action=detail&company_id=${c.id}`);
      const d=await res.json();
      setDetail(d.compteurs||{});
    }catch(e){setDetail({});}
  };

  const enregistrerIdentite=async()=>{
    if(!selectedCompany)return;
    setIdentiteEnCours(true);
    try{
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'update_identite',id:selectedCompany.id,...identite})});
      const d=await res.json();
      if(d.success){showToast("✅ Identité légale enregistrée — elle figurera sur les prochaines factures");setSelectedCompany(sc=>sc?Object.assign({},sc,identite):sc);load();}
      else showToast("❌ "+(d.error||"Erreur"));
    }catch{showToast("❌ Erreur");}
    setIdentiteEnCours(false);
  };

  // Lea propose, le dirigeant valide : l'avance n'est faite qu'au clic, et le serveur reverifie le solde
  const validerPropositionLea=async(p)=>{
    const cle=`${p.from_company_id}-${p.to_company_id}`;if(leaEnCours)return;
    if(!confirm(`Valider l'avance en compte courant de ${fmt(p.montant,p.devise)} de ${p.de} vers ${p.vers} (à rembourser avant le ${new Date(p.echeance).toLocaleDateString("fr")}) ?`))return;
    setLeaEnCours(cle);
    try{
      const d=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'intercompany_transfer',from_company_id:p.from_company_id,to_company_id:p.to_company_id,montant:p.montant,nature:'compte_courant',echeance:p.echeance,libelle:'Avance de trésorerie proposée par Léa'})}).then(r=>r.json());
      if(d.success){showToast(`✅ Avance faite — ${fmt(Number(d.montant_recu),d.devise_recue)} reçus par ${p.vers}`);load();if(comptesCourants!==null)chargerComptesCourants();}
      else showToast("❌ "+(d.error||"Erreur"));
    }catch{showToast("❌ Erreur");}
    setLeaEnCours("");
  };

  const chargerComptesCourants=async()=>{
    try{const d=await fetch('/api/multi-societes?action=comptes_courants').then(r=>r.json());setComptesCourants(d.avances||[]);}catch{setComptesCourants([]);}
  };
  const chargerEcheances=async()=>{
    try{const d=await fetch('/api/multi-societes?action=echeances').then(r=>r.json());setEcheances(d.societes||[]);}catch{setEcheances([]);}
  };
  const marquerEcheance=async(cid,e,fait)=>{
    const cle=`${cid}-${e.type}`;if(echEnCours)return;setEchEnCours(cle);
    try{
      const d=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'obligation',company_id:cid,type:e.type,exercice:e.exercice,fait})}).then(r=>r.json());
      if(d.success){showToast(fait?"✅ Échéance marquée comme faite":"↩️ Échéance remise à faire");chargerEcheances();}else showToast("❌ "+(d.error||"Erreur"));
    }catch{showToast("❌ Erreur");}
    setEchEnCours("");
  };
  // Remboursement d'une avance : l'emprunteur renvoie l'argent au preteur, montant pre-rempli si meme devise
  const preparerRemboursement=(a)=>{
    const dEmp=companies.find(c=>c.id===a.to_company_id)?.devise||"EUR";
    setNewTransfer({from_company_id:a.to_company_id,to_company_id:a.from_company_id,montant:dEmp===a.devise?String(a.reste):"",devise:dEmp,libelle:`Remboursement avance du ${new Date(a.created_at).toLocaleDateString("fr")}`,nature:"remboursement",echeance:"",transfert_origine_id:a.id});
    setShowTransferForm(true);window.scrollTo({top:0,behavior:"smooth"});
  };

  const effectuerTransfert=async()=>{
    if(!newTransfer.from_company_id||!newTransfer.to_company_id||!newTransfer.montant)return showToast("⚠️ Remplis tous les champs");
    if(newTransfer.from_company_id===newTransfer.to_company_id)return showToast("⚠️ Même société source et destination");
    if(transfertEnCours)return; // pas de double envoi (double-clic)
    setTransfertEnCours(true);
    try{
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'intercompany_transfer',...newTransfer})});
      const d=await res.json();
      if(d.success){showToast(`✅ Transfert effectué — ${fmt(Number(d.montant_recu),d.devise_recue)} reçus`);setShowTransferForm(false);setNewTransfer({from_company_id:"",to_company_id:"",montant:"",devise:"EUR",libelle:"",nature:"tresorerie",echeance:"",transfert_origine_id:""});load();if(comptesCourants!==null)chargerComptesCourants();}
      else showToast("❌ "+d.error);
    }catch(e){showToast("❌ Erreur");}
    setTransfertEnCours(false);
  };

  const creerFactureIntragroupe=async()=>{
    const f=newFacture;
    if(!f.emettrice_id||!f.payeuse_id||!f.montant_ht||!f.description.trim())return showToast("⚠️ Remplis tous les champs");
    if(f.emettrice_id===f.payeuse_id)return showToast("⚠️ Une société ne peut pas se facturer elle-même");
    if(factureEnCours)return;
    setFactureEnCours("creation");
    try{
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'facture_intragroupe',...f})});
      const d=await res.json();
      if(d.success){showToast(`✅ Facture ${d.facture.numero} créée — ${fmt(Number(d.montant_payeuse),d.devise_payeuse)} à payer`);setShowFactureForm(false);setNewFacture({emettrice_id:"",payeuse_id:"",montant_ht:"",taux_tva:"20",description:""});load();}
      else showToast("❌ "+(d.error||"Erreur"));
    }catch{showToast("❌ Erreur");}
    setFactureEnCours("");
  };

  const payerFactureIntragroupe=async(f)=>{
    if(factureEnCours)return;
    const payeuse=companies.find(c=>c.id===f.payeuse_id);
    if(!confirm(`Régler la facture ${f.numero} ?\n\nL'argent sort du Wallet de ${payeuse?.nom||"la société payeuse"} et entre dans celui de ${companies.find(c=>c.id===f.emettrice_id)?.nom||"la société émettrice"}.`))return;
    setFactureEnCours(f.id);
    try{
      const res=await fetch('/api/multi-societes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'payer_intragroupe',facture_id:f.id})});
      const d=await res.json();
      if(d.success){showToast(`✅ Facture ${f.numero} réglée — ${fmt(Number(d.montant_paye),d.devise_payee)} payés`);load();}
      else showToast("❌ "+(d.error||"Erreur"));
    }catch{showToast("❌ Erreur");}
    setFactureEnCours("");
  };

  const tabs=[
    {id:"consolidee",label:"📊 Vue consolidée"},
    {id:"societes",label:"🏢 Mes sociétés"},
    {id:"intercompany",label:"🔄 Transferts & factures groupe"},
    {id:"comparaison",label:"🏆 Comparaison"},
    {id:"alertes",label:"🔔 Alertes croisées"},
    {id:"droits",label:"🔐 Droits"},
    {id:"organigramme",label:"🏛️ Organigramme"},
    {id:"comptes",label:"💱 Comptes courants"},
    {id:"echeances",label:"📅 Échéances juridiques"},
  ];

  // Comparaison : sens = 1 si "plus grand = mieux", -1 si "plus petit = mieux"
  const CRITERES=[
    {id:"marge",label:"Marge (12 mois)",sens:1,val:c=>c.marge,aff:c=>fmt(c.marge,devise)},
    {id:"taux_marge",label:"Taux de marge",sens:1,val:c=>c.taux_marge,aff:c=>c.taux_marge===null?"—":c.taux_marge+" %"},
    {id:"ca",label:"CA (12 mois)",sens:1,val:c=>c.ca,aff:c=>fmt(c.ca,devise)},
    {id:"delai",label:"Délai de paiement client",sens:-1,val:c=>c.delai_paiement_jours,aff:c=>c.delai_paiement_jours===null?"—":c.delai_paiement_jours+" j"},
    {id:"retards",label:"Factures en retard",sens:-1,val:c=>c.retards_montant,aff:c=>c.retards_nb?`${c.retards_nb} · ${fmt(c.retards_montant,devise)}`:"0"},
    {id:"equipe",label:"Coût d'équipe / mois",sens:-1,val:c=>c.equipe,aff:c=>fmt(c.equipe,devise)},
    {id:"solde",label:"Trésorerie",sens:1,val:c=>c.solde,aff:c=>fmt(c.solde,devise)},
  ];
  const critereActif=CRITERES.find(k=>k.id===critere)||CRITERES[0];
  // Les societes sans donnee pour ce critere (ex. aucun paiement mesure) passent en fin de classement
  const classement=[...consolidee].sort((a,b)=>{const va=critereActif.val(a),vb=critereActif.val(b);if(va===null||va===undefined)return 1;if(vb===null||vb===undefined)return -1;return critereActif.sens*(vb-va);});
  const avecValeur=classement.filter(c=>critereActif.val(c)!==null&&critereActif.val(c)!==undefined);

  const scoreColor=(solde)=>solde>=seuils.bas?C.green:solde>=seuils.critique?C.gold:C.red;

  return <div style={{padding:20}}>
    {/* HEADER */}
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
      <div>
        <div style={{fontSize:18,fontWeight:700,color:C.text,fontFamily:"Georgia,serif"}}>🏢 Multi-Sociétés</div>
        <div style={{fontSize:11,color:C.muted}}>Vue consolidée · Gestion multi-entités · Transferts · Alertes croisées</div>
        {!loading&&<div style={{fontSize:10,color:limiteAtteinte?C.orange:C.muted,marginTop:2}}>🏢 {nbActives} société{nbActives>1?"s":""} active{nbActives>1?"s":""}{typeof quota==="number"?` sur ${quota} incluses dans votre forfait`:" · nombre illimité"}</div>}
        {infoTaux&&<div style={{fontSize:10,color:C.muted,marginTop:2}}>{infoTaux.source==="jour"?"💱 Taux de change du jour"+(infoTaux.date?" ("+new Date(infoTaux.date).toLocaleDateString("fr")+")":""):"💱 Taux de change de secours (service du jour indisponible)"}</div>}
      </div>
      <div style={{display:"flex",gap:8}}>
        <Sel value={devise} onChange={e=>setDevise(e.target.value)}>{DEVISES.map(d=><option key={d.code} value={d.code}>{d.flag} {d.code}</option>)}</Sel>
        <Btn onClick={ouvrirAjout} style={{fontSize:11}}>+ Ajouter une autre société</Btn>
      </div>
    </div>

    {/* DÉTAILS D'UNE SOCIÉTÉ */}
    {selectedCompany&&<Card style={{marginBottom:14,borderColor:`${selectedCompany.couleur||C.gold}55`}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
        <STitle>🏢 {selectedCompany.nom}</STitle>
        <BtnGhost onClick={()=>setSelectedCompany(null)} style={{fontSize:10}}>✕ Fermer</BtnGhost>
      </div>
      <div style={{fontSize:11,color:C.muted,marginBottom:10}}>{[selectedCompany.metier,selectedCompany.pays,selectedCompany.devise,selectedCompany.siret?"SIRET "+selectedCompany.siret:null].filter(Boolean).join(" · ")} · créée le {new Date(selectedCompany.created_at).toLocaleDateString("fr")}{selectedCompany.statut==="archivée"?" · 📦 archivée":""}</div>
      {(()=>{const k=consolidee.find(x=>x.id===selectedCompany.id);return k?<div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:8,marginBottom:10}}>
        <CT><div style={{fontSize:9,color:C.muted}}>CA 12 MOIS</div><div style={{fontSize:15,fontWeight:700,color:C.green}}>{fmt(k.ca_local,k.devise||"EUR")}</div></CT>
        <CT><div style={{fontSize:9,color:C.muted}}>CHARGES / MOIS</div><div style={{fontSize:15,fontWeight:700,color:C.red}}>{fmt(k.charges_local,k.devise||"EUR")}</div></CT>
        <CT><div style={{fontSize:9,color:C.muted}}>TRÉSORERIE</div><div style={{fontSize:15,fontWeight:700,color:scoreColor(k.solde)}}>{fmt(k.solde_local,k.devise||"EUR")}</div></CT>
      </div>:null;})()}
      {!detail?<div style={{fontSize:11,color:C.muted}}>⏳ Chargement...</div>:
      <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:8,marginBottom:10}}>
        {[["Factures",detail.factures],["Clients",detail.clients],["Deals",detail.deals],["Transactions",detail.transactions],["Charges",detail.charges]].map(([l,v])=><CT key={l} style={{textAlign:"center",padding:"8px 4px"}}><div style={{fontSize:9,color:C.muted}}>{l}</div><div style={{fontSize:15,fontWeight:700}}>{v??0}</div></CT>)}
      </div>}
      <div style={{fontSize:11,color:C.muted}}>Transferts : {transfers.filter(t=>t.from_company_id===selectedCompany.id||t.to_company_id===selectedCompany.id).length} · Pour travailler dans cette société, sélectionnez-la dans le sélecteur de société en haut de Xyra.</div>
      {(()=>{const r=reglesPays(selectedCompany.pays);const complete=aIdentiteLegale(selectedCompany);
        const champ=(k,label,ph)=><div key={k}><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>{label}</label><Inp value={identite[k]||""} onChange={(e)=>setIdentite(x=>({...x,[k]:e.target.value}))} placeholder={ph||""}/></div>;
        return <div style={{marginTop:14,paddingTop:12,borderTop:`1px solid ${C.border}`}}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
            <div style={{fontSize:12,fontWeight:700}}>🧾 Identité légale ({r.nom})</div>
            {complete?<Pill color={C.green}>Renseignée</Pill>:<Pill color={C.orange}>À compléter</Pill>}
          </div>
          <div style={{fontSize:10,color:C.muted,marginBottom:10}}>{complete?"Ces informations figurent sur les factures de cette société (les factures déjà émises ne changent pas).":"Tant qu'elle n'est pas renseignée, les factures de cette société portent l'identité de votre compte si elle est dans le même pays, sinon seulement son nom. Renseignez au moins l'adresse ou le numéro "+r.libelleImmatriculation+"."}</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:10}}>
            <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Société mère</label>
              <Sel value={identite.parent_id||""} onChange={(e)=>setIdentite(x=>({...x,parent_id:e.target.value}))}>
                <option value="">— Aucune (tête de groupe)</option>
                {companies.filter(c=>c.id!==selectedCompany.id).map(c=><option key={c.id} value={c.id}>{c.nom}</option>)}
              </Sel>
            </div>
            {champ("pourcentage_detenu","Part détenue par la mère (%)","100")}
            {champ("forme_juridique","Forme juridique",r.code==="FR"?"SAS, SARL…":"SARL, SA…")}
            {champ("capital_social",`Capital social (${selectedCompany.devise||r.devise})`,"1000")}
            {champ("adresse","Adresse","")}
            {champ("code_postal","Code postal","")}
            {champ("ville","Ville","")}
            {champ("immatriculation",r.libelleImmatriculation,"")}
            {r.libelleRegistre?champ("rcs_ville",`Ville du ${r.libelleRegistre}`,""):null}
            {champ("numero_tva",r.libelleNumeroTva,"")}
            {champ("email","Email de facturation","")}
            {champ("telephone","Téléphone","")}
            {champ("iban","IBAN / RIB","")}
            {champ("date_cloture","Clôture de l'exercice (MM-JJ)","12-31")}
          </div>
          <Btn onClick={enregistrerIdentite} disabled={identiteEnCours} style={{fontSize:11}}>{identiteEnCours?"⏳ Enregistrement...":"💾 Enregistrer l'identité légale"}</Btn>
        </div>;})()}
    </Card>}

    {/* FORM AJOUT SOCIÉTÉ */}
    {showAddForm&&<Card style={{marginBottom:14,borderColor:`${C.gold}44`}}>
      <STitle>+ Nouvelle société</STitle>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:10}}>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Nom *</label><Inp value={newCompany.nom} onChange={e=>setNewCompany(c=>({...c,nom:e.target.value}))} placeholder="Ex: Tymeless CI"/></div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Pays</label>
          <Sel value={PAYS.some(p=>p.code!=="AUTRE"&&p.nom===newCompany.pays)?newCompany.pays:"Autre pays"} onChange={e=>{const p=PAYS.find(x=>x.nom===e.target.value);setNewCompany(c=>({...c,pays:p&&p.code!=="AUTRE"?p.nom:"",devise:p&&p.code!=="AUTRE"?p.devise:c.devise}));}}>
            {PAYS.map(p=><option key={p.code} value={p.nom}>{p.nom}</option>)}
          </Sel>
          {!PAYS.some(p=>p.code!=="AUTRE"&&p.nom===newCompany.pays)&&<Inp value={newCompany.pays} onChange={e=>setNewCompany(c=>({...c,pays:e.target.value}))} placeholder="Nom du pays" style={{marginTop:6}}/>}
        </div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Métier</label><Inp value={newCompany.metier} onChange={e=>setNewCompany(c=>({...c,metier:e.target.value}))} placeholder="Nettoyage"/></div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>{reglesPays(newCompany.pays).libelleImmatriculation}</label><Inp value={newCompany.siret} onChange={e=>setNewCompany(c=>({...c,siret:e.target.value}))} placeholder="123 456 789 00012"/></div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Devise</label>
          <Sel value={newCompany.devise} onChange={e=>setNewCompany(c=>({...c,devise:e.target.value}))}>
            {DEVISES.map(d=><option key={d.code} value={d.code}>{d.flag} {d.code}</option>)}
          </Sel>
        </div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Couleur</label><input type="color" value={newCompany.couleur} onChange={e=>setNewCompany(c=>({...c,couleur:e.target.value}))} style={{width:"100%",height:38,border:`1px solid ${C.border}`,borderRadius:6,background:"transparent",cursor:"pointer"}}/></div>
      </div>
      <div style={{display:"flex",gap:8}}>
        <Btn onClick={ajouterSociete}>✅ Créer la société</Btn>
        <BtnGhost onClick={()=>setShowAddForm(false)}>Annuler</BtnGhost>
      </div>
    </Card>}

    {/* FORM TRANSFERT */}
    {showTransferForm&&<Card style={{marginBottom:14,borderColor:`${C.blue}44`}}>
      <STitle>🔄 Nouveau transfert inter-sociétés</STitle>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:10}}>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Société source *</label>
          <Sel value={newTransfer.from_company_id} onChange={e=>setNewTransfer(t=>({...t,from_company_id:e.target.value}))}>
            <option value="">Sélectionner...</option>
            {companies.filter(c=>c.statut!=="archivée").map(c=><option key={c.id} value={c.id}>{c.nom} ({c.devise||"EUR"})</option>)}
          </Sel>
        </div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Société destination *</label>
          <Sel value={newTransfer.to_company_id} onChange={e=>setNewTransfer(t=>({...t,to_company_id:e.target.value}))}>
            <option value="">Sélectionner...</option>
            {companies.filter(c=>c.statut!=="archivée").map(c=><option key={c.id} value={c.id}>{c.nom} ({c.devise||"EUR"})</option>)}
          </Sel>
        </div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Montant *</label><Inp type="number" value={newTransfer.montant} onChange={e=>setNewTransfer(t=>({...t,montant:e.target.value}))} placeholder="0"/></div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Devise</label>
          <Sel value={companies.find(c=>c.id===newTransfer.from_company_id)?.devise||"EUR"} disabled onChange={()=>{}}>
            {DEVISES.map(d=><option key={d.code} value={d.code}>{d.flag} {d.code} (devise de la société source)</option>)}
          </Sel>
        </div>
        <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Nature</label>
          <Sel value={newTransfer.nature} onChange={e=>setNewTransfer(t=>({...t,nature:e.target.value,transfert_origine_id:e.target.value==="remboursement"?t.transfert_origine_id:""}))} disabled={newTransfer.nature==="remboursement"}>
            <option value="tresorerie">Transfert de trésorerie</option>
            <option value="compte_courant">Avance en compte courant (à rembourser)</option>
            {newTransfer.nature==="remboursement"&&<option value="remboursement">{"Remboursement d'une avance"}</option>}
          </Sel>
        </div>
        {newTransfer.nature==="compte_courant"&&<div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Échéance de remboursement</label><Inp type="date" value={newTransfer.echeance} onChange={e=>setNewTransfer(t=>({...t,echeance:e.target.value}))}/></div>}
        <div style={{gridColumn:"1/-1"}}><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Libellé</label><Inp value={newTransfer.libelle} onChange={e=>setNewTransfer(t=>({...t,libelle:e.target.value}))} placeholder="Ex: Avance de trésorerie"/></div>
      </div>
      <div style={{display:"flex",gap:8}}>
        <Btn onClick={effectuerTransfert} style={{background:C.blue,opacity:transfertEnCours?0.6:1}}>{transfertEnCours?"⏳ Transfert en cours…":"✅ Effectuer le transfert"}</Btn>
        <BtnGhost onClick={()=>setShowTransferForm(false)}>Annuler</BtnGhost>
      </div>
    </Card>}

    {/* KPIs CONSOLIDÉS */}
    {totaux&&<div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:14}}>
      <CT><div style={{fontSize:9,color:C.muted,marginBottom:4}}>SOCIÉTÉS</div><div style={{fontSize:24,fontWeight:700,color:C.gold}}>{companies.length}</div></CT>
      <CT><div style={{fontSize:9,color:C.muted,marginBottom:4}}>CA CONSOLIDÉ (12 DERNIERS MOIS)</div><div style={{fontSize:18,fontWeight:700,color:C.green}}>{fmt(totaux.ca,devise)}</div>{totaux.ca_intragroupe>0&&<div style={{fontSize:9,color:C.muted,marginTop:2}}>{`hors ${fmt(totaux.ca_intragroupe,devise)} facturés entre sociétés du groupe`}</div>}</CT>
      <CT><div style={{fontSize:9,color:C.muted,marginBottom:4}}>CHARGES FIXES / MOIS</div><div style={{fontSize:18,fontWeight:700,color:C.red}}>{fmt(totaux.charges,devise)}</div></CT>
      <CT style={{borderColor:`${totaux.solde>0?C.green:C.red}44`}}><div style={{fontSize:9,color:C.muted,marginBottom:4}}>TRÉSORERIE CONSOLIDÉE (WALLET)</div><div style={{fontSize:18,fontWeight:700,color:totaux.solde>0?C.green:C.red}}>{fmt(totaux.solde,devise)}</div></CT>
    </div>}

    {/* TABS */}
    <div style={{marginBottom:14,display:"flex",gap:4,background:C.card2,borderRadius:8,padding:4,flexWrap:"wrap"}}>
      {tabs.map(t=><button key={t.id} onClick={()=>{setOnglet(t.id);if(t.id==="droits"&&membres===null)chargerMembres();if(t.id==="comptes")chargerComptesCourants();if(t.id==="echeances")chargerEcheances();}} style={{background:onglet===t.id?C.card:"transparent",color:onglet===t.id?C.gold:C.muted,border:onglet===t.id?`1px solid ${C.border}`:"1px solid transparent",borderRadius:6,padding:"5px 10px",cursor:"pointer",fontSize:11,fontFamily:"inherit",fontWeight:onglet===t.id?600:400,whiteSpace:"nowrap"}}>{t.label}</button>)}
    </div>

    {loading&&<div style={{fontSize:11,color:C.muted}}>⏳ Chargement...</div>}

    {/* ── VUE CONSOLIDÉE ── */}
    {!loading&&onglet==="consolidee"&&lea&&lea.analyse?.length>0&&<Card style={{marginBottom:14,borderColor:`${C.purple}55`}}>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:8}}>
        <div style={{width:34,height:34,borderRadius:"50%",background:`${C.purple}22`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:18}}>👩‍💼</div>
        <div><div style={{fontSize:13,fontWeight:700}}>Léa, directrice financière du groupe</div><div style={{fontSize:10,color:C.muted}}>{"Prévision à 30 jours : trésorerie + factures à encaisser − charges fixes − équipe. Rien n'est fait sans votre validation."}</div></div>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(220px,1fr))",gap:8,marginBottom:lea.propositions?.length?12:0}}>
        {lea.analyse.map(a=>{const col=a.etat==="tendu"?C.red:a.etat==="a_surveiller"?C.orange:C.green;return <CT key={a.id} style={{borderLeft:`3px solid ${col}`}}>
          <div style={{fontSize:11,fontWeight:700}}>{a.nom}</div>
          <div style={{fontSize:15,fontWeight:700,color:col}}>{fmt(a.prevision,a.devise)}</div>
          <div style={{fontSize:9,color:C.muted}}>{a.etat==="tendu"?"⚠️ Sous le seuil critique dans 30 jours":a.etat==="a_surveiller"?"À surveiller : sous le seuil de confort":"✅ Confortable"}</div>
        </CT>;})}
      </div>
      {lea.propositions?.length>0?<div>
        <div style={{fontSize:12,fontWeight:700,marginBottom:6}}>{"Mes propositions"}</div>
        {lea.propositions.map(p=>{const cle=`${p.from_company_id}-${p.to_company_id}`;return <div key={cle} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 12px",marginBottom:6,background:`${C.purple}0d`,border:`1px solid ${C.purple}33`,borderRadius:8}}>
          <div style={{flex:1,fontSize:11,lineHeight:1.6}}>
            <div style={{fontWeight:700,fontSize:12}}>{`Avance de ${fmt(p.montant,p.devise)} de ${p.de} vers ${p.vers}`}{p.devise!==p.devise_recue?` (≈ ${fmt(p.montant_recu,p.devise_recue)} reçus)`:""}</div>
            <div style={{color:C.muted}}>{`${p.raison} En compte courant, à rembourser avant le ${new Date(p.echeance).toLocaleDateString("fr")}.`}</div>
          </div>
          <Btn onClick={()=>validerPropositionLea(p)} style={{fontSize:11,opacity:leaEnCours===cle?0.6:1}}>{leaEnCours===cle?"⏳":"✅ Valider"}</Btn>
        </div>;})}
      </div>:lea.analyse.some(a=>a.etat==="tendu")?<div style={{fontSize:11,color:C.orange}}>{"Une société sera tendue, mais aucune autre n'a assez de marge pour l'aider sans passer elle-même sous son seuil de confort."}</div>:<div style={{fontSize:11,color:C.green}}>{"Aucune avance nécessaire : toutes les sociétés restent au-dessus du seuil critique sur 30 jours."}</div>}
    </Card>}
    {!loading&&onglet==="consolidee"&&<div>
      {consolidee.length===0?<Card style={{textAlign:"center",padding:30}}>
        <div style={{fontSize:32,marginBottom:8}}>🏢</div>
        <div style={{fontSize:13,fontWeight:700,marginBottom:6}}>Aucune société encore</div>
        <div style={{fontSize:11,color:C.muted,marginBottom:14}}>Ajoutez votre première société pour voir la vue consolidée.</div>
        <Btn onClick={ouvrirAjout}>+ Ajouter une autre société</Btn>
      </Card>:<div>
        {/* Graphique comparatif */}
        <Card style={{marginBottom:12}}>
          <STitle>📊 Comparaison CA par société</STitle>
          <div style={{display:"flex",alignItems:"flex-end",gap:8,height:120,padding:"10px 0"}}>
            {consolidee.map((c,i)=>{
              const maxCA=Math.max(...consolidee.map(x=>x.ca),1);
              const h=Math.max(8,Math.round((c.ca/maxCA)*100));
              return <div key={i} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:4}}>
                <div style={{fontSize:9,color:C.muted}}>{fmt(c.ca)}</div>
                <div style={{width:"100%",height:h+"%",background:c.couleur||C.gold,borderRadius:"4px 4px 0 0",minHeight:8,opacity:0.8}}/>
                <div style={{fontSize:9,color:C.muted,textAlign:"center",lineHeight:1.2}}>{c.nom}</div>
              </div>;
            })}
          </div>
        </Card>
        {/* Cards par société */}
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(280px,1fr))",gap:12}}>
          {consolidee.map((c,i)=><Card key={i} style={{borderColor:`${c.couleur||C.gold}44`}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
              <div>
                <div style={{fontSize:14,fontWeight:700,color:c.couleur||C.gold}}>{c.nom}</div>
                <div style={{fontSize:11,color:C.muted}}>{c.metier} · {c.pays} · {c.devise}</div>
              </div>
              <div style={{display:"flex",gap:6}}>
                <BtnGhost onClick={()=>ouvrirDetails(c)} style={{fontSize:10,padding:"4px 8px"}}>Détails</BtnGhost>
                <BtnGhost onClick={()=>supprimerSociete(c.id)} style={{fontSize:10,padding:"4px 8px",color:C.red,borderColor:`${C.red}44`}}>✕</BtnGhost>
              </div>
            </div>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:6}}>
              <CT style={{textAlign:"center",padding:"8px 4px"}}><div style={{fontSize:8,color:C.muted}}>CA 12 MOIS</div><div style={{fontSize:13,fontWeight:700,color:C.green}}>{fmt(c.ca,devise)}</div></CT>
              <CT style={{textAlign:"center",padding:"8px 4px"}}><div style={{fontSize:8,color:C.muted}}>CHARGES / MOIS</div><div style={{fontSize:13,fontWeight:700,color:C.red}}>{fmt(c.charges,devise)}</div></CT>
              <CT style={{textAlign:"center",padding:"8px 4px",borderColor:`${scoreColor(c.solde)}44`}}><div style={{fontSize:8,color:C.muted}}>TRÉSORERIE</div><div style={{fontSize:13,fontWeight:700,color:scoreColor(c.solde)}}>{fmt(c.solde,devise)}</div></CT>
            </div>
          </Card>)}
        </div>
      </div>}
    </div>}

    {/* ── MES SOCIÉTÉS ── */}
    {!loading&&onglet==="societes"&&<div>
      <div style={{display:"flex",justifyContent:"flex-end",marginBottom:10}}>
        <Btn onClick={ouvrirAjout} style={{fontSize:11}}>+ Ajouter une autre société</Btn>
      </div>
      {companies.length===0?<Card style={{textAlign:"center",padding:30}}>
        <div style={{fontSize:11,color:C.muted}}>Aucune société. Ajoutez-en une pour commencer.</div>
      </Card>:<div style={{display:"flex",flexDirection:"column",gap:8}}>
        {companies.map((c,i)=><Card key={i} style={{borderColor:`${c.couleur||C.gold}22`}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <div style={{display:"flex",gap:12,alignItems:"center"}}>
              <div style={{width:40,height:40,borderRadius:8,background:c.couleur||C.gold,display:"flex",alignItems:"center",justifyContent:"center",fontSize:18,fontWeight:700,color:"#000"}}>
                {c.nom?.[0]?.toUpperCase()||"?"}
              </div>
              <div>
                <div style={{fontSize:13,fontWeight:700,color:C.text}}>{c.nom}</div>
                <div style={{fontSize:11,color:C.muted}}>{c.metier||"—"} · {c.pays} · {c.devise}</div>
                <div style={{fontSize:10,color:C.muted}}>Créée le {new Date(c.created_at).toLocaleDateString("fr")}</div>
              </div>
            </div>
            <div style={{display:"flex",gap:6}}>
              <Pill color={c.statut==="archivée"?C.muted:(c.couleur||C.gold)}>{c.statut==="archivée"?"📦 archivée":c.statut}</Pill>
              <BtnGhost onClick={()=>ouvrirDetails(c)} style={{fontSize:10}}>Détails</BtnGhost>
              {c.statut==="archivée"
                ?<BtnGhost onClick={()=>reactiverSociete(c.id)} style={{fontSize:10,color:C.green,borderColor:`${C.green}44`}}>Réactiver</BtnGhost>
                :<BtnGhost onClick={()=>supprimerSociete(c.id)} style={{fontSize:10,color:C.red,borderColor:`${C.red}44`}}>Supprimer</BtnGhost>}
            </div>
          </div>
        </Card>)}
      </div>}
    </div>}

    {/* ── TRANSFERTS INTER-SOCIÉTÉS ── */}
    {!loading&&onglet==="intercompany"&&<div>
      <div style={{background:`${C.blue}11`,border:`1px solid ${C.blue}33`,borderRadius:10,padding:12,marginBottom:14,fontSize:11,color:C.text}}>
        {"🔄 Un transfert sort réellement du Wallet de la société source et entre dans celui de la société destination (converti au taux du jour si les devises diffèrent). Il ne compte ni comme chiffre d'affaires ni comme dépense : c'est un mouvement de trésorerie interne au groupe. Impossible de transférer plus que le solde disponible."}
      </div>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginBottom:10}}>
        <Btn onClick={()=>setShowFactureForm(true)} style={{background:C.purple,fontSize:11}}>🧾 Facturer une société du groupe</Btn>
        <Btn onClick={()=>setShowTransferForm(true)} style={{background:C.blue,fontSize:11}}>+ Nouveau transfert</Btn>
      </div>

      {showFactureForm&&<Card style={{marginBottom:14,borderColor:`${C.purple}44`}}>
        <STitle>🧾 Facturer une société du groupe</STitle>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:10}}>
          <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Société qui facture *</label>
            <Sel value={newFacture.emettrice_id} onChange={(e:{target:{value:string}})=>{const v=e.target.value;setNewFacture(t=>({...t,emettrice_id:v,taux_tva:String(reglesPays(companies.find(c=>c.id===v)?.pays).tauxDefaut)}));}}>
              <option value="">Sélectionner...</option>
              {companies.filter(c=>c.statut!=="archivée").map(c=><option key={c.id} value={c.id}>{c.nom} ({c.devise||"EUR"})</option>)}
            </Sel>
          </div>
          <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Société qui paie *</label>
            <Sel value={newFacture.payeuse_id} onChange={(e:{target:{value:string}})=>setNewFacture(t=>({...t,payeuse_id:e.target.value}))}>
              <option value="">Sélectionner...</option>
              {companies.filter(c=>c.statut!=="archivée"&&c.id!==newFacture.emettrice_id).map(c=><option key={c.id} value={c.id}>{c.nom} ({c.devise||"EUR"})</option>)}
            </Sel>
          </div>
          <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>{`Montant HT * (${companies.find(c=>c.id===newFacture.emettrice_id)?.devise||"EUR"}, devise de la société qui facture)`}</label><Inp type="number" value={newFacture.montant_ht} onChange={(e:{target:{value:string}})=>setNewFacture(t=>({...t,montant_ht:e.target.value}))} placeholder="0"/></div>
          <div><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>TVA</label>
            <Sel value={newFacture.taux_tva} onChange={(e:{target:{value:string}})=>setNewFacture(t=>({...t,taux_tva:e.target.value}))}>
              {reglesPays(companies.find(c=>c.id===newFacture.emettrice_id)?.pays).tauxTva.map(t=><option key={t.taux} value={String(t.taux)}>{t.taux} % — {t.libelle}</option>)}
            </Sel>
          </div>
          <div style={{gridColumn:"1/-1"}}><label style={{fontSize:11,color:C.muted,display:"block",marginBottom:4}}>Objet *</label><Inp value={newFacture.description} onChange={(e:{target:{value:string}})=>setNewFacture(t=>({...t,description:e.target.value}))} placeholder="Ex: Refacturation des loyers de mars"/></div>
        </div>
        <div style={{fontSize:10,color:C.muted,marginBottom:10}}>{"La facture est créée chez la société qui facture (série FI-), la somme à payer apparaît dans le Wallet de la société qui paie, et la société qui facture est ajoutée à ses fournisseurs. Rien ne bouge tant que vous n'avez pas cliqué « Payer »."}</div>
        <div style={{display:"flex",gap:8}}>
          <Btn onClick={creerFactureIntragroupe} style={{background:C.purple,opacity:factureEnCours?0.6:1}}>{factureEnCours==="creation"?"⏳ Création…":"✅ Créer la facture"}</Btn>
          <BtnGhost onClick={()=>setShowFactureForm(false)}>Annuler</BtnGhost>
        </div>
      </Card>}

      {intragroupe.length>0&&<Card style={{marginBottom:14}}>
        <STitle>🧾 Factures entre sociétés du groupe</STitle>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><TH>N°</TH><TH>Date</TH><TH>Facturée par</TH><TH>Payée par</TH><TH>Objet</TH><TH>Montant TTC</TH><TH>Statut</TH><TH></TH></tr></thead>
          <tbody>{intragroupe.map(f=>{
            const em=companies.find(c=>c.id===f.emettrice_id);
            const pa=companies.find(c=>c.id===f.payeuse_id);
            const couleur=f.statut==="payée"?C.green:f.statut==="annulée"?C.muted:C.orange;
            return <tr key={f.id}>
              <Td style={{fontWeight:600,fontSize:11}}>{f.numero}</Td>
              <Td style={{fontSize:10,color:C.muted}}>{new Date(f.date_emission||f.created_at).toLocaleDateString("fr")}</Td>
              <Td style={{color:C.green,fontWeight:600}}>{em?.nom||"—"}</Td>
              <Td style={{color:C.red,fontWeight:600}}>{pa?.nom||f.client_nom||"—"}</Td>
              <Td style={{color:C.muted,fontSize:11}}>{f.description||"—"}</Td>
              <Td style={{fontWeight:700}}>{fmt(Number(f.montant_ttc),em?.devise||"EUR")}{f.devise_payeuse&&f.devise_payeuse!==(em?.devise||"EUR")&&f.montant_payeuse!==null?<div style={{fontSize:9,color:C.muted,fontWeight:400}}>{`≈ ${fmt(f.montant_payeuse,f.devise_payeuse)}`}</div>:null}</Td>
              <Td><Pill color={couleur}>{f.statut==="émise"?"à payer":f.statut}</Pill></Td>
              <Td>{f.statut==="émise"&&f.payeuse_id&&<Btn onClick={()=>payerFactureIntragroupe(f)} style={{padding:"3px 8px",fontSize:10,opacity:factureEnCours?0.6:1}}>{factureEnCours===f.id?"⏳":"💸 Payer"}</Btn>}</Td>
            </tr>;
          })}</tbody>
        </table>
        <div style={{fontSize:10,color:C.muted,marginTop:8}}>{"Une facture entre sociétés compte dans le CA de la société qui facture et dans les achats de celle qui paie, mais pas dans le CA consolidé du groupe : l'argent reste dans le groupe. Pour l'annuler avant paiement, faites un avoir depuis Factures (dans la société qui facture)."}</div>
      </Card>}
      {transfers.length===0?<Card style={{textAlign:"center",padding:30}}>
        <div style={{fontSize:11,color:C.muted}}>Aucun transfert inter-sociétés pour le moment.</div>
      </Card>:<Card>
        <STitle>📋 Historique des transferts</STitle>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><TH>Date</TH><TH>De</TH><TH>Vers</TH><TH>Montant</TH><TH>Libellé</TH><TH>Statut</TH></tr></thead>
          <tbody>{transfers.map((t,i)=>{
            const from=companies.find(c=>c.id===t.from_company_id);
            const to=companies.find(c=>c.id===t.to_company_id);
            return <tr key={i}>
              <Td style={{fontSize:10,color:C.muted}}>{new Date(t.created_at).toLocaleDateString("fr")}</Td>
              <Td style={{color:C.red,fontWeight:600}}>{from?.nom||"—"}</Td>
              <Td style={{color:C.green,fontWeight:600}}>{to?.nom||"—"}</Td>
              <Td style={{fontWeight:700}}>{fmt(t.montant)} {t.devise}</Td>
              <Td style={{color:C.muted,fontSize:11}}>{t.libelle||"—"}</Td>
              <Td><Pill color={C.green}>{t.statut}</Pill></Td>
            </tr>;
          })}</tbody>
        </table>
      </Card>}
    </div>}

    {/* ── ALERTES CROISÉES ── */}
    {!loading&&onglet==="comparaison"&&<div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12,gap:10,flexWrap:"wrap"}}>
        <div style={{fontSize:11,color:C.muted}}>Classement de vos sociétés sur les 12 derniers mois, montants convertis en {devise} au taux du jour. On voit tout de suite quelle activité tire le groupe et laquelle le freine.</div>
        <Sel value={critere} onChange={e=>setCritere(e.target.value)}>{CRITERES.map(k=><option key={k.id} value={k.id}>Classer par : {k.label}</option>)}</Sel>
      </div>
      {consolidee.length<2?<Card style={{textAlign:"center",padding:30}}><div style={{fontSize:11,color:C.muted}}>Ajoutez au moins deux sociétés pour les comparer.</div></Card>:<Card style={{padding:0,overflow:"hidden"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><TH>Rang</TH><TH>Société</TH>{CRITERES.map(k=><TH key={k.id}><span style={{color:k.id===critere?C.gold:undefined}}>{k.label}</span></TH>)}</tr></thead>
          <tbody>{classement.map((c,i)=>{
            const aValeur=critereActif.val(c)!==null&&critereActif.val(c)!==undefined;
            const premier=aValeur&&avecValeur.length>1&&c.id===avecValeur[0].id;
            const dernier=aValeur&&avecValeur.length>1&&c.id===avecValeur[avecValeur.length-1].id;
            return <tr key={c.id} style={{background:premier?`${C.green}0D`:dernier?`${C.red}0D`:"transparent"}}>
              <Td style={{fontWeight:700}}>{aValeur?(i===0?"🥇":i===1?"🥈":i===2?"🥉":i+1):"—"}</Td>
              <Td style={{fontWeight:600,color:C.text}}>{c.nom}<div style={{fontSize:9,color:C.muted}}>{c.devise||"EUR"}{premier?" · tire le groupe":dernier?" · à surveiller":""}</div></Td>
              {CRITERES.map(k=><Td key={k.id} style={{fontWeight:k.id===critere?700:400,color:k.id===critere?(premier?C.green:dernier?C.red:C.text):C.muted}}>{k.aff(c)}</Td>)}
            </tr>;})}</tbody>
        </table>
      </Card>}
      <div style={{fontSize:10,color:C.muted,marginTop:8}}>{"Marge = CA des 12 derniers mois − charges fixes − coût employeur de l'équipe rattachée à la société. Délai de paiement = jours réels entre la facture et son encaissement dans le Wallet (« — » tant qu'aucune facture n'a été encaissée). Les transferts entre sociétés ne comptent ni en CA ni en charges. Une facture entre sociétés réglée compte dans le CA de celle qui facture et vient en déduction de la marge de celle qui paie."}</div>
    </div>}

    {!loading&&onglet==="alertes"&&<div>
      <div style={{fontSize:11,color:C.muted,marginBottom:12}}>Alertes générées automatiquement sur toutes vos sociétés.</div>
      {consolidee.length===0?<Card style={{textAlign:"center",padding:30}}>
        <div style={{fontSize:11,color:C.muted}}>Ajoutez des sociétés pour voir les alertes croisées.</div>
      </Card>:<div style={{display:"flex",flexDirection:"column",gap:10}}>
        {consolidee.filter(c=>c.solde<seuils.critique).map((c,i)=><div key={i} style={{background:`${C.red}11`,border:`1px solid ${C.red}33`,borderRadius:10,padding:14}}>
          <div style={{fontSize:12,fontWeight:700,color:C.red,marginBottom:4}}>🔴 Trésorerie critique — {c.nom}</div>
          <div style={{fontSize:11,color:C.text}}>Solde de {fmt(c.solde,devise)} sous le seuil critique. Envisagez un transfert inter-sociétés pour renflouer cette entité.</div>
        </div>)}
        {consolidee.filter(c=>c.solde>=seuils.critique&&c.solde<seuils.bas).map((c,i)=><div key={i} style={{background:`${C.orange}11`,border:`1px solid ${C.orange}33`,borderRadius:10,padding:14}}>
          <div style={{fontSize:12,fontWeight:700,color:C.orange,marginBottom:4}}>🟡 Trésorerie à surveiller — {c.nom}</div>
          <div style={{fontSize:11,color:C.text}}>Solde de {fmt(c.solde,devise)} en zone d'alerte.</div>
        </div>)}
        {consolidee.filter(c=>c.solde>=seuils.bas).length===consolidee.length&&<div style={{background:`${C.green}11`,border:`1px solid ${C.green}33`,borderRadius:10,padding:14}}>
          <div style={{fontSize:12,fontWeight:700,color:C.green,marginBottom:4}}>🟢 Toutes vos sociétés sont en bonne santé</div>
          <div style={{fontSize:11,color:C.text}}>Aucune alerte active sur vos {consolidee.length} sociétés.</div>
        </div>}
      </div>}
    </div>}

    {/* ── DROITS PAR SOCIÉTÉ ── */}
    {!loading&&onglet==="droits"&&<div>
      <div style={{background:`${C.purple}11`,border:`1px solid ${C.purple}33`,borderRadius:10,padding:12,marginBottom:14,fontSize:11,color:C.text,lineHeight:1.6}}>
        {"🔐 Qui voit quoi dans le groupe. Dirigeant : voit et gère toutes les sociétés. Gérant : voit et gère seulement les sociétés cochées. Lecture : voit les sociétés cochées sans rien pouvoir modifier (idéal pour un expert-comptable). Un accès limité ne donne jamais la vue globale ni les pages qui concernent tout le groupe. Contrôlé par le serveur, pas seulement à l'écran."}
      </div>
      {membres===null?<div style={{fontSize:11,color:C.muted}}>⏳ Chargement des membres...</div>
      :membres.length===0?<Card style={{textAlign:"center",padding:30}}><div style={{fontSize:11,color:C.muted}}>{"Aucun membre pour le moment. Invitez votre équipe depuis la page Équipe, puis revenez ici pour choisir leurs sociétés."}</div></Card>
      :<div style={{display:"grid",gap:10}}>{membres.map(m=>{
        const b=droitsEdit[m.user_id]||{dirigeant:true,roles:{}};
        const maj=(nv)=>setDroitsEdit(x=>({...x,[m.user_id]:{...b,...nv}}));
        return <Card key={m.user_id}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
            <div>
              <div style={{fontSize:13,fontWeight:700}}>{m.nom||m.email||"Membre"}</div>
              <div style={{fontSize:10,color:C.muted}}>{[m.email&&m.nom?m.email:null,m.poste].filter(Boolean).join(" · ")||"—"}</div>
            </div>
            {m.proprietaire?<Pill color={C.gold}>Propriétaire · tout le groupe</Pill>:<div style={{display:"flex",gap:6,alignItems:"center"}}>
              <Sel value={b.dirigeant?"dirigeant":"limite"} onChange={(e:{target:{value:string}})=>maj({dirigeant:e.target.value==="dirigeant"})} style={{width:"auto"}}>
                <option value="dirigeant">Dirigeant — tout le groupe</option>
                <option value="limite">Accès limité à certaines sociétés</option>
              </Sel>
              <Btn onClick={()=>enregistrerDroits(m.user_id)} style={{fontSize:11,opacity:droitsEnCours?0.6:1}}>{droitsEnCours===m.user_id?"⏳":"Enregistrer"}</Btn>
            </div>}
          </div>
          {!m.proprietaire&&!b.dirigeant&&<div style={{marginTop:10,display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(220px,1fr))",gap:8}}>
            {companies.filter(c=>c.statut!=="archivée").map(c=><div key={c.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:6,background:C.card2,borderRadius:6,padding:"6px 8px"}}>
              <span style={{fontSize:11,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>🏢 {c.nom}</span>
              <Sel value={b.roles[c.id]||"aucun"} onChange={(e:{target:{value:string}})=>maj({roles:{...b.roles,[c.id]:e.target.value}})} style={{width:"auto",fontSize:10}}>
                <option value="aucun">Aucun accès</option>
                <option value="gerant">Gérant</option>
                <option value="lecture">Lecture</option>
              </Sel>
            </div>)}
          </div>}
        </Card>;
      })}</div>}
    </div>}
    {/* ── ORGANIGRAMME ── */}
    {!loading&&onglet==="organigramme"&&<Card>
      <STitle>🏛️ Organigramme du groupe</STitle>
      <div style={{fontSize:11,color:C.muted,marginBottom:12}}>{"Qui détient qui. Pour rattacher une société à sa mère : « Mes sociétés » → la société → « Société mère » et « Part détenue », puis Enregistrer."}</div>
      {(()=>{const ids=new Set(companies.map(c=>c.id));
        const enfants=(pid)=>companies.filter(c=>(c.parent_id&&ids.has(c.parent_id)?c.parent_id:null)===pid);
        const noeud=(c,niveau,vus)=>vus.has(c.id)?null:<div key={c.id}>
          <div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",marginLeft:niveau*28,marginBottom:6,background:C.card2,border:`1px solid ${(c.couleur||C.gold)}55`,borderLeft:`4px solid ${c.couleur||C.gold}`,borderRadius:8}}>
            {niveau>0&&<span style={{color:C.muted}}>└</span>}
            <div style={{flex:1}}><div style={{fontSize:13,fontWeight:700}}>{c.nom}{c.statut==="archivée"?" 📦":""}</div><div style={{fontSize:10,color:C.muted}}>{[c.pays,c.devise,c.metier].filter(Boolean).join(" · ")}</div></div>
            {niveau>0&&<Pill color={C.blue}>{c.pourcentage_detenu?`${Number(c.pourcentage_detenu)} % détenu`:"part non renseignée"}</Pill>}
          </div>
          {enfants(c.id).map(e=>noeud(e,niveau+1,new Set([...vus,c.id])))}
        </div>;
        const racines=enfants(null);
        return racines.length?racines.map(c=>noeud(c,0,new Set())):<div style={{fontSize:12,color:C.muted}}>Aucune société.</div>;})()}
    </Card>}

    {/* ── COMPTES COURANTS ── */}
    {!loading&&onglet==="comptes"&&<Card>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
        <STitle>💱 Comptes courants entre sociétés</STitle>
        <Btn onClick={()=>{setNewTransfer(t=>({...t,nature:"compte_courant",transfert_origine_id:""}));setShowTransferForm(true);window.scrollTo({top:0,behavior:"smooth"});}} style={{fontSize:11}}>+ Nouvelle avance</Btn>
      </div>
      <div style={{fontSize:11,color:C.muted,marginBottom:12}}>{"Une avance en compte courant est de l'argent prêté par une société du groupe à une autre, à rembourser. Le remboursement passe par le Wallet des deux sociétés."}</div>
      {comptesCourants===null?<div style={{fontSize:11,color:C.muted}}>⏳ Chargement...</div>:comptesCourants.length===0?<div style={{fontSize:12,color:C.muted}}>Aucune avance en compte courant pour l&apos;instant.</div>:
      <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
        <thead><tr><TH>Date</TH><TH>Prêteuse → emprunteuse</TH><TH>Montant</TH><TH>Remboursé</TH><TH>Reste dû</TH><TH>Échéance</TH><TH></TH></tr></thead>
        <tbody>{comptesCourants.map(a=><tr key={a.id}>
          <Td>{new Date(a.created_at).toLocaleDateString("fr")}</Td>
          <Td style={{fontWeight:600}}>{a.preteur} → {a.emprunteur}</Td>
          <Td>{fmt(Number(a.montant),a.devise)}</Td>
          <Td style={{color:C.green}}>{fmt(a.rembourse,a.devise)}</Td>
          <Td style={{fontWeight:700,color:a.reste>0?C.orange:C.green}}>{a.rembourse_le?"Soldée":fmt(a.reste,a.devise)}</Td>
          <Td style={{color:a.en_retard?C.red:C.muted}}>{a.echeance?new Date(a.echeance).toLocaleDateString("fr"):"—"}{a.en_retard?" ⚠️":""}</Td>
          <Td>{!a.rembourse_le&&a.reste>0&&<BtnGhost onClick={()=>preparerRemboursement(a)} style={{fontSize:10}}>↩️ Rembourser</BtnGhost>}</Td>
        </tr>)}</tbody>
      </table></div>}
    </Card>}

    {/* ── ÉCHÉANCES JURIDIQUES ── */}
    {!loading&&onglet==="echeances"&&<Card>
      <STitle>📅 Échéances juridiques</STitle>
      <div style={{fontSize:11,color:C.muted,marginBottom:12}}>{"Calculées depuis la date de clôture de chaque société (modifiable dans « Mes sociétés » → la société → Identité légale). Délais légaux usuels : votre comptable reste la référence."}</div>
      {echeances===null?<div style={{fontSize:11,color:C.muted}}>⏳ Chargement...</div>:echeances.map(soc=><div key={soc.id} style={{marginBottom:14}}>
        <div style={{fontSize:13,fontWeight:700,marginBottom:6}}>🏢 {soc.nom} <span style={{fontSize:10,color:C.muted,fontWeight:400}}>· {soc.pays||"France"} · clôture au {soc.date_cloture.split("-").reverse().join("/")}</span></div>
        {soc.echeances.map(e=>{const[lib,col]=STATUT_ECH[e.statut]||["",""];const enCours=echEnCours===`${soc.id}-${e.type}`;return <div key={e.type} style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",marginBottom:6,background:C.card2,borderRadius:8,borderLeft:`3px solid ${C[col]||C.muted}`}}>
          <div style={{flex:1}}>
            <div style={{fontSize:12,fontWeight:600}}>{e.libelle} — exercice {e.exercice}</div>
            <div style={{fontSize:10,color:C.muted}}>{`Au plus tard le ${new Date(e.limite).toLocaleDateString("fr")} (${e.base})`}{e.fait_le?` · fait le ${new Date(e.fait_le).toLocaleDateString("fr")}`:e.jours>=0?` · dans ${e.jours} jour${e.jours>1?"s":""}`:` · dépassée de ${-e.jours} jour${e.jours<-1?"s":""}`}{e.aConfirmer?" · délai à confirmer avec votre comptable":""}</div>
          </div>
          <Pill color={C[col]||C.muted}>{lib}</Pill>
          <BtnGhost onClick={()=>marquerEcheance(soc.id,e,!e.fait_le)} style={{fontSize:10,opacity:enCours?0.6:1}}>{enCours?"⏳":e.fait_le?"↩️ Annuler":"✅ Marquer fait"}</BtnGhost>
        </div>;})}
      </div>)}
    </Card>}
  </div>;
};


export default PageMultiSocietes;
