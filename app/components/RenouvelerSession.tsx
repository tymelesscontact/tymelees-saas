"use client";
import { useEffect } from "react";
import { createClient } from "@supabase/supabase-js";

// Le serveur lit la connexion dans le cookie sb-access-token, pose une seule fois a la
// connexion. Le jeton Supabase expire (~1 h) : sans renouvellement, toutes les actions
// repondaient "Non authentifie" alors que la page restait affichee.
// Ici, a chaque renouvellement fait par Supabase dans le navigateur, on remet le cookie
// a jour (la route refuse si l'utilisateur n'est pas deja connecte, ou si c'est un autre compte).
export default function RenouvelerSession() {
  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const cle = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !cle) return;
    const sb = createClient(url, cle);
    let dernier = "";

    const envoyer = (jeton?: string) => {
      if (!jeton || jeton === dernier) return;
      dernier = jeton;
      fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: jeton, renouveler: true }),
      }).catch(() => { dernier = ""; });
    };

    // getSession renouvelle le jeton s'il a expire
    const verifier = () => { sb.auth.getSession().then(({ data }) => envoyer(data.session?.access_token)).catch(() => {}); };

    verifier();
    const { data: abonnement } = sb.auth.onAuthStateChange((evenement, session) => {
      if (evenement === "TOKEN_REFRESHED") envoyer(session?.access_token);
    });
    // Onglet laisse en arriere-plan : les minuteurs sont ralentis, on reverifie au retour
    const auRetour = () => { if (document.visibilityState === "visible") verifier(); };
    document.addEventListener("visibilitychange", auRetour);
    // Filet de securite : toutes les 10 minutes
    const minuteur = window.setInterval(verifier, 10 * 60 * 1000);

    return () => {
      abonnement.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", auRetour);
      window.clearInterval(minuteur);
    };
  }, []);
  return null;
}
