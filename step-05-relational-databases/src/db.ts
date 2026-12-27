import pg from "pg";

/**
 * Run one database operation with a dedicated Postgres connection.
 *
 * Step 05 opens a client per tool call and closes it in `finally`. No client
 * lives at module level and nothing is kept in the Worker's memory between
 * requests. Step 06 swaps this connection source for Cloudflare Hyperdrive
 * and adds pooling and tenant-scoped transactions without changing the tools.
 */
export async function withDb<T>(env: Env, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });

  let closing = false;
  // Attach the listener before connect(): an emitted 'error' with no listener
  // would crash the request as an unhandled error. Log only the message, never
  // the connection string, and stay quiet about the expected close during end().
  client.on("error", (err) => {
    if (!closing) console.error("Neon client error:", err.message);
  });

  try {
    await client.connect();
    return await fn(client);
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}

/** Small typed wrapper so call sites read clearly and always pass parameters separately. */
export async function rows<T extends pg.QueryResultRow>(
  client: pg.Client,
  sql: string,
  params: readonly unknown[] = []
): Promise<T[]> {
  const result = await client.query<T>(sql, [...params]);
  return result.rows;
}
