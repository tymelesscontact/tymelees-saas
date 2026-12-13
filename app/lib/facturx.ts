import { reglesPays } from './pays';
import type { SupabaseClient } from '@supabase/supabase-js';

// Facture electronique Factur-X (profil EN 16931, syntaxe CII) : le fichier « factur-x.xml » joint au PDF/A-3.
// Repris du modele de Tymeless Pro (valide Mustang / veraPDF), adapte a la facture Xyra : une seule ligne,
// montants deja calcules et enregistres (HT, TVA, TTC), donc le XML dit exactement ce que dit le PDF.
// Un avoir est un « 381 » en montants positifs (Xyra l'enregistre en negatif).
// Seulement pour une societe francaise : ailleurs, le PDF reste un PDF simple.

const MENTION_FRANCHISE = 'TVA non applicable, art. 293 B du CGI';

type Fiche = Record<string, unknown>;
export type FactureFX = {
  numero?: string | null; type_document?: string | null; statut?: string | null; type_client?: string | null;
  date_emission?: string | null; created_at?: string | null; date_echeance?: string | null;
  description?: string | null; montant_ht?: number | string | null; taux_tva?: number | string | null;
  montant_tva?: number | string | null; montant_ttc?: number | string | null;
  client_nom?: string | null; client_email?: string | null; client_adresse?: string | null; siren?: string | null;
  tenant_snapshot?: Fiche | null;
};
export type OrigineAvoir = { numero?: string | null; date_emission?: string | null; created_at?: string | null } | null;

