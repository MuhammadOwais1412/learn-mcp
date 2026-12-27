import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { applyMigrations, type SqlMigration } from "../src/migrate.ts";

/**
 * Apply the numbered SQL files in db/migrations/ to DATABASE_URL in order.
 * Re-running applies nothing already recorded in schema_migrations.
 *
 * Usage: npm run db:migrate
 *        node --env-file=.env.step-05 scripts/migrate.ts   (a named branch)
 */
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Add it to .dev.vars (local) or the environment.");
  }
  if (url === process.env.TEST_DATABASE_URL) {
    throw new Error("DATABASE_URL is the test database. Run migrations against a dev or step branch instead.");
  }

  const migrationsDir = resolve(import.meta.dirname, "..", "db", "migrations");
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
  const migrations: SqlMigration[] = [];
  for (const name of files) {
    migrations.push({ name, sql: await readFile(resolve(migrationsDir, name), "utf8") });
  }

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10000 });
  client.on("error", (err) => console.error("Neon client error:", err.message));
  try {
    await client.connect();
    const result = await applyMigrations(client, migrations);
    if (result.applied.length === 0) {
      console.log(`Nothing to apply. ${result.skipped.length} migrations already applied.`);
    } else {
      console.log(`Applied ${result.applied.length} migrations:`);
      for (const name of result.applied) console.log(`  + ${name}`);
    }
    if (result.skipped.length > 0 && result.applied.length > 0) {
      console.log(`${result.skipped.length} migrations already applied, skipped.`);
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
