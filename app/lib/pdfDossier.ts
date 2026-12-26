// PDF du dossier de revision (etape 2b) : synthese, blocs avec leurs validations, comptes N / N-1,
// controles du robot, balance de l'exercice et index des pieces (liens cliquables vers chaque piece).

/* eslint-disable @typescript-eslint/no-explicit-any */
export type DonneesPdfDossier = {
  client: string; cabinet: string; annee: number; devise: string; plan: string; editeLe: string;
  resume: any; avancement: any; cycles: any[]; anomalies: any[];
  balance: { lignes: any[]; totaux: any };
  pieces: { numero: string; date: string; libelle: string; url: string }[];
  bilan?: any; moisValides?: { periode: string; statut: string; validation: any }[];
  demandes?: { titre: string; statut: string; created_at: string; nb_relances?: number }[];
};

const STATUTS: Record<string, string> = { bloque: 'Bloqué (anomalie bloquante)', pre_revise: 'Pré-révisé par le robot', revise: 'Révisé', supervise: 'Supervisé', a_revoir: 'À revoir (modifié après validation)' };
const COULEURS: Record<string, string> = { bloque: '#B33A3A', pre_revise: '#2E7D5B', revise: '#3A5DA8', supervise: '#2E7D5B', a_revoir: '#B33A3A' };
const dateFr = (v: any) => { if (!v) return ''; const d = new Date(String(v).length === 10 ? v + 'T00:00:00' : v); return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('fr-FR'); };
// Caracteres hors de la police standard du PDF remplaces (espaces fines des montants francais)
const propre = (s: unknown) => String(s ?? '').replace(/[\u202f\u00a0]/g, ' ').replace(/[^\x20-\x7e\u00a0-\u00ff\u20ac\u2019\u2013\u2014\u2018\u201c\u201d\u2022\u2026\u0152\u0153]/g, '');

