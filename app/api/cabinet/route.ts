import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '../../lib/supabaseServer';
import { tout, duDossier, PERIODE_RE, UUID_RE } from '../../lib/comptaEnregistree';
import { lettragesDuDossier } from '../../lib/cabinet';
import { lettrer, resumeLettrage, type CompteTiers } from '../../lib/lettrage';
import { lireImmobilisations, actionImmobilisation } from '../../lib/immobilisationsServeur';
import { lireOuverture, actionOuverture } from '../../lib/ouvertureServeur';
import { lireTva, actionTva } from '../../lib/tvaServeur';
import { lireCloture, actionCloture } from '../../lib/clotureServeur';
import { personneConnectee, situation, avecNoms, accesDuDossier, ecrituresDuDossier, periodesDuDossier, revueDossier, derniereVisite, dossierDeLAcces, aujourdhui, analyserDossier, cyclesDuDossier, EMAIL_RE, visasDuDossier } from '../../lib/cabinet';
import { lireDossier } from '../../lib/comptaEnregistree';
import { demandesDuDossier, resumeDemandes, creerDemande, ajouterMessage, deposerFichier, lienFichier, demanderPiecesManquantes, relancer } from '../../lib/echanges';
import { balanceMensuelle, grandLivre, fecDepuisBase, revueDuMois, resumeControles, avancement, NOMS_CYCLES, etatMois, etatBilan, reciprociteGroupe, type CycleId } from '../../lib/revision';
import { genererPdfDossier } from '../../lib/pdfDossier';
import { urlRetourInvitation } from '../../lib/invitation';
import { echapHtml } from '../../lib/walletValidation';
import { aIdentiteLegale } from '../../lib/pays';
import { genererPdfFacture } from '../../lib/pdfFacture';
import { origineAvoir } from '../../lib/facturx';
import { creerZip, type FichierZip } from '../../lib/zip';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Espace cabinet (/cabinet) : logique dans app/lib/cabinet.ts et app/lib/revision.ts.
// Lecture seule de la compta des clients du cabinet ; seules ecritures : creation du cabinet,
// acceptation d'une invitation, mode de travail, date de derniere revue d'un dossier.

