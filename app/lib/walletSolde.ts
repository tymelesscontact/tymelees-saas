// Calcul du solde reel du Wallet, partage entre tous les endroits qui doivent
// verifier "l'entreprise a-t-elle vraiment cet argent disponible ?" avant de
// creer une sortie (app/api/wallet/route.ts, app/api/partenaires/route.ts...).
// Extrait de app/api/wallet/route.ts pour eviter de dupliquer cette logique
// financiere a plusieurs endroits (et donc de risquer qu'elle diverge).
import { sommeSolde } from './walletValidation';
import { conversionPourDevises, lignesWalletEnEur } from './tauxChange';

// Solde reel : somme de TOUTES les transactions (par pages de 1000), pas seulement des 100 dernieres
// affichees dans la liste. Un encaissement ne compte qu'une fois confirme par Stripe ; un paiement
// sortant compte des sa creation ("a_virer"), pas seulement une fois "Marque vire" -- creer un paiement
// reserve deja la somme, pour qu'un second paiement ne puisse pas venir la redemander en double avant
// que le premier soit reellement execute a la banque.
export async function calculerSolde(sbClient: any, tenantId: string, companyId: string | null): Promise<number> {
  const TAILLE = 1000;
  let solde = 0;
  for (let page = 0; page < 200; page++) {
    let q = sbClient.from('wallet_transactions').select('type,montant,commission,devise')
      .eq('tenant_id', tenantId).in('statut', ['confirmé', 'viré', 'à_virer'])
      .order('created_at', { ascending: true }).order('id', { ascending: true })
      .range(page * TAILLE, page * TAILLE + TAILLE - 1);
    if (companyId) q = q.eq('company_id', companyId);
    // Vue globale (toutes societes) : un transfert interne ne change pas l'argent du groupe,
    // et ses deux lignes peuvent etre dans deux devises differentes -> on les ignore
    else q = q.not('type', 'in', '(transfert_entrant,transfert_sortant)');
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    // Vue globale : les societes peuvent avoir des devises differentes, chaque ligne est ramenee en euros.
    // Une societe seule reste dans sa propre devise (aucune conversion).
    const lignes = companyId ? (data || []) : lignesWalletEnEur(data || [], await conversionPourDevises((data || []).map((t: { devise?: string | null }) => t.devise)));
    solde += sommeSolde(lignes);
    if (!data || data.length < TAILLE) break;
  }
  return solde;
}