export async function genererPdfDossier(d: DonneesPdfDossier): Promise<Buffer> {
  const PDFDocument = (await import('pdfkit')).default;
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
  const morceaux: Buffer[] = [];
  doc.on('data', (c: Buffer) => morceaux.push(c));
  const fin = new Promise<Buffer>(res => doc.on('end', () => res(Buffer.concat(morceaux))));
  const m = (v: any) => propre(Number(v || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (d.devise === 'EUR' ? '€' : d.devise));
  const L = 40, W = 515, BAS = 800;
  const place = (h: number) => { if (doc.y + h > BAS) doc.addPage(); };
  const titre = (t: string) => { place(40); doc.moveDown(0.6).font('Helvetica-Bold').fontSize(13).fillColor('#9C6B1F').text(propre(t), L, doc.y, { width: W }).moveDown(0.3).fillColor('#000'); };
  // Tableau simple : colonnes [largeur, alignement]
  const ligne = (cols: [string, number, ('left' | 'right')?][], opts: { gras?: boolean; couleur?: string; lien?: string; fond?: string } = {}) => {
    doc.font(opts.gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const h = Math.max(...cols.map(([t, w]) => doc.heightOfString(propre(t), { width: w - 4 }))) + 4;
    place(h);
    const y = doc.y; let x = L;
    if (opts.fond) doc.rect(L, y - 1, W, h).fill(opts.fond).fillColor('#000');
    for (const [t, w, al] of cols) {
      doc.fillColor(opts.couleur || '#000').text(propre(t), x + 2, y + 1, { width: w - 4, align: al || 'left', ...(opts.lien && x === L + cols[0][1] + cols[1][1] ? { link: opts.lien, underline: true } : {}) });
      x += w;
    }
    doc.fillColor('#000').y = y + h;
    doc.moveTo(L, doc.y).lineTo(L + W, doc.y).strokeColor('#E1D6BC').lineWidth(0.5).stroke();
  };

  // 1. Couverture et synthese
  doc.font('Helvetica-Bold').fontSize(20).fillColor('#9C6B1F').text('Dossier de révision', L, 60);
  doc.font('Helvetica').fontSize(12).fillColor('#000').text(propre(`Exercice ${d.annee} — ${d.client}`), L, doc.y + 6);
  doc.fontSize(9).fillColor('#555').text(propre(`Cabinet : ${d.cabinet} · Plan ${d.plan} · Devise ${d.devise} · Édité le ${dateFr(d.editeLe)} par Xyra`), L, doc.y + 4).fillColor('#000');
  doc.moveDown(1);
  const r = d.resume, a = d.avancement;
  for (const t of [
    `Contrôle du robot : ${r.bloquants ? `${r.bloquants} anomalie(s) bloquante(s)` : 'aucune anomalie bloquante (pré-révisé)'} · ${r.aVerifier} point(s) à vérifier`,
    `Compta et Wallet : ${r.ecartBanque ? 'ÉCART à expliquer' : 'identiques au centime'}`,
    `Mois verrouillés : ${a.verrouilles}/${a.termines} mois terminés de ${a.annee} · clôture le ${dateFr(a.cloture)}`,
    `Blocs : ${d.cycles.filter(c => c.statut === 'supervise').length} supervisé(s) sur ${d.cycles.length}`,
    d.bilan ? `Visa du bilan : ${d.bilan.visa ? `visé par ${d.bilan.visa.par} le ${dateFr(d.bilan.visa.le)}${d.bilan.statut === 'modifie_apres_visa' ? ' — MODIFIÉ APRÈS LE VISA' : ''}` : 'non visé'}` : '',
    d.moisValides?.length ? `Mois validés par le cabinet : ${d.moisValides.map(x => `${x.periode.slice(5)}/${x.periode.slice(0, 4)}${x.statut === 'a_revoir' ? ' (à revoir)' : ''}`).join(', ')}` : '',
    d.demandes?.length ? `Demandes au client encore ouvertes : ${d.demandes.length}` : '',
  ].filter(Boolean)) doc.font('Helvetica').fontSize(10).text(propre('• ' + t), L, doc.y + 2, { width: W });

  if (d.bilan) {
    titre('Conditions du visa du bilan');
    for (const c of d.bilan.conditions || []) ligne([[c.ok ? 'OK' : 'En attente', 70], [c.libelle, 200], [c.detail, 245]], { couleur: c.ok ? '#2E7D5B' : '#B36B00' });
  }
  if (d.demandes?.length) {
    titre('Demandes au client encore ouvertes');
    ligne([['Date', 70], ['Demande', 335], ['Statut', 70], ['Rappels', 40, 'right']], { gras: true, fond: '#F0E9D8' });
    for (const x of d.demandes.slice(0, 80)) ligne([[dateFr(x.created_at), 70], [x.titre, 335], [x.statut === 'repondue' ? 'Répondue' : 'En attente', 70], [String(x.nb_relances || 0), 40, 'right']]);
  }

  titre('Synthèse des blocs');
  ligne([['Bloc', 150], ['Statut', 160], ['Révisé par', 100], ['Supervisé par', 105]], { gras: true, fond: '#F0E9D8' });
  for (const c of d.cycles) {
    const v = c.validation;
    ligne([[c.nom, 150], [STATUTS[c.statut] || c.statut, 160], [v?.revise_par ? `${v.revise_par}${v.revise_le ? ' le ' + dateFr(v.revise_le) : ''}` : '', 100], [v?.supervise_par ? `${v.supervise_par}${v.supervise_le ? ' le ' + dateFr(v.supervise_le) : ''}` : '', 105]], { couleur: COULEURS[c.statut] });
  }

  // 2. Detail de chaque bloc
  for (const c of d.cycles) {
    titre(`${c.nom} — ${STATUTS[c.statut] || c.statut}`);
    ligne([['Compte', 60], ['Libellé', 185], [`Solde ${d.annee}`, 90, 'right'], [`Solde ${d.annee - 1}`, 90, 'right'], ['Variation', 90, 'right']], { gras: true, fond: '#F0E9D8' });
    for (const l of c.comptes) ligne([[l.compte + (l.modifie ? ' *' : ''), 60], [l.libelle, 185], [m(l.solde), 90, 'right'], [m(l.soldeN1), 90, 'right'], [m(l.variation), 90, 'right']], { couleur: l.modifie ? '#B33A3A' : undefined });
    if (c.comptesModifies?.length) doc.font('Helvetica').fontSize(8).fillColor('#B33A3A').text(propre(`* Compte modifié après la validation (${c.ecrituresModifiees?.length || 0} écriture(s) concernée(s)).`), L, doc.y + 3, { width: W }).fillColor('#000');
    if (c.anomalies?.liste?.length) {
      doc.moveDown(0.3).font('Helvetica-Bold').fontSize(9).text(propre(`Points du robot (${c.anomalies.bloquants} bloquant(s), ${c.anomalies.aVerifier} à vérifier)`), L, doc.y, { width: W });
      for (const x of c.anomalies.liste.slice(0, 30)) ligne([[x.niveau === 'bloquant' ? 'Bloquant' : 'À vérifier', 60], [`${x.titre} : ${x.element.libelle}`, 365], [x.element.montant != null ? m(x.element.montant) : '', 90, 'right']], { couleur: x.niveau === 'bloquant' ? '#B33A3A' : '#9C7113' });
    }
  }

  // 3. Controles du robot
  titre('Contrôles du robot');
  if (!d.anomalies.length) doc.font('Helvetica').fontSize(9).text('Aucun point.', L, doc.y, { width: W });
  for (const x of d.anomalies) ligne([[x.niveau === 'bloquant' ? 'Bloquant' : 'À vérifier', 60], [x.titre, 200], [x.explication, 215], [String(x.nb), 40, 'right']], { couleur: x.niveau === 'bloquant' ? '#B33A3A' : undefined });

  // 4. Balance
  titre(`Balance de l'exercice ${d.annee}`);
  ligne([['Compte', 60], ['Libellé', 185], ['Débit', 90, 'right'], ['Crédit', 90, 'right'], ['Solde', 90, 'right']], { gras: true, fond: '#F0E9D8' });
  for (const l of d.balance.lignes) ligne([[l.compte, 60], [l.libelle, 185], [m(l.debit), 90, 'right'], [m(l.credit), 90, 'right'], [m(l.solde), 90, 'right']]);
  ligne([['Total', 60], ['', 185], [m(d.balance.totaux.debit), 90, 'right'], [m(d.balance.totaux.credit), 90, 'right'], ['', 90]], { gras: true });

  // 5. Index des pieces
  titre('Index des pièces');
  if (!d.pieces.length) doc.font('Helvetica').fontSize(9).text('Aucune pièce sur cet exercice.', L, doc.y, { width: W });
  else {
    doc.font('Helvetica').fontSize(8).fillColor('#555').text('Liens vers chaque pièce dans votre espace cabinet Xyra (connexion requise).', L, doc.y, { width: W }).fillColor('#000');
    ligne([['N° écriture', 80], ['Date', 60], ['Pièce', 90], ['Libellé', 285]], { gras: true, fond: '#F0E9D8' });
    for (const p of d.pieces) ligne([[p.numero, 80], [dateFr(p.date), 60], ['Voir la pièce', 90], [p.libelle, 285]], { lien: p.url, couleur: undefined });
  }

  // Pieds de page
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7).fillColor('#888').text(propre(`${d.client} · Dossier de révision ${d.annee} · page ${i + 1}/${pages.count}`), L, 815, { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
  return fin;
}
