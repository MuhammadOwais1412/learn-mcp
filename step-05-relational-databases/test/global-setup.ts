import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { applyMigrations, type SqlMigration } from "../src/migrate";

// Runs in Node before the Workers test files. The test run owns the database
// at TEST_DATABASE_URL: it empties the schemas this project creates and applies
// the real migrations, so every test starts from the same known schema and
// sample data. It refuses to touch the dev/production database.
export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Add it to .dev.vars (a Neon branch named test) or the environment before running tests."
    );
  }
  if (url === process.env.DATABASE_URL) {
    throw new Error(
      "TEST_DATABASE_URL must point at a separate database from DATABASE_URL, so tests never wipe dev or production data."
    );
  }

  const migrationsDir = resolve(import.meta.dirname, "..", "db", "migrations");
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const migrations: SqlMigration[] = [];
  for (const name of files) {
    migrations.push({ name, sql: await readFile(resolve(migrationsDir, name), "utf8") });
  }

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10000 });
  client.on("error", (err) => console.error("Test database client error:", err.message));
  try {
    await client.connect();
    // Start from an empty schema so leftover objects from an old step can never
    // make a migration appear to pass.
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE");
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
    const result = await applyMigrations(client, migrations);
    console.log(`Test database ready: applied ${result.applied.length} migrations.`);
  } finally {
    await client.end().catch(() => {});
  }
}
