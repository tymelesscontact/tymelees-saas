import { NextRequest, NextResponse } from 'next/server';
import { envoyerRelancesEssai } from '../../lib/relancesEssai';

export const dynamic = 'force-dynamic';

// Declenchement manuel des relances d'essai (meme logique que le cron quotidien,
// chaque relance ne part qu'une fois par client).
export async function POST(req: NextRequest) {
  const cronOk = !!process.env.CRON_SECRET && req.headers.get('authorization') === `Bearer ${process.env.CRON_SECRET}`;
  if (!cronOk) {
    return NextResponse.json({ error: 'non_autorise' }, { status: 401 });
  }

  try {
    const { createClient } = await import('@supabase/supabase-js');
    const sb = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const resultat = await envoyerRelancesEssai(sb);
    return NextResponse.json({ message: `${resultat.envoyes} email(s) envoyé(s)`, count: resultat.envoyes, ...resultat });
  } catch (error: unknown) {
    console.error('Trial ending email error:', error);
    const message = error instanceof Error ? error.message : 'erreur';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
