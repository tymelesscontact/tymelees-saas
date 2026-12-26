// Lecture d'une facture fournisseur deposee (serveur uniquement).
// 1. Facture electronique : XML depose seul, ou XML integre au PDF (Factur-X / ZUGFeRD) -> lecture exacte.
// 2. Sinon : lecture par Claude (PDF ou photo), avec un indice de confiance. Rien n'est invente :
//    un champ illisible reste vide et la facture passe « A verifier ».
import { inflateSync } from 'node:zlib';
import { lireFactureXml, CATEGORIES_ACHAT, categorieValide, type LectureFacture } from './achats';

/** XML de facture integre a un PDF (pieces jointes du PDF, compressees ou non). */
export function xmlDuPdf(pdf: Buffer): string | null {
  const brut = pdf.toString('latin1');
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  let essais = 0;
  while ((m = re.exec(brut)) && essais < 400) {
    // « endstream » contient aussi « stream » : ce n'est pas un debut de flux
    if (brut.slice(Math.max(0, m.index - 3), m.index) === 'end') continue;
    essais++;
    const debut = m.index + m[0].length;
    const fin = brut.indexOf('endstream', debut);
    if (fin < 0) break;
    const dico = brut.slice(Math.max(0, m.index - 400), m.index);
    // Les images et polices ne sont pas des pieces jointes : on les saute
    if (/\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)/.test(dico) || /\/Length1\s/.test(dico)) { re.lastIndex = fin; continue; }
    const contenu = pdf.subarray(debut, fin);
    let texte: string | null = null;
    if (/\/FlateDecode/.test(dico)) {
      try { texte = inflateSync(contenu).toString('utf-8'); } catch { texte = null; }
    } else {
      texte = contenu.toString('utf-8');
    }
    if (texte && /CrossIndustryInvoice|urn:oasis:names:specification:ubl/.test(texte) && lireFactureXml(texte)) return texte;
    re.lastIndex = fin;
  }
  return null;
}

/** Facture electronique : lecture exacte, sinon null. */
export function lectureElectronique(buffer: Buffer, type: string): LectureFacture | null {
  if (type === 'application/pdf') {
    const xml = xmlDuPdf(buffer);
    return xml ? lireFactureXml(xml) : null;
  }
  if (type === 'application/xml' || type === 'text/xml') return lireFactureXml(buffer.toString('utf-8'));
  return null;
}

const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const texte = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Lecture par Claude d'un PDF ou d'une image (base64). */
export async function lectureIA(base64: string, type: string, cle: string): Promise<{ ok: true; lecture: LectureFacture } | { ok: false; erreur: string }> {
  const piece = type === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: type, data: base64 } };
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': cle, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 800,
      messages: [{
        role: 'user',
        content: [piece, {
          type: 'text',
          text: `Tu lis une facture recue d'un fournisseur. Reponds UNIQUEMENT par un JSON valide, sans texte autour :
{
  "fournisseur_nom": "nom de l'entreprise qui a emis la facture (le vendeur, pas le client)",
  "fournisseur_siren": "SIREN ou SIRET du vendeur s'il est ecrit, sinon null",
  "fournisseur_tva": "numero de TVA intracommunautaire du vendeur s'il est ecrit, sinon null",
  "fournisseur_iban": "IBAN du vendeur s'il est ecrit, sinon null",
  "type_document": "facture" ou "avoir",
  "numero": "numero de la facture",
  "date_facture": "AAAA-MM-JJ",
  "date_echeance": "AAAA-MM-JJ ou null",
  "devise": "code ISO a 3 lettres (EUR pour €, XOF pour FCFA, MAD pour DH, USD pour $...)",
  "montant_ht": nombre total hors taxes tel qu'ecrit,
  "montant_tva": nombre total de TVA tel qu'ecrit (0 si pas de TVA),
  "montant_ttc": nombre total TTC tel qu'ecrit,
  "categorie": une valeur parmi ${CATEGORIES_ACHAT.map(c => `"${c.id}"`).join(', ')},
  "nature": "biens" ou "services",
  "confiance": nombre de 0 a 100, qualite de ta lecture de TOUS les champs ci-dessus
}
Montants positifs, meme pour un avoir. Ne devine jamais : un champ illisible vaut null et baisse la confiance.`,
        }],
      }],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) return { ok: false, erreur: data.error?.message || `Lecture impossible (HTTP ${res.status})` };
  const brut = String(data.content?.[0]?.text || '').replace(/```json|```/g, '').trim();
  let j: Record<string, unknown>;
  try { j = JSON.parse(brut); } catch { return { ok: false, erreur: 'Facture illisible' }; }
  const avoir = j.type_document === 'avoir';
  const signe = (v: number | null) => (v == null ? null : avoir ? -Math.abs(v) : Math.abs(v));
  const devise = texte(j.devise, 3);
  return {
    ok: true,
    lecture: {
      fournisseur_nom: texte(j.fournisseur_nom), fournisseur_siren: (String(j.fournisseur_siren || '').replace(/\D/g, '').slice(0, 9) || null),
      fournisseur_tva: texte(j.fournisseur_tva, 30), fournisseur_iban: texte(j.fournisseur_iban, 40)?.replace(/\s/g, '') || null,
      type_document: avoir ? 'avoir' : 'facture', numero: texte(j.numero, 60),
      date_facture: date(j.date_facture), date_echeance: date(j.date_echeance),
      devise: devise && /^[A-Z]{3}$/.test(devise.toUpperCase()) ? devise.toUpperCase() : null,
      montant_ht: signe(num(j.montant_ht)), montant_tva: signe(num(j.montant_tva)), montant_ttc: signe(num(j.montant_ttc)),
      categorie: categorieValide(j.categorie) ? String(j.categorie) : null,
      nature: j.nature === 'biens' ? 'biens' : j.nature === 'services' ? 'services' : null,
      confiance: num(j.confiance) == null ? null : Math.max(0, Math.min(100, Math.round(Number(j.confiance)))),
    },
  };
}
