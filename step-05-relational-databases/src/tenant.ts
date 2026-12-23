/**
 * Who is calling, and for which company.
 *
 * The user and company come from the verified access token, never from tool
 * input. The role is read from the member table on every request, so a
 * removal or demotion takes effect on the caller's next call.
 */
export interface Tenant {
  userId: string;
  orgId: string;
  role: string;
}

export async function resolveTenant(
  env: Env,
  claims: Record<string, unknown>
): Promise<Tenant | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
  if (!userId || !orgId) return null;

  const membership = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE organizationId = ? AND userId = ?"
  )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership) return null;

  return { userId, orgId, role: membership.role };
}
