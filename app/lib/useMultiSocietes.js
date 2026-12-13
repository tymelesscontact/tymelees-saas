import { useState, useEffect } from "react";

export function useMultiSocietes() {
  const [companies, setCompanies] = useState([]);
  const [activeCompany, setActiveCompanyState] = useState(null);
  const [vueGlobale, setVueGlobaleState] = useState(true);
  // Membre limite a certaines societes (role Gerant ou Lecture) : pas de vue globale
  const [restreint, setRestreint] = useState(false);

  const setActiveCompany = (c) => {
    setActiveCompanyState(c);
    if (typeof window !== "undefined") {
      if (c?.id) window.localStorage.setItem("ty_active_company_id", c.id);
      else window.localStorage.removeItem("ty_active_company_id");
    }
  };

  const setVueGlobale = (v) => {
    setVueGlobaleState(v);
    if (typeof window !== "undefined") window.localStorage.setItem("ty_vue_globale", v ? "1" : "0");
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedVue = window.localStorage.getItem("ty_vue_globale");
    if (savedVue !== null) setVueGlobaleState(savedVue === "1");
  }, []);

  useEffect(() => {
    // Societes du compte Xyra actif (cote serveur : session + forfait verifies), et non plus
    // "celles que j'ai creees" : une societe creee par un membre de l'equipe apparait aussi,
    // et celles d'un autre compte Xyra n'apparaissent plus.
    const loadCompanies = async () => {
      try {
        const res = await fetch("/api/multi-societes?action=list");
        if (!res.ok) { setCompanies([]); return; } // forfait sans Multi-Societes, ou non connecte
        const { companies: companiesData, restreint: estRestreint } = await res.json();
        setRestreint(!!estRestreint);
        // Les societes archivees (Multi-Societes) disparaissent du selecteur
        const actives = (companiesData || []).filter(c => c.statut !== "archivée");
        setCompanies(actives);
        const savedId = typeof window !== "undefined" ? window.localStorage.getItem("ty_active_company_id") : null;
        const trouvee = savedId ? actives.find(c => c.id === savedId) : null;
        // Acces limite : toujours dans une de ses societes (jamais la vue globale)
        const choisie = trouvee || (estRestreint ? actives[0] || null : null);
        setActiveCompanyState(choisie);
        if (estRestreint && choisie) setVueGlobaleState(false);
      } catch (e) {
        console.error("useMultiSocietes:", e);
      }
    };
    loadCompanies();
    // Mise a jour immediate quand une societe est creee, archivee ou reactivee (PageMultiSocietes)
    window.addEventListener("xyra:societes-maj", loadCompanies);
    return () => window.removeEventListener("xyra:societes-maj", loadCompanies);
  }, []);

  return { companies, setCompanies, activeCompany, setActiveCompany, vueGlobale, setVueGlobale, restreint };
}
