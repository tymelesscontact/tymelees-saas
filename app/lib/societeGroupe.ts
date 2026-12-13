// Rattachement d'une fiche (client, fournisseur...) a une societe du groupe (Multi-Societes).
// company_id = null  -> fiche partagee : visible dans toutes les societes du groupe.
// company_id = UUID  -> fiche propre a cette societe ; l'UUID doit appartenir au compte Xyra appelant.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function rattachementValide(sb: any, tenantId: string, companyId: unknown): Promise<{ ok: true; valeur: string | null } | { ok: false }> {
  if (companyId === null || companyId === undefined || companyId === '') return { ok: true, valeur: null };
  if (typeof companyId !== 'string' || !UUID_RE.test(companyId)) return { ok: false };
  const { data } = await sb.from('companies').select('id').eq('id', companyId).eq('tenant_id', tenantId).maybeSingle();
  return data ? { ok: true, valeur: companyId } : { ok: false };
}
