import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '../../lib/supabaseServer';
import { tout, duDossier, PERIODE_RE, UUID_RE } from '../../lib/comptaEnregistree';
import { personneConnectee, situation, avecNoms, accesDuDossier, ecrituresDuDossier, periodesDuDossier, revueDossier, derniereVisite, dossierDeLAcces, aujourdhui } from '../../lib/cabinet';
import { balanceMensuelle, grandLivre, fecDepuisBase } from '../../lib/revision';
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
    if (action === 'moi') return NextResponse.json({ email: moi.email, ...(await situation(sb, moi)) });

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
          const r = await revueDossier(sb, a.tenant_id, dossier, await derniereVisite(sb, a.id, moi.userId));
          clients.push({ id: a.id, entreprise: a.entreprise, societe: a.societe, accepte_le: a.accepte_le, devise: r.devise, nbEcritures: r.nbEcritures, resume: r.resume, avancement: r.avancement, nouveautes: r.nouveautes.nb, depuis: r.nouveautes.depuis });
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
      return NextResponse.json({ acces: { id: acces.id, entreprise: noms.entreprise, societe: noms.societe, accepte_le: acces.accepte_le }, ...(await revueDossier(sb, tenantId, dossier, depuis)) });
    }

    if (action === 'ecritures') {
      const periode = searchParams.get('periode') || '';
      if (!PERIODE_RE.test(periode)) return NextResponse.json({ error: 'Période invalide (AAAA-MM)' }, { status: 400 });
      const ecritures = await tout(() => duDossier(sb.from('ecritures_comptables').select('*, lignes_ecriture(*)').eq('tenant_id', tenantId).eq('periode', periode), companyId).order('date_ecriture').order('id'), 500);
      return NextResponse.json({ ecritures });
    }

    if (action === 'balance') return NextResponse.json(balanceMensuelle(await ecrituresDuDossier(sb, tenantId, companyId), anneeDe(searchParams.get('annee'))));

    if (action === 'grandlivre') {
      const compte = searchParams.get('compte');
      return NextResponse.json({ comptes: grandLivre(await ecrituresDuDossier(sb, tenantId, companyId), anneeDe(searchParams.get('annee')), compte && /^\d{3,10}$/.test(compte) ? compte : null) });
    }

    if (action === 'fec' || action === 'fec_zip') {
      const annee = anneeDe(searchParams.get('annee'));
      const [ecritures, periodes, ident] = await Promise.all([ecrituresDuDossier(sb, tenantId, companyId), periodesDuDossier(sb, tenantId, companyId), sirenDuDossier(sb, tenantId, companyId)]);
      const verrouLe = new Map(periodes.filter(p => p.statut === 'verrouillee' && p.verrouillee_le).map(p => [String(p.periode), String(p.verrouillee_le).slice(0, 10)]));
      const fec = fecDepuisBase(ecritures, annee, verrouLe, ident.siren, dossier.plan, ident.nom);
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
  const body = await req.json().catch(() => ({}));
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

    if (body.action === 'marquer_vu') {
      const acces = await accesDuDossier(sb, moi, body.acces_id);
      if (!acces) return NextResponse.json({ error: 'Dossier introuvable' }, { status: 404 });
      const { error } = await sb.from('cabinet_visites').upsert({ acces_id: acces.id, user_id: moi.userId, vu_le: maintenant }, { onConflict: 'acces_id,user_id' });
      if (error) throw error;
      return NextResponse.json({ success: true, vu_le: maintenant, jour: aujourdhui() });
    }

    return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
  } catch (e) {
    console.error('cabinet POST', body.action, e);
    return NextResponse.json({ error: 'Enregistrement impossible pour le moment' }, { status: 500 });
  }
}
