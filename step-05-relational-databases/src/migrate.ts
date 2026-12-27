import type { Client } from "pg";

export interface SqlMigration {
  /** File name, stored in schema_migrations, e.g. 0001_create_staging_flat_sales.sql */
  name: string;
  /** SQL statements for this migration, applied in one transaction. */
  sql: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Apply numbered SQL migrations in name order and record each one once in
 * schema_migrations. Each unnamed migration runs inside its own transaction:
 * if any statement fails, the whole file rolls back and nothing is recorded.
 *
 * Migration files must not contain BEGIN/COMMIT: the runner owns the
 * transaction around each file.
 */
export async function applyMigrations(
  client: Client,
  migrations: readonly SqlMigration[]
): Promise<MigrationResult> {
  const sorted = [...migrations].sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set<string>();
  for (const migration of sorted) {
    if (seen.has(migration.name)) {
      throw new Error(`Duplicate migration name: ${migration.name}`);
    }
    seen.add(migration.name);
  }

  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`
  );

  const existing = await client.query<{ name: string }>("SELECT name FROM schema_migrations");
  const alreadyApplied = new Set(existing.rows.map((row) => row.name));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of sorted) {
    if (alreadyApplied.has(migration.name)) {
      skipped.push(migration.name);
      continue;
    }

    await client.query("BEGIN");
    try {
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [migration.name]);
      await client.query("COMMIT");
      applied.push(migration.name);
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // The original failure is the useful one; a broken connection is logged
        // by the client error listener.
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Migration ${migration.name} failed and was rolled back: ${message}`, {
        cause: error,
      });
    }
  }

  return { applied, skipped };
}