const anneeDe = (v: string | null) => { const a = Number(v); return Number.isInteger(a) && a >= 2000 && a <= 2100 ? a : new Date().getFullYear(); };
const nomFichier = (s: string) => s.normalize('NFD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'piece';

async function sirenDuDossier(sb: ReturnType<typeof getAdminClient>, tenantId: string, companyId: string | null) {
  if (companyId) {
    const { data: soc } = await sb.from('companies').select('*').eq('id', companyId).eq('tenant_id', tenantId).maybeSingle();
    if (soc && aIdentiteLegale(soc)) return { siren: String(soc.immatriculation || soc.siret || ''), nom: soc.nom as string };
    if (soc) { const { data: t } = await sb.from('tenants').select('siren,siret').eq('id', tenantId).maybeSingle(); return { siren: String(t?.siren || t?.siret || ''), nom: soc.nom as string }; }
  }
  const { data: t } = await sb.from('tenants').select('siren,siret,societe').eq('id', tenantId).maybeSingle();
  return { siren: String(t?.siren || t?.siret || ''), nom: String(t?.societe || '') };
}

export async function GET(req: NextRequest) {
  const sb = getAdminClient();
  const moi = await personneConnectee(sb, req);
  if (!moi) return NextResponse.json({ error: 'Non authentifie' }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'moi';

  try {
    if (action === 'moi') {
      const sit = await situation(sb, moi);
      // L'expert voit les personnes de son cabinet
      const cabinets = await Promise.all(sit.cabinets.map(async (c: { id: string; role: string }) => {
        if (c.role !== 'expert') return c;
        const { data: membres } = await sb.from('cabinet_membres').select('id,user_id,email,role,created_at').eq('cabinet_id', c.id).order('created_at');
        return { ...c, membres: (membres || []).map((m: { user_id: string }) => ({ ...m, moi: m.user_id === moi.userId })) };
      }));
      return NextResponse.json({ email: moi.email, cabinets, invitations: sit.invitations });
    }

    if (action === 'clients') {
      const { cabinets } = await situation(sb, moi);
      const cabinet = cabinets.find((c: { id: string }) => c.id === searchParams.get('cabinet_id')) || cabinets[0];
      if (!cabinet) return NextResponse.json({ clients: [] });
      const { data: acces } = await sb.from('cabinet_acces').select('id,tenant_id,company_id,accepte_le').eq('cabinet_id', cabinet.id).eq('statut', 'active').order('accepte_le');
      const clients = [];
      for (const a of await avecNoms(sb, acces || [])) {
        try {
          const dossier = await dossierDeLAcces(sb, a);
          if (!dossier) { clients.push({ ...a, erreur: 'Société introuvable' }); continue; }
          const r = await revueDossier(sb, a.tenant_id, dossier, await derniereVisite(sb, a.id, moi.userId), { mode: cabinet.mode === 'equipe' ? 'equipe' : 'solo', role: cabinet.role, userId: moi.userId });
          clients.push({ id: a.id, entreprise: a.entreprise, societe: a.societe, accepte_le: a.accepte_le, devise: r.devise, nbEcritures: r.nbEcritures, resume: r.resume, avancement: r.avancement, nouveautes: r.nouveautes.nb, depuis: r.nouveautes.depuis, resumeCycles: r.resumeCycles, demandes: r.demandes, bilan: r.bilan.statut });
        } catch (e) {
          console.error('cabinet clients', e);
          clients.push({ id: a.id, entreprise: a.entreprise, societe: a.societe, erreur: 'Revue impossible pour le moment' });
        }
      }
      return NextResponse.json({ cabinet, clients });
    }

    // Actions sur un dossier : le dossier doit etre un client actif du cabinet de la personne
    const acces = await accesDuDossier(sb, moi, searchParams.get('acces'));
    if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
    const tenantId = String(acces.tenant_id);
    const dossier = await dossierDeLAcces(sb, acces);
    if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
    const { companyId } = dossier;

    if (action === 'dossier') {
      const [noms] = await avecNoms(sb, [acces]);
      const depuis = await derniereVisite(sb, String(acces.id), moi.userId);
      const opts = { annee: anneeDe(searchParams.get('annee')), mode: acces.mode, role: acces.role, userId: moi.userId };
      return NextResponse.json({ acces: { id: acces.id, entreprise: noms.entreprise, societe: noms.societe, accepte_le: acces.accepte_le, role: acces.role, mode: acces.mode }, ...(await revueDossier(sb, tenantId, dossier, depuis, opts)) });
    }

    if (action === 'revue_mois') {
      const periode = searchParams.get('periode') || '';
      if (!PERIODE_RE.test(periode)) return NextResponse.json({ error: 'Période invalide (AAAA-MM)' }, { status: 400 });
      const an = await analyserDossier(sb, tenantId, dossier);
      const visa = (await visasDuDossier(sb, tenantId, companyId)).find(v => v.type === 'mois' && v.periode === periode) || null;
      const etat = etatMois({ ecritures: an.ecritures, anomalies: an.anomalies, periode, plan: dossier.plan, periodesVerrouillees: an.verrous, visa });
      return NextResponse.json({ ...revueDuMois({ ecritures: an.ecritures, anomalies: an.anomalies, periode, plan: dossier.plan, periodesVerrouillees: an.verrous }), validationMois: { ...etat, empreinte: undefined, peutValider: etat.peutValider && acces.role === 'expert' } });
    }

    if (action === 'demandes') {
      const demandes = await demandesDuDossier(sb, tenantId, companyId, 'cabinet');
      return NextResponse.json({ demandes, resume: resumeDemandes(demandes), demandes_auto: !!acces.demandes_auto });
    }

    if (action === 'fichier') {
      const url = await lienFichier(sb, tenantId, companyId, searchParams.get('message') || '', 'cabinet');
      return url ? NextResponse.json({ url }) : NextResponse.json({ error: 'Fichier introuvable' }, { status: 404 });
    }

    if (action === 'groupe') {
      // Societes du meme groupe suivies par ce cabinet : les autres ne sont jamais lues
      const annee = anneeDe(searchParams.get('annee'));
      const { data: autres } = await sb.from('cabinet_acces').select('*').eq('cabinet_id', acces.cabinet_id).eq('tenant_id', tenantId).eq('statut', 'active');
      const liste = await avecNoms(sb, autres || []);
      const societes = [];
      for (const a of liste) {
        const d = await lireDossier(sb, tenantId, a.company_id);
        if (!d) continue;
        const an = await analyserDossier(sb, tenantId, d);
        societes.push({ companyId: String(d.companyId || 'principale'), nom: String(a.societe || a.entreprise), devise: d.devise, plan: d.plan, ecritures: an.ecritures, acces: String(a.id) });
      }
      const r = reciprociteGroupe(societes, annee);
      const { count } = await sb.from('companies').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId);
      const nonSuivies = Math.max(0, (Number(count) || 0) + 1 - societes.length);
      return NextResponse.json({ ...r, suivies: societes.map(s => ({ nom: s.nom, acces: s.acces })), nonSuivies });
    }

    if (action === 'pdf') {
      const annee = anneeDe(searchParams.get('annee'));
      const an = await analyserDossier(sb, tenantId, dossier);
      const { cycles } = await cyclesDuDossier(sb, tenantId, dossier, an, { annee, mode: acces.mode, role: acces.role, userId: moi.userId });
      const [noms] = await avecNoms(sb, [acces]);
      const { data: cab } = await sb.from('cabinets').select('nom').eq('id', acces.cabinet_id).maybeSingle();
      const verrouLe = new Map(an.periodes.filter(p => p.statut === 'verrouillee' && p.verrouillee_le).map(p => [String(p.periode), String(p.verrouillee_le).slice(0, 10)]));
      const fec = fecDepuisBase(an.ecritures, annee, verrouLe, null, dossier.plan);
      const origine = req.nextUrl.origin;
      const pieces = an.ecritures.filter(e => String(e.periode || '').slice(0, 4) === String(annee) && ['facture', 'reglement', 'note'].includes(String(e.source_type)))
        .slice(0, 500).map(e => ({ numero: fec.numeros.get(String(e.id)) || '', date: String(e.date_ecriture), libelle: String(e.libelle || ''), url: `${origine}/api/cabinet?action=piece&acces=${acces.id}&ecriture=${e.id}` }));
      const pdf = await genererPdfDossier({
        client: noms.societe || noms.entreprise, cabinet: cab?.nom || 'Cabinet', annee, devise: dossier.devise, plan: dossier.plan, editeLe: new Date().toISOString(),
        resume: resumeControles(an.anomalies), avancement: avancement(an.verrous, an.jour), cycles, anomalies: an.anomalies,
        balance: balanceMensuelle(an.ecritures, annee, dossier.plan), pieces,
        ...(await (async () => {
          const visas = await visasDuDossier(sb, tenantId, companyId);
          const demandes = (await demandesDuDossier(sb, tenantId, companyId, 'cabinet')).filter(x => x.visibilite === 'client' && ['ouverte', 'repondue'].includes(String(x.statut)));
          const bilan = etatBilan({ ecritures: an.ecritures, anomalies: an.anomalies, annee, aujourdhui: an.jour, periodesVerrouillees: an.verrous, cycles, visa: visas.find(v => v.type === 'bilan' && v.periode === String(annee)) || null, demandesOuvertes: demandes.length });
          const moisValides = visas.filter(v => v.type === 'mois' && v.periode.startsWith(String(annee))).sort((p, q) => p.periode.localeCompare(q.periode))
            .map(v => { const e = etatMois({ ecritures: an.ecritures, anomalies: an.anomalies, periode: v.periode, plan: dossier.plan, periodesVerrouillees: an.verrous, visa: v }); return { periode: v.periode, statut: e.statut, validation: e.validation }; });
          return { bilan, moisValides, demandes: demandes.map(x => ({ titre: String(x.titre), statut: String(x.statut), created_at: String(x.created_at), nb_relances: Number(x.nb_relances || 0) })) };
        })()),
      });
      const nom = `Dossier-revision-${String(noms.societe || noms.entreprise).normalize('NFD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${annee}.pdf`;
      return new NextResponse(new Uint8Array(pdf), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${nom}"` } });
    }

    if (action === 'immobilisations') {
      // Immobilisations (etape 3d) : registre des biens et plans d'amortissement du client
      return lireImmobilisations(sb, tenantId, dossier);
    }

    if (action === 'tva') {
      // TVA et calendrier fiscal (etape 4a) : declarations pre-remplies, a verifier et valider
      const res = await lireTva(sb, tenantId, dossier);
      return NextResponse.json({ ...(await res.json()), peutModifier: true, peutValider: true }, { status: res.status });
    }

    if (action === 'cloture') {
      // Cloture de l'exercice (etape 4b) : inventaire, impot, cloture et affectation du resultat
      const res = await lireCloture(sb, tenantId, dossier, searchParams.get('annee'));
      return NextResponse.json({ ...(await res.json()), peutModifier: true }, { status: res.status });
    }

    if (action === 'ouverture') {
      // Bilan d'ouverture (etape 3e) : soldes repris de l'ancien comptable, a comparer et valider
      const res = await lireOuverture(sb, tenantId, dossier);
      return NextResponse.json({ ...(await res.json()), peutModifier: true, peutValider: true }, { status: res.status });
    }

    if (action === 'lettrage') {
      // Lettrage (etape 3c) : comptes de tiers, lignes reliees (lettres) et lignes encore ouvertes
      const [ecritures, manuels] = await Promise.all([ecrituresDuDossier(sb, tenantId, companyId), lettragesDuDossier(sb, tenantId, companyId)]);
      const res = lettrer(ecritures, dossier.plan, manuels);
      const ordre = (t: CompteTiers) => (t.nonLettrees.length ? 0 : 1);
      return NextResponse.json({
        resume: resumeLettrage(res), manuelsIgnores: res.manuelsIgnores.length,
        tiers: [...res.tiers].sort((a, b) => ordre(a) - ordre(b) || a.compte.localeCompare(b.compte) || a.libelle.localeCompare(b.libelle)),
      });
    }

    if (action === 'ecritures') {
      const periode = searchParams.get('periode') || '';
      if (!PERIODE_RE.test(periode)) return NextResponse.json({ error: 'Période invalide (AAAA-MM)' }, { status: 400 });
      const ecritures = await tout(() => duDossier(sb.from('ecritures_comptables').select('*, lignes_ecriture(*)').eq('tenant_id', tenantId).eq('periode', periode), companyId).order('date_ecriture').order('id'), 500);
      return NextResponse.json({ ecritures });
    }

    if (action === 'balance') return NextResponse.json(balanceMensuelle(await ecrituresDuDossier(sb, tenantId, companyId), anneeDe(searchParams.get('annee')), dossier.plan));

    if (action === 'grandlivre') {
      const compte = searchParams.get('compte');
      return NextResponse.json({ comptes: grandLivre(await ecrituresDuDossier(sb, tenantId, companyId), anneeDe(searchParams.get('annee')), compte && /^\d{3,10}$/.test(compte) ? compte : null, dossier.plan) });
    }

    if (action === 'fec' || action === 'fec_zip') {
      const annee = anneeDe(searchParams.get('annee'));
      const [ecritures, periodes, ident, manuels] = await Promise.all([ecrituresDuDossier(sb, tenantId, companyId), periodesDuDossier(sb, tenantId, companyId), sirenDuDossier(sb, tenantId, companyId), lettragesDuDossier(sb, tenantId, companyId)]);
      const verrouLe = new Map(periodes.filter(p => p.statut === 'verrouillee' && p.verrouillee_le).map(p => [String(p.periode), String(p.verrouillee_le).slice(0, 10)]));
      const fec = fecDepuisBase(ecritures, annee, verrouLe, ident.siren, dossier.plan, ident.nom, manuels);
      if (!fec.nbEcritures) return NextResponse.json({ error: `Aucune écriture en ${annee}` }, { status: 404 });
      if (action === 'fec') {
        return new NextResponse(fec.contenu, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${fec.nomFichier}"`, 'X-Ecritures-Provisoires': String(fec.provisoires) } });
      }
      // FEC + pieces justificatives (factures en PDF, justificatifs des notes de frais), avec un index
      const LIMITE = 300;
      const fichiers: FichierZip[] = [{ nom: fec.nomFichier, contenu: fec.contenu }];
      const index = ['EcritureNum;Journal;Date;Libelle;Fichier'];
      const vus = new Map<string, string>();
      let pieces = 0, manquantes = 0, tronque = false;
      const ecrAnnee = ecritures.filter(e => String(e.periode || '').slice(0, 4) === String(annee) && ['facture', 'reglement', 'note'].includes(String(e.source_type)));
      for (const e of ecrAnnee) {
        const num = fec.numeros.get(String(e.id)) || '';
        const type = e.source_type === 'note' ? 'note' : 'facture';
        const cle = `${type}:${e.source_id}`;
        let fichier = vus.get(cle) || '';
        if (!vus.has(cle) && UUID_RE.test(String(e.source_id))) {
          if (pieces >= LIMITE) { tronque = true; fichier = '(limite atteinte)'; }
          else if (type === 'facture') {
            const { data: f } = await sb.from('factures').select('*').eq('id', e.source_id).eq('tenant_id', tenantId).maybeSingle();
            if (f) {
              fichier = `justificatifs/Facture-${nomFichier(String(f.numero || f.id))}.pdf`;
              fichiers.push({ nom: fichier, contenu: await genererPdfFacture(f, await origineAvoir(sb, f)) });
              pieces++;
            } else { fichier = '(introuvable)'; manquantes++; }
          } else {
            const { data: nf } = await sb.from('notes_frais').select('id,justificatif_chemin,justificatif_nom').eq('id', e.source_id).eq('tenant_id', tenantId).maybeSingle();
            if (nf?.justificatif_chemin) {
              const { data: blob } = await sb.storage.from('justificatifs').download(nf.justificatif_chemin);
              if (blob) {
                const ext = (String(nf.justificatif_nom || nf.justificatif_chemin).match(/\.[A-Za-z0-9]{1,5}$/)?.[0] || '').toLowerCase();
                fichier = `justificatifs/NDF-${nomFichier(String(e.piece_ref || nf.id))}-${String(nf.id).slice(0, 8)}${ext}`;
                fichiers.push({ nom: fichier, contenu: Buffer.from(await blob.arrayBuffer()) });
                pieces++;
              } else { fichier = '(inaccessible)'; manquantes++; }
            } else { fichier = '(aucun justificatif)'; manquantes++; }
          }
          vus.set(cle, fichier);
        }
        index.push([num, e.journal, e.date_ecriture, String(e.libelle || '').replace(/[;\r\n]+/g, ' '), fichier].join(';'));
      }
      fichiers.push({ nom: 'index-pieces.csv', contenu: '\uFEFF' + index.join('\r\n') + '\r\n' });
      const zip = creerZip(fichiers);
      return new NextResponse(new Uint8Array(zip), { headers: {
        'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${fec.nomFichier.replace(/\.txt$/, '')}-avec-justificatifs.zip"`,
        'X-Pieces': String(pieces), 'X-Pieces-Manquantes': String(manquantes), 'X-Tronque': tronque ? '1' : '0', 'X-Ecritures-Provisoires': String(fec.provisoires),
      } });
    }

    if (action === 'piece') {
      // Piece d'une ecriture du dossier : seulement si une ecriture du dossier vient de ce document
      const ecritureId = searchParams.get('ecriture') || '';
      if (!UUID_RE.test(ecritureId)) return NextResponse.json({ error: 'Pièce introuvable' }, { status: 404 });
      const { data: e } = await duDossier(sb.from('ecritures_comptables').select('source_type,source_id').eq('id', ecritureId).eq('tenant_id', tenantId), companyId).maybeSingle();
      if (!e || !UUID_RE.test(String(e.source_id))) return NextResponse.json({ error: 'Pièce introuvable' }, { status: 404 });
      if (e.source_type === 'facture' || e.source_type === 'reglement') {
        const { data: f } = await sb.from('factures').select('*').eq('id', e.source_id).eq('tenant_id', tenantId).maybeSingle();
        if (!f) return NextResponse.json({ error: 'Facture introuvable' }, { status: 404 });
        const pdf = await genererPdfFacture(f, await origineAvoir(sb, f));
        return new NextResponse(new Uint8Array(pdf), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${nomFichier(String(f.numero || 'facture'))}.pdf"` } });
      }
      if (e.source_type === 'note') {
        const { data: nf } = await sb.from('notes_frais').select('justificatif_chemin').eq('id', e.source_id).eq('tenant_id', tenantId).maybeSingle();
        if (!nf?.justificatif_chemin) return NextResponse.json({ error: 'Aucun justificatif joint à cette note de frais' }, { status: 404 });
        const { data: lien } = await sb.storage.from('justificatifs').createSignedUrl(nf.justificatif_chemin, 300);
        if (!lien?.signedUrl) return NextResponse.json({ error: 'Justificatif inaccessible' }, { status: 500 });
        return NextResponse.json({ url: lien.signedUrl });
      }
      return NextResponse.json({ error: "Pas de pièce jointe pour ce type d'écriture" }, { status: 404 });
    }

    return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
  } catch (e) {
    console.error('cabinet GET', action, e);
    return NextResponse.json({ error: 'Lecture impossible pour le moment' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const sb = getAdminClient();
  const moi = await personneConnectee(sb, req);
  if (!moi) return NextResponse.json({ error: 'Non authentifie' }, { status: 401 });
  // Corps JSON, ou formulaire avec une piece jointe (champ « fichier ») pour les messages
  let body: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  let fichier: File | null = null;
  if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
    const form = await req.formData().catch(() => null);
    for (const [k, v] of form ? form.entries() : []) { if (typeof v === 'string') body[k] = v; else if (k === 'fichier' && v.size) fichier = v; }
  } else body = await req.json().catch(() => ({}));
  const maintenant = new Date().toISOString();

  try {
    if (body.action === 'creer_cabinet') {
      const nom = String(body.nom || '').trim().slice(0, 120);
      const mode = body.mode === 'equipe' ? 'equipe' : 'solo';
      if (nom.length < 2) return NextResponse.json({ error: 'Indiquez le nom du cabinet' }, { status: 400 });
      const { cabinets, invitations } = await situation(sb, moi);
      if (cabinets.length) return NextResponse.json({ error: 'Vous avez déjà un espace cabinet' }, { status: 409 });
      const { data: cab, error } = await sb.from('cabinets').insert({ nom, mode, cree_par: moi.userId }).select('id,nom,mode').single();
      if (error) throw error;
      const { error: errM } = await sb.from('cabinet_membres').insert({ cabinet_id: cab.id, user_id: moi.userId, email: moi.email, role: 'expert' });
      if (errM) { await sb.from('cabinets').delete().eq('id', cab.id); throw errM; }
      // Les invitations recues a cette adresse rejoignent le nouveau cabinet
      const ids = invitations.map((i) => String(i.id));
      if (ids.length) await sb.from('cabinet_acces').update({ cabinet_id: cab.id, statut: 'active', accepte_le: maintenant }).in('id', ids).eq('statut', 'invitee').eq('email_invite', moi.email);
      return NextResponse.json({ success: true, cabinet: cab, acceptees: ids.length });
    }

    if (body.action === 'accepter' || body.action === 'refuser') {
      if (!UUID_RE.test(String(body.acces_id || ''))) return NextResponse.json({ error: 'Invitation introuvable' }, { status: 404 });
      const { data: inv } = await sb.from('cabinet_acces').select('id').eq('id', body.acces_id).eq('statut', 'invitee').eq('email_invite', moi.email).maybeSingle();
      if (!inv) return NextResponse.json({ error: 'Invitation introuvable' }, { status: 404 });
      if (body.action === 'refuser') {
        await sb.from('cabinet_acces').update({ statut: 'retiree', retire_le: maintenant }).eq('id', inv.id);
        return NextResponse.json({ success: true });
      }
      const { data: m } = await sb.from('cabinet_membres').select('cabinet_id').eq('user_id', moi.userId).eq('role', 'expert').limit(1).maybeSingle();
      if (!m) return NextResponse.json({ error: "Créez d'abord votre espace cabinet" }, { status: 409 });
      const { error } = await sb.from('cabinet_acces').update({ cabinet_id: m.cabinet_id, statut: 'active', accepte_le: maintenant }).eq('id', inv.id).eq('statut', 'invitee');
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (body.action === 'mode') {
      const mode = body.mode === 'equipe' ? 'equipe' : 'solo';
      if (!UUID_RE.test(String(body.cabinet_id || ''))) return NextResponse.json({ error: 'Cabinet introuvable' }, { status: 404 });
      const { data: m } = await sb.from('cabinet_membres').select('id').eq('cabinet_id', body.cabinet_id).eq('user_id', moi.userId).eq('role', 'expert').maybeSingle();
      if (!m) return NextResponse.json({ error: "Réservé à l'expert-comptable du cabinet" }, { status: 403 });
      const { error } = await sb.from('cabinets').update({ mode }).eq('id', body.cabinet_id);
      if (error) throw error;
      return NextResponse.json({ success: true, mode });
    }

    if (body.action === 'valider_cycle' || body.action === 'annuler_validation') {
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const annee = Number(body.annee);
      const cycleId = String(body.cycle || '') as CycleId;
      if (!Number.isInteger(annee) || annee < 2000 || annee > 2100 || !(cycleId in NOMS_CYCLES)) return NextResponse.json({ error: 'Bloc introuvable' }, { status: 400 });
      const tenantId = String(acces.tenant_id);
      const dossier = await dossierDeLAcces(sb, acces);
      if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
      const filtre = (q: any) => (dossier.companyId ? q.eq('company_id', dossier.companyId) : q.is('company_id', null)); // eslint-disable-line @typescript-eslint/no-explicit-any
      if (body.action === 'annuler_validation') {
        if (acces.role !== 'expert') return NextResponse.json({ error: "Réservé à l'expert-comptable" }, { status: 403 });
        const { error } = await filtre(sb.from('revision_cycles').delete().eq('tenant_id', tenantId).eq('annee', annee).eq('cycle', cycleId));
        if (error) throw error;
        return NextResponse.json({ success: true });
      }
      // Etat du bloc recalcule maintenant : la decision ne repose jamais sur ce que l'ecran affichait
      const an = await analyserDossier(sb, tenantId, dossier);
      const { cycles } = await cyclesDuDossier(sb, tenantId, dossier, an, { annee, mode: acces.mode, role: acces.role, userId: moi.userId });
      const c = cycles.find(x => x.id === cycleId);
      if (!c) return NextResponse.json({ error: 'Bloc introuvable sur cet exercice' }, { status: 404 });
      const niveau = body.niveau === 'supervision' ? 'supervision' : 'revision';
      if (c.bloque) return NextResponse.json({ error: 'Anomalie bloquante : le bloc ne peut pas être validé' }, { status: 409 });
      const base = { tenant_id: tenantId, company_id: dossier.companyId, cabinet_id: acces.cabinet_id, annee, cycle: cycleId, empreinte: c.instantane.empreinte, soldes: c.instantane.soldes, updated_at: maintenant };
      let ligne;
      if (niveau === 'revision') {
        if (!c.peutReviser) return NextResponse.json({ error: acces.mode === 'solo' ? "Mode « seul » : validez directement en tant qu'expert" : 'Ce bloc ne peut pas être révisé maintenant' }, { status: 409 });
        ligne = { ...base, statut: 'revise', revise_par: moi.userId, revise_par_email: moi.email, revise_le: maintenant, supervise_par: null, supervise_par_email: null, supervise_le: null };
      } else {
        if (!c.peutSuperviser) return NextResponse.json({ error: acces.role !== 'expert' ? "Réservé à l'expert-comptable" : acces.mode === 'equipe' ? "Le bloc doit d'abord être révisé par une autre personne du cabinet" : 'Ce bloc ne peut pas être validé maintenant' }, { status: 409 });
        // Seul : le robot tient lieu de premiere validation (sauf bloc deja revise par un collaborateur)
        ligne = acces.mode === 'solo' && c.statut !== 'revise'
          ? { ...base, statut: 'supervise', revise_par: null, revise_par_email: 'Robot Xyra', revise_le: maintenant, supervise_par: moi.userId, supervise_par_email: moi.email, supervise_le: maintenant }
          : { ...base, statut: 'supervise', supervise_par: moi.userId, supervise_par_email: moi.email, supervise_le: maintenant };
      }
      const { data: existante } = await filtre(sb.from('revision_cycles').select('id').eq('tenant_id', tenantId).eq('annee', annee).eq('cycle', cycleId)).maybeSingle();
      const { error } = existante
        ? await sb.from('revision_cycles').update(ligne).eq('id', existante.id)
        : await sb.from('revision_cycles').insert(ligne);
      if (error) throw error;
      return NextResponse.json({ success: true, statut: ligne.statut });
    }

    if (body.action === 'inviter_membre' || body.action === 'retirer_membre') {
      if (!UUID_RE.test(String(body.cabinet_id || ''))) return NextResponse.json({ error: 'Cabinet introuvable' }, { status: 404 });
      const { data: moiMembre } = await sb.from('cabinet_membres').select('id').eq('cabinet_id', body.cabinet_id).eq('user_id', moi.userId).eq('role', 'expert').maybeSingle();
      if (!moiMembre) return NextResponse.json({ error: "Réservé à l'expert-comptable du cabinet" }, { status: 403 });
      if (body.action === 'retirer_membre') {
        if (!UUID_RE.test(String(body.membre_id || ''))) return NextResponse.json({ error: 'Personne introuvable' }, { status: 404 });
        const { data: cible } = await sb.from('cabinet_membres').select('id,role').eq('id', body.membre_id).eq('cabinet_id', body.cabinet_id).maybeSingle();
        if (!cible || cible.role !== 'collaborateur') return NextResponse.json({ error: 'Seul un collaborateur peut être retiré' }, { status: 400 });
        const { error } = await sb.from('cabinet_membres').delete().eq('id', cible.id);
        if (error) throw error;
        return NextResponse.json({ success: true });
      }
      const email = String(body.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return NextResponse.json({ error: 'Email invalide' }, { status: 400 });
      const { data: cab } = await sb.from('cabinets').select('nom').eq('id', body.cabinet_id).maybeSingle();
      const origine = req.nextUrl.origin;
      // Compte de connexion : cree par l'invitation, ou compte deja existant (lien de connexion non envoye)
      let userId: string | null = null, lien: string | null = null;
      const { data: inv, error: errInv } = await sb.auth.admin.generateLink({ type: 'invite', email, options: { redirectTo: urlRetourInvitation(origine) } });
      if (!errInv && inv?.user) { userId = inv.user.id; lien = (inv as { properties?: { action_link?: string } }).properties?.action_link || null; }
      else if (/already|registered|exists/i.test(errInv?.message || '')) {
        const { data: ml } = await sb.auth.admin.generateLink({ type: 'magiclink', email });
        userId = ml?.user?.id || null;
      }
      if (!userId) return NextResponse.json({ error: "Création de l'accès impossible" }, { status: 500 });
      const { error } = await sb.from('cabinet_membres').insert({ cabinet_id: body.cabinet_id, user_id: userId, email, role: 'collaborateur' });
      if (error) {
        if (error.code === '23505') return NextResponse.json({ error: 'Cette personne fait déjà partie du cabinet' }, { status: 409 });
        throw error;
      }
      try {
        const { Resend } = await import('resend');
        const resend = new Resend(process.env.RESEND_API_KEY);
        await resend.emails.send({
          from: 'Xyra <notifications@xyraio.fr>', to: email,
          subject: `${String(cab?.nom || 'Votre cabinet').replace(/[\r\n]+/g, ' ')} vous ajoute à son espace cabinet Xyra`,
          html: `<div style="font-family:sans-serif;padding:24px;line-height:1.6"><p>Bonjour,</p><p><strong>${echapHtml(cab?.nom || 'Votre cabinet')}</strong> vous ajoute comme collaborateur sur son espace cabinet Xyra : vous pourrez réviser la comptabilité de ses clients.</p>${lien ? `<p>1. <a href="${lien}">Cliquez ici pour créer votre mot de passe</a>.</p><p>2. Connectez-vous : vous arrivez dans l'espace cabinet.</p>` : `<p><a href="${origine}/cabinet">Ouvrez l'espace cabinet</a> avec votre compte Xyra habituel.</p>`}</div>`,
        });
      } catch { /* le collaborateur est ajoute ; l'email pourra etre renvoye */ }
      return NextResponse.json({ success: true });
    }

    if (body.action === 'immobilisation') {
      // Immobilisations (etape 3d) : le cabinet immobilise une facture, change duree, mode ou comptes d'un bien
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const dossier = await dossierDeLAcces(sb, acces);
      if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
      return actionImmobilisation(sb, String(acces.tenant_id), dossier, { ...body, action: String(body.op || '') });
    }

    if (body.action === 'tva') {
      // TVA et calendrier fiscal (etape 4a) : le cabinet regle, ajuste, depose et valide les declarations
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const dossier = await dossierDeLAcces(sb, acces);
      if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
      if (body.op === 'valider' && acces.mode === 'equipe' && acces.role !== 'expert') return NextResponse.json({ error: "En mode équipe, seul l'expert-comptable valide les déclarations" }, { status: 403 });
      return actionTva(sb, String(acces.tenant_id), dossier, { ...body, action: String(body.op || '') }, { cabinet: { email: moi.email } });
    }

    if (body.action === 'cloture') {
      // Cloture de l'exercice (etape 4b) : le cabinet passe l'inventaire, calcule l'impot et cloture
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const dossier = await dossierDeLAcces(sb, acces);
      if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
      if (body.op === 'cloturer' && acces.mode === 'equipe' && acces.role !== 'expert') return NextResponse.json({ error: "En mode équipe, seul l'expert-comptable clôture l'exercice" }, { status: 403 });
      return actionCloture(sb, String(acces.tenant_id), dossier, { ...body, action: String(body.op || '') }, { cabinet: { email: moi.email } });
    }

    if (body.action === 'ouverture') {
      // Bilan d'ouverture (etape 3e) : le cabinet saisit les soldes de depart et les valide
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const dossier = await dossierDeLAcces(sb, acces);
      if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
      if (body.op === 'valider' && acces.mode === 'equipe' && acces.role !== 'expert') return NextResponse.json({ error: "En mode équipe, seul l'expert-comptable valide le bilan d'ouverture" }, { status: 403 });
      return actionOuverture(sb, String(acces.tenant_id), dossier, { ...body, action: String(body.op || '') }, { cabinet: { email: moi.email } });
    }

    if (['lettrer', 'delettrer', 'rendre_au_robot'].includes(body.action)) {
      // Lettrage (etape 3c) : choix du cabinet, verifies sur la compta recalculee maintenant
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const tenantId = String(acces.tenant_id);
      const dossier = await dossierDeLAcces(sb, acces);
      if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
      const { companyId } = dossier;
      const [ecritures, manuels] = await Promise.all([ecrituresDuDossier(sb, tenantId, companyId), lettragesDuDossier(sb, tenantId, companyId)]);
      const res = lettrer(ecritures, dossier.plan, manuels);
      const compte = String(body.compte || ''), aux = String(body.compte_aux || '');
      const t = res.tiers.find(x => x.compte === compte && x.aux === aux);
      if (!t) return NextResponse.json({ error: 'Compte introuvable' }, { status: 404 });
      const enregistrer = async (type: 'lettrer' | 'delettrer', cles: string[]) => {
        const { error } = await sb.from('lettrages_manuels').insert({ tenant_id: tenantId, company_id: companyId, cabinet_id: acces.cabinet_id, compte, compte_aux: aux || null, type, cles, created_by: moi.userId, created_by_email: moi.email });
        if (error) {
          if (error.code === '42P01' || error.code === 'PGRST205') return NextResponse.json({ error: 'Base de données à mettre à jour (script lettrage de l’étape 3c)' }, { status: 503 });
          throw error;
        }
        return NextResponse.json({ success: true });
      };
      if (body.action === 'lettrer') {
        const cles = Array.isArray(body.cles) ? [...new Set(body.cles.map(String))] as string[] : [];
        if (cles.length < 2 || cles.length > 100) return NextResponse.json({ error: 'Choisissez au moins deux lignes' }, { status: 400 });
        const ouvertes = new Map(t.nonLettrees.map(l => [l.cle, l]));
        if (!cles.every(c => ouvertes.has(c))) return NextResponse.json({ error: 'Une des lignes est déjà reliée ou a changé : rechargez la page' }, { status: 409 });
        const ecart = Math.round(cles.reduce((s, c) => s + ouvertes.get(c)!.montant, 0) * 100) / 100;
        if (ecart !== 0) return NextResponse.json({ error: `Le total doit tomber juste : il reste ${Math.abs(ecart).toFixed(2)} ${ecart > 0 ? 'au débit' : 'au crédit'}` }, { status: 400 });
        return enregistrer('lettrer', cles);
      }
      if (body.action === 'delettrer') {
        const l = t.lettres.find(x => x.lettre === String(body.lettre || ''));
        if (!l) return NextResponse.json({ error: 'Lettre introuvable : rechargez la page' }, { status: 404 });
        if (l.mode === 'manuel') {
          const m = manuels.find(x => x.type === 'lettrer' && x.cles.length === l.cles.length && x.cles.every(c => l.cles.includes(c)));
          if (m?.id) await sb.from('lettrages_manuels').delete().eq('id', m.id).eq('tenant_id', tenantId);
        }
        // Le robot ne relie plus ces lignes entre elles tant que le cabinet ne les lui rend pas
        return enregistrer('delettrer', l.cles);
      }
      // Rendre au robot : les lignes mises a part sur ce compte peuvent de nouveau etre reliees automatiquement
      const ids = manuels.filter(m => m.type === 'delettrer' && m.cles.some(c => t.delettrees.includes(c))).map(m => m.id).filter(Boolean) as string[];
      if (ids.length) await sb.from('lettrages_manuels').delete().eq('tenant_id', tenantId).in('id', ids);
      return NextResponse.json({ success: true, rendues: ids.length });
    }

    const ACTIONS_ECHANGES = ['creer_demande', 'demander_pieces_manquantes', 'repondre', 'resoudre', 'annuler_demande', 'relancer', 'demandes_auto', 'valider_mois', 'annuler_mois', 'viser_bilan', 'retirer_visa'];
    if (ACTIONS_ECHANGES.includes(body.action)) {
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const tenantId = String(acces.tenant_id);
      const dossier = await dossierDeLAcces(sb, acces);
      if (!dossier) return NextResponse.json({ error: 'Société introuvable' }, { status: 404 });
      const { companyId } = dossier;
      const auteur = { type: 'cabinet' as const, id: moi.userId, email: moi.email };
      const expert = acces.role === 'expert';

      if (body.action === 'creer_demande') {
        const type = ['piece', 'question', 'note'].includes(body.type) ? body.type : 'question';
        const titre = String(body.titre || '').trim();
        if (titre.length < 3) return NextResponse.json({ error: 'Indiquez ce que vous demandez' }, { status: 400 });
        let objetType: 'aucun' | 'ecriture' | 'note_frais' = 'aucun', objetId: string | null = null;
        if (body.objet_type === 'ecriture' || body.objet_type === 'note_frais') {
          const table = body.objet_type === 'ecriture' ? 'ecritures_comptables' : 'notes_frais';
          if (!UUID_RE.test(String(body.objet_id || ''))) return NextResponse.json({ error: 'Élément introuvable' }, { status: 404 });
          const { data: o } = await duDossier(sb.from(table).select('id').eq('id', body.objet_id).eq('tenant_id', tenantId), companyId).maybeSingle();
          if (!o) return NextResponse.json({ error: 'Élément introuvable' }, { status: 404 });
          objetType = body.objet_type; objetId = String(o.id);
        }
        const d = await creerDemande(sb, { tenantId, companyId, accesId: String(acces.id), cabinetId: String(acces.cabinet_id), type, visibilite: body.visibilite === 'interne' ? 'interne' : 'client', objetType, objetId, titre, texte: body.texte ? String(body.texte) : null, auteur });
        if (!d) return NextResponse.json({ error: 'Une demande est déjà ouverte sur cet élément' }, { status: 409 });
        if (fichier) await ajouterMessage(sb, d, auteur, null, await deposerFichier(sb, tenantId, fichier));
        return NextResponse.json({ success: true, demande: d });
      }

      if (body.action === 'demander_pieces_manquantes') {
        const nb = await demanderPiecesManquantes(sb, { tenantId, companyId, accesId: String(acces.id), cabinetId: String(acces.cabinet_id), auteur });
        return NextResponse.json({ success: true, creees: nb });
      }

      if (body.action === 'relancer') {
        const r = await relancer(sb, tenantId, companyId, true);
        if (!r.envoye) return NextResponse.json({ error: r.raison }, { status: 409 });
        return NextResponse.json({ success: true, nb: r.nb });
      }

      if (body.action === 'demandes_auto') {
        const { error } = await sb.from('cabinet_acces').update({ demandes_auto: body.actif === true || body.actif === 'true' }).eq('id', acces.id);
        if (error) throw error;
        return NextResponse.json({ success: true });
      }

      if (['repondre', 'resoudre', 'annuler_demande'].includes(body.action)) {
        if (!UUID_RE.test(String(body.demande_id || ''))) return NextResponse.json({ error: 'Demande introuvable' }, { status: 404 });
        const { data: d } = await duDossier(sb.from('cabinet_demandes').select('*').eq('id', body.demande_id).eq('tenant_id', tenantId), companyId).maybeSingle();
        if (!d) return NextResponse.json({ error: 'Demande introuvable' }, { status: 404 });
        if (body.action === 'repondre') {
          const texte = String(body.texte || '').trim();
          if (!texte && !fichier) return NextResponse.json({ error: 'Écrivez un message ou joignez un fichier' }, { status: 400 });
          if (['resolue', 'annulee'].includes(d.statut)) await sb.from('cabinet_demandes').update({ statut: 'ouverte', resolu_le: null, resolu_par_email: null }).eq('id', d.id);
          await ajouterMessage(sb, { ...d, statut: ['resolue', 'annulee'].includes(d.statut) ? 'ouverte' : d.statut }, auteur, texte || null, fichier ? await deposerFichier(sb, tenantId, fichier) : null);
          return NextResponse.json({ success: true });
        }
        if (['resolue', 'annulee'].includes(d.statut)) return NextResponse.json({ error: 'Demande déjà fermée' }, { status: 409 });
        const statut = body.action === 'resoudre' ? 'resolue' : 'annulee';
        const { error } = await sb.from('cabinet_demandes').update({ statut, resolu_le: maintenant, resolu_par_email: moi.email, updated_at: maintenant }).eq('id', d.id);
        if (error) throw error;
        await sb.from('cabinet_messages').insert({ demande_id: d.id, tenant_id: tenantId, auteur_type: 'cabinet', auteur_id: moi.userId, auteur_email: moi.email, texte: statut === 'resolue' ? 'Demande marquée comme résolue.' : 'Demande annulée.' });
        return NextResponse.json({ success: true });
      }

      // Validation du mois et visa du bilan : expert uniquement, etat recalcule cote serveur
      if (!expert) return NextResponse.json({ error: "Réservé à l'expert-comptable" }, { status: 403 });
      const mois = body.action === 'valider_mois' || body.action === 'annuler_mois';
      const periode = String(body.periode || '');
      if (mois ? !PERIODE_RE.test(periode) : !/^\d{4}$/.test(periode)) return NextResponse.json({ error: mois ? 'Période invalide (AAAA-MM)' : 'Exercice invalide' }, { status: 400 });
      const type = mois ? 'mois' : 'bilan';
      const filtre = (q: any) => duDossier(q, companyId); // eslint-disable-line @typescript-eslint/no-explicit-any
      const { data: existant } = await filtre(sb.from('revision_visas').select('*').eq('tenant_id', tenantId).eq('type', type).eq('periode', periode)).maybeSingle();
      if (body.action === 'annuler_mois' || body.action === 'retirer_visa') {
        if (!existant) return NextResponse.json({ error: 'Rien à retirer' }, { status: 404 });
        const { error } = await sb.from('revision_visas').delete().eq('id', existant.id);
        if (error) throw error;
        return NextResponse.json({ success: true });
      }
      const an = await analyserDossier(sb, tenantId, dossier);
      let empreinte: string;
      if (mois) {
        const e = etatMois({ ecritures: an.ecritures, anomalies: an.anomalies, periode, plan: dossier.plan, periodesVerrouillees: an.verrous, visa: existant });
        if (!e.peutValider) return NextResponse.json({ error: e.raisons[0] || 'Mois déjà validé' }, { status: 409 });
        empreinte = e.empreinte;
      } else {
        const annee = Number(periode);
        const { cycles } = await cyclesDuDossier(sb, tenantId, dossier, an, { annee, mode: acces.mode, role: acces.role, userId: moi.userId });
        const e = etatBilan({ ecritures: an.ecritures, anomalies: an.anomalies, annee, aujourdhui: an.jour, periodesVerrouillees: an.verrous, cycles, visa: existant });
        if (!e.peutViser) return NextResponse.json({ error: e.conditions.find(c => !c.ok)?.detail || 'Bilan déjà visé', conditions: e.conditions }, { status: 409 });
        empreinte = e.empreinte;
      }
      const ligne = { tenant_id: tenantId, company_id: companyId, cabinet_id: acces.cabinet_id, type, periode, empreinte, valide_par: moi.userId, valide_par_email: moi.email, valide_le: maintenant };
      const { error } = existant ? await sb.from('revision_visas').update(ligne).eq('id', existant.id) : await sb.from('revision_visas').insert(ligne);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (body.action === 'marquer_vu') {
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const { error } = await sb.from('cabinet_visites').upsert({ acces_id: acces.id, user_id: moi.userId, vu_le: maintenant }, { onConflict: 'acces_id,user_id' });
      if (error) throw error;
      return NextResponse.json({ success: true, vu_le: maintenant, jour: aujourdhui() });
    }

    return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
  } catch (e) {
    const err = e as { statut?: number; message?: string };
    if (err?.statut === 400) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('cabinet POST', body.action, e);
    return NextResponse.json({ error: 'Enregistrement impossible pour le moment' }, { status: 500 });
  }
}