const x = (t: unknown) => String(t ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r2 = (n: number) => Math.round(n * 100) / 100;
const m = (n: number) => r2(n).toFixed(2);
const jourISO = (d: unknown) => {
  const t = new Date(String(d || ''));
  return isNaN(t.getTime()) ? new Date().toISOString().slice(0, 10) : t.toISOString().slice(0, 10);
};
const jour = (d: unknown) => jourISO(d).replace(/-/g, '');
const dateCII = (balise: string, d: unknown) => `<ram:${balise}><udt:DateTimeString format="102">${jour(d)}</udt:DateTimeString></ram:${balise}>`;
const txt = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** La facture est-elle emise par une societe francaise (donc concernee par la facture electronique) ? */
export function estFactureFrancaise(f: FactureFX): boolean {
  const ts = f.tenant_snapshot || {};
  return reglesPays(String(ts.pays_code || ts.pays || '')).code === 'FR';
}

/** Adresse libre « 2 rue X, 45100 Orleans » : rue, code postal, ville (France par defaut). */
export function adresseCII(adresse: string | null | undefined) {
  const texte = (adresse ?? '').replace(/\s+/g, ' ').trim();
  const cp = texte.match(/\b(\d{5})\s+([^,\d][^,]*)$/) ?? texte.match(/\b(\d{5})\s+([^,\d][^,]*)/);
  const rue = cp ? texte.slice(0, cp.index).replace(/[,\s]+$/, '') : texte;
  return { rue: rue || null, cp: cp?.[1] ?? null, ville: cp?.[2]?.trim() ?? null };
}

function partieAdresse(a: { rue: string | null; cp: string | null; ville: string | null }) {
  return `<ram:PostalTradeAddress>${a.cp ? `<ram:PostcodeCode>${x(a.cp)}</ram:PostcodeCode>` : ''}${a.rue ? `<ram:LineOne>${x(a.rue)}</ram:LineOne>` : ''}${a.ville ? `<ram:CityName>${x(a.ville)}</ram:CityName>` : ''}<ram:CountryID>FR</ram:CountryID></ram:PostalTradeAddress>`;
}

/** Numero accepte par l'annuaire : lettres, chiffres et + - _ / seulement. */
export const identifiantFacture = (n: string | null | undefined) =>
  String(n ?? '').replace(/^\s*n\s*[°º o]\.?\s*/i, '').trim().replace(/[^A-Za-z0-9+\-_/]+/g, '-').replace(/^-+|-+$/g, '');

/** Taux normal « S », sinon exoneration « E » (franchise en base). */
const categorie = (t: number) => (t > 0 ? 'S' : 'E');
const taxe = (t: number) => `<ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${categorie(t)}</ram:CategoryCode><ram:RateApplicablePercent>${String(r2(t))}</ram:RateApplicablePercent>`;

/** XML Factur-X EN 16931 d'une facture ou d'un avoir Xyra. */
export function factureXml(f: FactureFX, origine: OrigineAvoir = null): string {
  const ts = f.tenant_snapshot || {};
  const avoir = f.type_document === 'avoir' || Number(f.montant_ttc) < 0;
  const ht = Math.abs(Number(f.montant_ht) || 0);
  const tva = Math.abs(Number(f.montant_tva) || 0);
  const ttc = r2(ht + tva);
  const taux = Number(f.taux_tva) || 0;
  const payee = !avoir && f.statut === 'payée';
  const numero = identifiantFacture(f.numero);
  const emise = f.date_emission || f.created_at;
  const echeance = f.date_echeance && jourISO(f.date_echeance) >= jourISO(emise) ? f.date_echeance : emise;

  const siren = (txt(ts.siren) || String(ts.siret || '')).replace(/\D/g, '').slice(0, 9);
  const tvaIntra = String(ts.tva_intracommunautaire || '').replace(/\s/g, '');
  const iban = String(ts.iban || '').replace(/\s/g, '');
  const vendeurAdresse = txt(ts.code_postal) || txt(ts.ville)
    ? { rue: txt(ts.adresse), cp: txt(ts.code_postal), ville: txt(ts.ville) }
    : adresseCII(txt(ts.adresse));
  const sirenClient = String(f.siren || '').replace(/\D/g, '').slice(0, 9);
  const pro = f.type_client !== 'particulier';

  // Mentions exigees en France : penalites (PMD), indemnite de recouvrement (PMT), escompte (AAB)
  const codees: [string, string][] = [
    ['PMD', pro ? "Pénalités de retard : 3 fois le taux d'intérêt légal, exigibles dès le lendemain de l'échéance." : 'Pénalités de retard : taux d\'intérêt légal.'],
    ['PMT', pro ? 'Indemnité forfaitaire pour frais de recouvrement : 40 €.' : 'Pas d\'indemnité forfaitaire de recouvrement (client particulier).'],
    ['AAB', "Pas d'escompte pour paiement anticipé."],
  ];
  const libelle = txt(f.description) || 'Prestation de services';

  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">`,
    // Cadre de facturation : prestation de services (S1), deja payee (S2)
    `<rsm:ExchangedDocumentContext><ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>${payee ? 'S2' : 'S1'}</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>`,
    `<rsm:ExchangedDocument><ram:ID>${x(numero)}</ram:ID><ram:TypeCode>${avoir ? '381' : '380'}</ram:TypeCode>${dateCII('IssueDateTime', emise)}`,
    ...codees.map(([code, texte]) => `<ram:IncludedNote><ram:Content>${x(texte)}</ram:Content><ram:SubjectCode>${code}</ram:SubjectCode></ram:IncludedNote>`),
    `</rsm:ExchangedDocument>`,
    `<rsm:SupplyChainTradeTransaction>`,
    `<ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>1</ram:LineID></ram:AssociatedDocumentLineDocument>`
      + `<ram:SpecifiedTradeProduct><ram:Name>${x(libelle.slice(0, 500))}</ram:Name></ram:SpecifiedTradeProduct>`
      + `<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${m(ht)}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>`
      + `<ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">1</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>`
      + `<ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax>${taxe(taux)}</ram:ApplicableTradeTax>`
      + `<ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${m(ht)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>`,
    `<ram:ApplicableHeaderTradeAgreement>`,
    `<ram:SellerTradeParty><ram:Name>${x(txt(ts.societe) || 'Vendeur')}</ram:Name>`,
    ...(siren.length === 9 ? [`<ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${siren}</ram:ID></ram:SpecifiedLegalOrganization>`] : []),
    partieAdresse(vendeurAdresse),
    // Adresse electronique : le SIREN (annuaire de la facturation electronique), sinon l'email
    ...(siren.length === 9 ? [`<ram:URIUniversalCommunication><ram:URIID schemeID="0225">${siren}</ram:URIID></ram:URIUniversalCommunication>`]
      : txt(ts.email) ? [`<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${x(ts.email)}</ram:URIID></ram:URIUniversalCommunication>`] : []),
    ...(tvaIntra ? [`<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${x(tvaIntra)}</ram:ID></ram:SpecifiedTaxRegistration>`]
      : siren.length === 9 ? [`<ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">${siren}</ram:ID></ram:SpecifiedTaxRegistration>`] : []),
    `</ram:SellerTradeParty>`,
    `<ram:BuyerTradeParty><ram:Name>${x(txt(f.client_nom) || 'Client')}</ram:Name>`,
    ...(sirenClient.length === 9 ? [`<ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${sirenClient}</ram:ID></ram:SpecifiedLegalOrganization>`] : []),
    partieAdresse(adresseCII(f.client_adresse)),
    ...(sirenClient.length === 9 ? [`<ram:URIUniversalCommunication><ram:URIID schemeID="0225">${sirenClient}</ram:URIID></ram:URIUniversalCommunication>`]
      : txt(f.client_email) ? [`<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${x(f.client_email)}</ram:URIID></ram:URIUniversalCommunication>`] : []),
    `</ram:BuyerTradeParty>`,
    `</ram:ApplicableHeaderTradeAgreement>`,
    `<ram:ApplicableHeaderTradeDelivery><ram:ActualDeliverySupplyChainEvent>${dateCII('OccurrenceDateTime', emise)}</ram:ActualDeliverySupplyChainEvent></ram:ApplicableHeaderTradeDelivery>`,
    `<ram:ApplicableHeaderTradeSettlement><ram:PaymentReference>${x(numero)}</ram:PaymentReference><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>`,
    ...(!avoir && !payee && iban ? [`<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${x(iban)}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>`] : []),
    `<ram:ApplicableTradeTax><ram:CalculatedAmount>${m(tva)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>`
      + `${taux > 0 ? '' : `<ram:ExemptionReason>${MENTION_FRANCHISE}</ram:ExemptionReason>`}<ram:BasisAmount>${m(ht)}</ram:BasisAmount>`
      + `<ram:CategoryCode>${categorie(taux)}</ram:CategoryCode><ram:RateApplicablePercent>${String(r2(taux))}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`,
    avoir
      ? `<ram:SpecifiedTradePaymentTerms><ram:Description>${x(`Avoir${origine?.numero ? ` sur la facture ${origine.numero}` : ''} : montant à déduire ou à rembourser.`)}</ram:Description></ram:SpecifiedTradePaymentTerms>`
      : `<ram:SpecifiedTradePaymentTerms>${dateCII('DueDateDateTime', echeance)}</ram:SpecifiedTradePaymentTerms>`,
    `<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>${m(ht)}</ram:LineTotalAmount>`
      + `<ram:TaxBasisTotalAmount>${m(ht)}</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">${m(tva)}</ram:TaxTotalAmount>`
      + `<ram:GrandTotalAmount>${m(ttc)}</ram:GrandTotalAmount>${payee ? `<ram:TotalPrepaidAmount>${m(ttc)}</ram:TotalPrepaidAmount>` : ''}`
      + `<ram:DuePayableAmount>${m(payee ? 0 : ttc)}</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>`,
    ...(avoir && origine?.numero ? [`<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${x(identifiantFacture(origine.numero))}</ram:IssuerAssignedID><ram:FormattedIssueDateTime><qdt:DateTimeString format="102">${jour(origine.date_emission || origine.created_at)}</qdt:DateTimeString></ram:FormattedIssueDateTime></ram:InvoiceReferencedDocument>`] : []),
    `</ram:ApplicableHeaderTradeSettlement>`,
    `</rsm:SupplyChainTradeTransaction>`,
    `</rsm:CrossIndustryInvoice>`,
  ].join('\n');
  return xml;
}

