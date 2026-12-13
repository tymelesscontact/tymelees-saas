import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// Pose le jeton Supabase en cookie HttpOnly (illisible en JavaScript, donc
// pas volable par une faille XSS) au lieu du document.cookie/localStorage
// cote client utilise auparavant.
// Identifiant utilisateur (sub) contenu dans un jeton, meme expire. Sert seulement a
// comparer avec le nouveau jeton, lui verifie par Supabase.
function utilisateurDuJeton(jeton: string): string | null {
  try {
    const charge = jeton.split('.')[1];
    const json = JSON.parse(Buffer.from(charge.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof json.sub === 'string' ? json.sub : null;
  } catch { return null; }
}

export async function POST(req: NextRequest) {
  const { token, renouveler } = await req.json();
  if (!token) return NextResponse.json({ error: 'Jeton manquant' }, { status: 400 });

  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });

  // Renouvellement automatique (RenouvelerSession) : uniquement si l'utilisateur est deja
  // connecte (cookie present, meme expire) et pour le meme compte. Apres une deconnexion
  // (cookie efface), rien n'est repose : on ne reconnecte jamais quelqu'un tout seul.
  if (renouveler) {
    const ancien = req.cookies.get('sb-access-token')?.value;
    if (!ancien || utilisateurDuJeton(ancien) !== data.user.id) {
      return NextResponse.json({ error: 'Aucune session a renouveler' }, { status: 401 });
    }
    if (ancien === token) return NextResponse.json({ success: true, inchange: true });
  }

  const reponse = NextResponse.json({ success: true });
  reponse.cookies.set('sb-access-token', token, {
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
    sameSite: 'lax',
    httpOnly: true,
    secure: true,
  });
  return reponse;
}

export async function DELETE() {
  const reponse = NextResponse.json({ success: true });
  reponse.cookies.set('sb-access-token', '', {
    path: '/',
    maxAge: 0,
    sameSite: 'lax',
    httpOnly: true,
    secure: true,
  });
  return reponse;
}
