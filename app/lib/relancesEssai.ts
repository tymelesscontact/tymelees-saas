import type { SupabaseClient } from '@supabase/supabase-js';
import { PLAN_PRIX, PLAN_LABELS, normaliserPlan } from './plans';

// Relances automatiques des essais gratuits (appelees chaque matin par /api/cron/quotidien) :
//  - 'j-2'  : l'essai se termine dans 2 jours ou moins ;
//  - 'j+3'  : l'essai est termine depuis 3 jours (compte et donnees conserves) ;
//  - 'j+14' : derniere relance, 14 jours apres la fin.
// Chaque etape part une seule fois par client : elle est notee dans tenants.relances_essai.
// Sans cette colonne (base pas encore migree), rien n'est envoye.
// L'editeur recoit une copie de chaque email.
// Sur la base TEST, tous les emails partent uniquement a l'editeur.

const JOUR = 24 * 60 * 60 * 1000;
const PROJET_TEST = 'dqnqssezkvfbizkbaeeu';
const ETAPES = ['j-2', 'j+3', 'j+14'] as const;
type Etape = typeof ETAPES[number];

type TenantEssai = {
  id: string;
  societe: string | null;
  email: string | null;
  prenom: string | null;
  plan: string | null;
  plan_price: number | null;
  pays: string | null;
  trial_ends_at: string;
  relances_essai: string[] | null;
};

function etapeDue(finEssai: number, maintenant: number): Etape | null {
  const ecart = finEssai - maintenant;
  if (ecart > 0 && ecart <= 2 * JOUR) return 'j-2';
  const depuis = maintenant - finEssai;
  if (depuis >= 14 * JOUR && depuis < 30 * JOUR) return 'j+14';
  if (depuis >= 3 * JOUR && depuis < 14 * JOUR) return 'j+3';
  return null;
}

function contenu(etape: Etape, t: TenantEssai, lien: string) {
  const plan = normaliserPlan(t.plan || 'starter');
  const prix = Number(t.plan_price || PLAN_PRIX[plan] || 0);
  const nomPlan = PLAN_LABELS[plan] || plan;
  const anglais = /united|canada|kingdom|usa|states/i.test(t.pays || '');
  const qui = t.prenom || t.societe || '';
  const finFr = new Date(t.trial_ends_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });
  const finEn = new Date(t.trial_ends_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });

  const textes = anglais ? {
    'j-2': { sujet: 'Your Xyra trial ends in 2 days', titre: `Your free trial ends on ${finEn}`, corps: 'Keep all your tools and data by activating your subscription now. It only takes a minute.' },
    'j+3': { sujet: 'Your Xyra account is waiting for you', titre: 'Your trial has ended, your data is safe', corps: 'Everything you set up during your trial is still there. Activate your subscription to pick up right where you left off.' },
    'j+14': { sujet: 'Last reminder: your Xyra account', titre: 'Your Xyra account is still waiting', corps: 'Your data is still kept. Activate your subscription whenever you are ready to get back to work.' },
  } : {
    'j-2': { sujet: 'Votre essai Xyra se termine dans 2 jours', titre: `Votre essai gratuit se termine le ${finFr}`, corps: 'Gardez tous vos outils et vos données en activant votre abonnement dès maintenant. Cela prend une minute.' },
    'j+3': { sujet: 'Votre compte Xyra vous attend', titre: 'Votre essai est terminé, vos données sont conservées', corps: 'Tout ce que vous avez préparé pendant l’essai est toujours là. Activez votre abonnement pour reprendre exactement où vous en étiez.' },
    'j+14': { sujet: 'Dernier rappel : votre compte Xyra', titre: 'Votre compte Xyra vous attend toujours', corps: 'Vos données sont toujours conservées. Activez votre abonnement quand vous êtes prêt à reprendre.' },
  };
  const t2 = textes[etape];
  const bonjour = anglais ? `Hello${qui ? ' ' + qui : ''},` : `Bonjour${qui ? ' ' + qui : ''},`;
  const bouton = anglais ? `Activate my subscription (${prix} €/month — ${nomPlan})` : `Activer mon abonnement (${prix} €/mois — ${nomPlan})`;
  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1a1a1a;">
  <p style="font-size:15px;">${esc(bonjour)}</p>
  <h2 style="font-size:19px;margin:16px 0 8px;">${esc(t2.titre)}</h2>
  <p style="font-size:14px;line-height:1.6;">${esc(t2.corps)}</p>
  <p style="margin:24px 0;"><a href="${lien}" style="background:#C9A84C;color:#000;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block;">${esc(bouton)}</a></p>
  <p style="font-size:12px;color:#777;">${anglais ? 'Log in to your Xyra space: the button to activate your subscription appears right away.' : 'Connectez-vous à votre espace Xyra : le bouton pour activer l’abonnement s’affiche tout de suite.'}</p>
</div>`;
  return { sujet: t2.sujet, html };
}

export async function envoyerRelancesEssai(sb: SupabaseClient): Promise<{ envoyes: number; details: string[]; erreur?: string }> {
  const { data, error } = await sb.from('tenants')
    .select('id,societe,email,prenom,plan,plan_price,pays,trial_ends_at,relances_essai')
    .eq('statut', 'essai')
    .not('trial_ends_at', 'is', null);
  if (error) return { envoyes: 0, details: [], erreur: 'relances non envoyees : ' + error.message };

  let editeur = process.env.OWNER_EMAIL || null;
  if (!editeur) {
    const { data: compteEditeur } = await sb.from('tenants').select('email').eq('plan', 'owner').limit(1).maybeSingle();
    editeur = compteEditeur?.email || null;
  }
  const baseTest = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').includes(PROJET_TEST);
  const site = process.env.NEXT_PUBLIC_SITE_URL || 'https://xyraio.fr';
  const lien = `${site}/login`;
  const maintenant = Date.now();

  const { Resend } = await import('resend');
  const resend = new Resend(process.env.RESEND_API_KEY);

  let envoyes = 0;
  const details: string[] = [];
  for (const t of (data || []) as TenantEssai[]) {
    if (!t.email) continue;
    const etape = etapeDue(new Date(t.trial_ends_at).getTime(), maintenant);
    const deja = t.relances_essai || [];
    if (!etape || deja.includes(etape)) continue;

    const { sujet, html } = contenu(etape, t, lien);
    const destinataire = baseTest ? editeur : t.email;
    if (!destinataire) continue;
    const { error: errEnvoi } = await resend.emails.send({
      from: 'Xyra <notifications@xyraio.fr>',
      to: destinataire,
      ...(editeur && !baseTest ? { bcc: editeur } : {}),
      subject: baseTest ? `[TEST → ${t.email}] ${sujet}` : sujet,
      html,
    });
    if (errEnvoi) { details.push(`${t.email} ${etape} : echec ${errEnvoi.message}`); continue; }

    // Les etapes precedentes sont marquees aussi : jamais de j+3 apres un j+14.
    const faites = Array.from(new Set([...deja, ...ETAPES.slice(0, ETAPES.indexOf(etape) + 1)]));
    await sb.from('tenants').update({ relances_essai: faites }).eq('id', t.id);
    envoyes++;
    details.push(`${t.email} ${etape}`);
  }
  return { envoyes, details };
}
