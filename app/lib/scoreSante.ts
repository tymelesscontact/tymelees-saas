// Libelle unique du score de sante (le score lui-meme est calcule une seule fois, par /api/tresorerie).
// Avant : Accueil, Vue d'ensemble et Tresorerie calculaient chacune leur score avec leurs propres seuils.
export function niveauScore(score: number): 'bon' | 'moyen' | 'faible' {
  return score >= 70 ? 'bon' : score >= 40 ? 'moyen' : 'faible';
}

export function libelleScore(score: number): string {
  const n = niveauScore(score);
  return n === 'bon' ? '🟢 Excellente' : n === 'moyen' ? '🟡 Correcte' : '🔴 À surveiller';
}
