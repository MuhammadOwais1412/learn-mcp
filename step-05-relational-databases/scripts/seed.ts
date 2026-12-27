import pg from "pg";
import { copyDemoData } from "../src/seed.ts";

/**
 * Copy the sample sales data into one company's organization id.
 *
 * Usage: npm run db:seed -- --org <organizationId>
 *        node --env-file=.env.step-05 scripts/seed.ts --org <organizationId>
 */
function parseOrgId(args: string[]): string | undefined {
  const index = args.indexOf("--org");
  if (index >= 0) return args[index + 1];
  const inline = args.find((arg) => arg.startsWith("--org="));
  return inline?.slice("--org=".length);
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Add it to .dev.vars (local) or the environment.");
  }
  if (url === process.env.TEST_DATABASE_URL) {
    throw new Error("DATABASE_URL is the test database. Seed a dev or step branch instead.");
  }

  const orgId = parseOrgId(process.argv.slice(2));
  if (!orgId) {
    throw new Error("Missing --org <organizationId>. Find your organization id with cf d1 query (see NOTES.md).");
  }

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10000 });
  client.on("error", (err) => console.error("Neon client error:", err.message));
  try {
    await client.connect();
    const counts = await copyDemoData(client, orgId);
    console.log(`Seed complete for company ${orgId}:`);
    console.log(`  categories: ${counts.categories} added`);
    console.log(`  customers: ${counts.customers} added`);
    console.log(`  products: ${counts.products} added`);
    console.log(`  orders: ${counts.orders} added`);
    console.log(`  order_items: ${counts.orderItems} added`);
    if (counts.flatSales > 0) {
      console.log(`  staging.flat_sales: ${counts.flatSales} rows added`);
    } else {
      console.log("  staging.flat_sales: already present, skipped");
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
