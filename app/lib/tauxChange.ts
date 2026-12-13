import { DEVISES } from './ui';
import { deviseFacture, type Conversion } from './pays';

// Taux de change du jour (base EUR), mis a jour au plus toutes les 12 h.
// Source gratuite sans cle : open.er-api.com. Si elle ne repond pas, on garde
// les taux de secours de app/lib/ui.tsx (ceux deja affiches dans Xyra).
// XOF : parite fixe avec l'euro (1 EUR = 655,957 XOF), jamais lue en ligne.

export type Taux = Record<string, number>;

const SECOURS: Taux = Object.fromEntries(DEVISES.map(d => [d.code, d.taux]));
SECOURS.XOF = 655.957;

export async function tauxDuJour(): Promise<{ taux: Taux; source: 'jour' | 'secours'; date: string | null }> {
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/EUR', {
      next: { revalidate: 43200 },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error('taux indisponibles');
    const d = await res.json();
    if (d?.result !== 'success' || !d?.rates) throw new Error('taux invalides');
    const taux: Taux = { ...SECOURS };
    for (const code of Object.keys(SECOURS)) {
      const t = Number(d.rates[code]);
      if (t > 0) taux[code] = t;
    }
    taux.EUR = 1;
    taux.XOF = 655.957;
    return { taux, source: 'jour', date: d.time_last_update_utc || null };
  } catch {
    return { taux: SECOURS, source: 'secours', date: null };
  }
}

/** Convertit un montant d'une devise a une autre avec les taux donnes (base EUR). */
export function convertir(montant: number, de: string, vers: string, taux: Taux): number {
  const enEur = montant / (taux[de] || 1);
  return Math.round(enEur * (taux[vers] || 1) * 100) / 100;
}

/**
 * Conversion au taux du jour pour additionner des factures de plusieurs devises.
 * Les taux ne sont lus que si une facture n'est pas deja dans la devise visee :
 * un compte tout en euros n'appelle jamais le service de taux.
 */
export async function conversionPourFactures(factures: any[], vers = 'EUR'): Promise<Conversion> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return conversionPourDevises((factures || []).map(f => deviseFacture(f)), vers);
}

/** Meme principe pour une liste de devises (ex. lignes du Wallet) : taux lus seulement si l'une differe. */
export async function conversionPourDevises(devises: (string | null | undefined)[], vers = 'EUR'): Promise<Conversion> {
  const v = String(vers || 'EUR').toUpperCase();
  if ((devises || []).every(d => String(d || 'EUR').toUpperCase() === v)) return (m) => m;
  const { taux } = await tauxDuJour();
  return (m, de, ve) => convertir(m, de, ve, taux);
}

/** Lignes du Wallet ramenees en euros (montant et commission), chacune depuis sa devise. */
export function lignesWalletEnEur<T extends { montant?: unknown; commission?: unknown; devise?: string | null }>(lignes: T[], versEur: Conversion): T[] {
  return (lignes || []).map(t => {
    const d = String(t.devise || 'EUR').toUpperCase();
    if (d === 'EUR') return t;
    return { ...t, montant: versEur(Number(t.montant || 0), d, 'EUR'), commission: versEur(Number(t.commission || 0), d, 'EUR'), devise: 'EUR' };
  });
}