/** Extension XMP Factur-X (profil EN 16931), ajoutee aux metadonnees PDF/A-3 du document. */
export function xmpFacturX(): string {
  return `
<rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>EN 16931</fx:ConformanceLevel></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">
<pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema><pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI><pdfaSchema:prefix>fx</pdfaSchema:prefix>
<pdfaSchema:property><rdf:Seq>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentFileName</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The name of the embedded XML document</pdfaProperty:description></rdf:li>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentType</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The type of the hybrid document in capital letters, e.g. INVOICE or ORDER</pdfaProperty:description></rdf:li>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>Version</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The actual version of the standard applying to the embedded XML document</pdfaProperty:description></rdf:li>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>ConformanceLevel</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The conformance level of the embedded XML document</pdfaProperty:description></rdf:li>
</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>`;
}


/** Facture d'origine d'un avoir (numero et date, references obligatoires dans le XML de l'avoir). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- clients Supabase types differemment selon la route
export async function origineAvoir(sb: SupabaseClient<any, any, any>, facture: { type_document?: string | null; facture_origine_id?: string | null; tenant_id?: string | null }): Promise<OrigineAvoir> {
  if (facture.type_document !== 'avoir' || !facture.facture_origine_id) return null;
  const { data } = await sb.from('factures').select('numero,date_emission,created_at,tenant_id').eq('id', facture.facture_origine_id).maybeSingle();
  const o = data as { numero?: string; date_emission?: string; created_at?: string; tenant_id?: string } | null;
  return o && o.tenant_id === facture.tenant_id ? { numero: o.numero, date_emission: o.date_emission, created_at: o.created_at } : null;
}
