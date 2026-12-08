/**
 * Ouvre le Wallet directement sur un onglet (ex. "commissions") depuis n'importe quel module.
 * Meme principe que ouvrirChat : on note l'onglet voulu, PageWallet le lit a l'ouverture.
 */
export function ouvrirWalletOnglet(onglet: string, setPage?: (p: string) => void) {
  try { sessionStorage.setItem("xyra_wallet_onglet", onglet); } catch {}
  setPage?.("wallet");
}
