import { telechargerLogoSecurise } from './urlExterne';
import { reglesPays, montantDevise } from './pays';
import { estFactureFrancaise, factureXml, xmpFacturX, type OrigineAvoir } from './facturx';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Police integree (PDF/A-3 interdit les polices non integrees) : Arimo, licence OFL, memes mesures qu'Helvetica
let policeArimo: Buffer | null = null;
function police(): Buffer {
  if (!policeArimo) policeArimo = readFileSync(path.join(process.cwd(), 'app/lib/polices/Arimo-Regular.ttf'));
  return policeArimo;
}

// PDF d'une facture ou d'un avoir (mentions obligatoires incluses). Partage entre l'ecran
// de l'entreprise (/api/factures) et l'espace client (/api/espace-client).
// Societe francaise : Factur-X (PDF/A-3b + factur-x.xml EN 16931 joint). Ailleurs : PDF simple.
export async function genererPdfFacture(facture: any, origine: OrigineAvoir = null): Promise<Buffer> {
  const PDFDocument = (await import('pdfkit')).default;
  const facturX = estFactureFrancaise(facture);
  const titre = `${facture.type_document === 'avoir' ? 'Avoir' : 'Facture'} ${facture.numero || ''}`.trim();
  const quand = new Date(Math.floor(Date.now() / 1000) * 1000);
  type Options = ConstructorParameters<typeof PDFDocument>[0];
  // pdfkit 0.19 accepte une police en memoire et la relation « Alternative » (types @types/pdfkit en retard)
  const optionsFX = {
    size: 'A4', margin: 50, pdfVersion: '1.7', subset: 'PDF/A-3b', lang: 'fr-FR', font: police(),
    info: { Title: titre, Author: String(facture.tenant_snapshot?.societe || 'Xyra'), Creator: 'Xyra', Producer: 'Xyra', CreationDate: quand },
  };
  const doc = facturX ? new PDFDocument(optionsFX as unknown as Options) : new PDFDocument({ size: 'A4', margin: 50 });
  if (facturX) {
    const xml = Buffer.from(factureXml(facture, origine), 'utf-8');
    const piece = { name: 'factur-x.xml', type: 'text/xml', relationship: 'Alternative', description: 'Factur-X (EN 16931)', creationDate: quand, modifiedDate: quand };
    doc.file(xml, piece);
    doc.appendXML(xmpFacturX());
  }
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const nomEntreprise = facture.tenant_snapshot?.societe || 'Xyra';
  const logoUrl = facture.tenant_snapshot?.logo_url;
  let logoBuffer: Buffer | null = null;
  if (logoUrl) {
    try {
      logoBuffer = await telechargerLogoSecurise(logoUrl);
    } catch (e) {
      console.error('Logo facture, telechargement echoue:', e);
    }
  }

  return new Promise((resolve) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    if (logoBuffer) {
      try {
        doc.image(logoBuffer, 50, 45, { height: 30 });
      } catch (e) {
        console.error('Logo facture, rendu echoue:', e);
        doc.fontSize(24).fillColor('#C9A84C').text(nomEntreprise, 50, 50);
      }
    } else {
      doc.fontSize(24).fillColor('#C9A84C').text(nomEntreprise, 50, 50);
    }
    // Mentions obligatoires (art. 242 nonies A ann. II CGI, art. L441-9 et L441-10 code de commerce)
    const ts = facture.tenant_snapshot || {};
    // Pays et devise de la societe emettrice (anciennes factures : France, euro)
    const regles = reglesPays(ts.pays_code || ts.pays);
    const fr = regles.code === 'FR';
    const devise = ts.devise || regles.devise;
    const m = (v: number | string | null | undefined) => montantDevise(v, devise);
    const dateFr = (d: any) => { if (!d) return ''; const x = new Date(d); return isNaN(x.getTime()) ? String(d) : x.toLocaleDateString('fr-FR'); };
    const vendeur = [
      [ts.adresse, [ts.code_postal, ts.ville].filter(Boolean).join(' '), ts.pays && ts.pays !== 'France' ? ts.pays : ''].filter(Boolean).join(', '),
      [ts.forme_juridique, ts.capital_social ? `au capital de ${/^[\d\s.,]+$/.test(String(ts.capital_social)) ? m(String(ts.capital_social).replace(/\s/g, '').replace(',', '.')) : ts.capital_social}` : ''].filter(Boolean).join(' '),
      fr
        ? [ts.siren ? `SIREN ${ts.siren}` : '', ts.siret ? `SIRET ${ts.siret}` : '', ts.rcs_ville ? `RCS ${ts.rcs_ville}` : ''].filter(Boolean).join(' · ')
        : [ts.immatriculation ? `${regles.libelleImmatriculation} ${ts.immatriculation}` : '', ts.rcs_ville && regles.libelleRegistre ? `${regles.libelleRegistre} ${ts.rcs_ville}` : ''].filter(Boolean).join(' · '),
      fr ? (ts.tva_intracommunautaire ? `TVA intracommunautaire ${ts.tva_intracommunautaire}` : '')
        : (ts.numero_tva ? `${regles.libelleNumeroTva} ${ts.numero_tva}` : ''),
      [ts.telephone_entreprise, ts.email].filter(Boolean).join(' · '),
    ].filter(Boolean);
    doc.fontSize(8).fillColor('#666666');
    vendeur.forEach((ligne, i) => doc.text(ligne, 300, 50 + i * 11, { width: 245, align: 'right' }));

    doc.fontSize(10).fillColor('#888888')
      .text(`${facture.type_document === 'avoir' ? 'AVOIR' : (regles.code === 'AE' && Number(facture.taux_tva) > 0 ? 'Tax Invoice / Facture' : 'Facture')} n° ${facture.numero}`, 50, 110)
      .text(`Date d'émission : ${dateFr(facture.date_emission || facture.created_at) || new Date().toLocaleDateString('fr-FR')}`, 50, 124)
      .text(`Date d'échéance : ${dateFr(facture.date_echeance) || 'à réception'}`, 50, 138);
    doc.fontSize(10).fillColor('#333333')
      .text('Facturé à :', 300, 110, { width: 245, align: 'right' })
      .text(`${facture.client_nom}${facture.siren ? ` · ${fr ? 'SIREN' : 'N°'} ` + facture.siren : ''}`, 300, 124, { width: 245, align: 'right' });
    if (facture.client_adresse) doc.fontSize(9).fillColor('#666666').text(facture.client_adresse, 300, 138, { width: 245, align: 'right' });
    if (facture.client_email) doc.fontSize(9).fillColor('#666666').text(facture.client_email, 300, facture.client_adresse ? 150 : 138, { width: 245, align: 'right' });

    doc.moveTo(50, 165).lineTo(545, 165).strokeColor('#dddddd').stroke();

    doc.fontSize(11).fillColor('#111111')
      .text('Description', 50, 180)
      .text('Montant HT', 420, 180, { width: 125, align: 'right' });

    doc.fontSize(11).fillColor('#333333')
      .text(facture.description || 'Prestation de services', 50, 205, { width: 360 })
      .text(m(facture.montant_ht), 420, 205, { width: 125, align: 'right' });

    const tauxTva = Number(facture.taux_tva);
    doc.text(`TVA (${facture.taux_tva}%)`, 50, 235)
      .text(m(facture.montant_tva), 420, 235, { width: 125, align: 'right' });
    // Mention francaise de franchise ; ailleurs, simple indication d'exoneration
    if (tauxTva === 0) doc.fontSize(9).fillColor('#666666').text(fr ? 'TVA non applicable, art. 293 B du CGI' : 'Exonéré de TVA', 50, 250);

    doc.moveTo(50, 268).lineTo(545, 268).strokeColor('#dddddd').stroke();

    doc.fontSize(16).fillColor('#C9A84C')
      .text(`Total TTC : ${m(facture.montant_ttc)}`, 50, 282, { width: 495, align: 'right' });

    // Conditions de paiement (pas pour un avoir)
    const pro = facture.type_client !== 'particulier';
    const conditions = facture.type_document === 'avoir' ? ['Cet avoir annule la facture indiquée dans la désignation ; il vient en déduction des sommes dues.'] : [
      `Paiement à effectuer au plus tard le ${dateFr(facture.date_echeance) || 'jour de réception'}. Pas d'escompte pour paiement anticipé.`,
      pro && fr ? "En cas de retard de paiement : pénalités au taux de 3 fois le taux d'intérêt légal, exigibles dès le lendemain de l'échéance, et indemnité forfaitaire pour frais de recouvrement de 40 € (art. L441-10 du code de commerce)." : '',
    ].filter(Boolean);
    doc.fontSize(8).fillColor('#666666');
    let y = 680;
    for (const c of conditions) { doc.text(c, 50, y, { width: 495 }); y += 22; }

    doc.fontSize(8).fillColor('#999999')
      .text(`${nomEntreprise}${fr ? (ts.siren ? ' — SIREN ' + ts.siren : '') : (ts.immatriculation ? ` — ${regles.libelleImmatriculation} ${ts.immatriculation}` : '')}`, 50, 760, { width: 495, align: 'center' });

    doc.end();
  });
}
