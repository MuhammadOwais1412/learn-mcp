import { describe, it, expect } from "vitest";
import { applyMigrations, type SqlMigration } from "../src/migrate";
import { describeSchema } from "../src/sales";
import { withTestDb, testEnv, cleanupOrg } from "./helpers";
import m1 from "../db/migrations/0001_create_staging_flat_sales.sql?raw";
import m2 from "../db/migrations/0002_first_normal_form.sql?raw";
import m3 from "../db/migrations/0003_second_normal_form.sql?raw";
import m4 from "../db/migrations/0004_third_normal_form.sql?raw";

const realMigrations: SqlMigration[] = [
  { name: "0001_create_staging_flat_sales.sql", sql: m1 },
  { name: "0002_first_normal_form.sql", sql: m2 },
  { name: "0003_second_normal_form.sql", sql: m3 },
  { name: "0004_third_normal_form.sql", sql: m4 },
];

describe("Migration runner", () => {
  it("records the four numbered migrations in order and skips them on a second run", async () => {
    await withTestDb(async (client) => {
      const recorded = await client.query<{ name: string }>(
        "SELECT name FROM schema_migrations ORDER BY name"
      );
      expect(recorded.rows.map((row) => row.name)).toEqual(realMigrations.map((m) => m.name));

      const second = await applyMigrations(client, realMigrations);
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(realMigrations.map((m) => m.name));
    });
  });

  it("rolls back a failing migration and does not record it", async () => {
    await withTestDb(async (client) => {
      const before = await client.query<{ count: number }>(
        "SELECT COUNT(*)::integer AS count FROM schema_migrations"
      );
      const broken: SqlMigration = {
        name: "9999_broken_test.sql",
        sql: "CREATE TABLE public.should_not_exist (id integer); SELECT 1 / 0;",
      };

      await expect(applyMigrations(client, [broken])).rejects.toThrow(/9999_broken_test\.sql/);

      const table = await client.query<{ reg: string | null }>(
        "SELECT to_regclass('public.should_not_exist')::text AS reg"
      );
      expect(table.rows[0].reg).toBeNull();

      const after = await client.query<{ count: number }>(
        "SELECT COUNT(*)::integer AS count FROM schema_migrations"
      );
      expect(after.rows[0].count).toBe(before.rows[0].count);

      const recorded = await client.query<{ name: string }>(
        "SELECT name FROM schema_migrations WHERE name = '9999_broken_test.sql'"
      );
      expect(recorded.rows).toEqual([]);
    });
  });

  it("rejects duplicate migration names", async () => {
    await withTestDb(async (client) => {
      await expect(
        applyMigrations(client, [
          { name: "duplicate.sql", sql: "SELECT 1" },
          { name: "duplicate.sql", sql: "SELECT 2" },
        ])
      ).rejects.toThrow(/Duplicate migration name/);
    });
  });
});

describe("Normalized schema", () => {
  it("leaves staging.flat_sales plus the five normalized tables and no scratch tables", async () => {
    await withTestDb(async (client) => {
      const staging = await client.query<{ name: string | null }>(
        "SELECT to_regclass('staging.flat_sales')::text AS name"
      );
      expect(staging.rows[0].name).toBe("staging.flat_sales");

      for (const scratch of [
        "staging.sales_1nf",
        "staging.orders_2nf",
        "staging.products_2nf",
        "staging.order_items_2nf",
      ]) {
        const table = await client.query<{ name: string | null }>(
          "SELECT to_regclass($1)::text AS name",
          [scratch]
        );
        expect(table.rows[0].name, scratch).toBeNull();
      }

      const counts = await client.query<{
        flat_rows: number;
        customers: number;
        categories: number;
        products: number;
        orders: number;
        order_items: number;
      }>(`SELECT
           (SELECT COUNT(*)::integer FROM staging.flat_sales WHERE org_id = 'demo') AS flat_rows,
           (SELECT COUNT(*)::integer FROM customers WHERE org_id = 'demo') AS customers,
           (SELECT COUNT(*)::integer FROM categories WHERE org_id = 'demo') AS categories,
           (SELECT COUNT(*)::integer FROM products WHERE org_id = 'demo') AS products,
           (SELECT COUNT(*)::integer FROM orders WHERE org_id = 'demo') AS orders,
           (SELECT COUNT(*)::integer FROM order_items WHERE org_id = 'demo') AS order_items`);
      expect(counts.rows[0]).toEqual({
        flat_rows: 34,
        customers: 6,
        categories: 4,
        products: 10,
        orders: 24,
        order_items: 37,
      });
    });
  });

  it("moved repeated customer facts into customers and chose the latest city for the inconsistent customer", async () => {
    await withTestDb(async (client) => {
      const normalized = await client.query<{ city: string }>(
        "SELECT city FROM customers WHERE org_id = 'demo' AND customer_id = 'CUST-002'"
      );
      expect(normalized.rows).toEqual([{ city: "Dallas" }]);

      const flatCities = await client.query<{ customer_city: string }>(
        "SELECT DISTINCT customer_city FROM staging.flat_sales WHERE org_id = 'demo' AND customer_id = 'CUST-002' ORDER BY customer_city"
      );
      expect(flatCities.rows.map((row) => row.customer_city)).toEqual(["Austin", "Dallas"]);
    });
  });

  it("describes columns, types, primary keys and foreign keys without sample rows", async () => {
    const schema = await describeSchema(testEnv);
    expect(schema.tables.map((table) => table.name)).toEqual([
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
    ]);

    const byName = new Map(schema.tables.map((table) => [table.name, table]));
    const customers = byName.get("customers")!;
    expect(customers.primaryKey).toEqual(["org_id", "customer_id"]);
    expect(customers.foreignKeys).toEqual([]);
    expect(customers.columns.find((column) => column.name === "email")).toEqual({
      name: "email",
      dataType: "text",
      nullable: false,
      defaultValue: null,
    });

    const categories = byName.get("categories")!;
    expect(categories.primaryKey).toEqual(["org_id", "category_id"]);

    const products = byName.get("products")!;
    expect(products.primaryKey).toEqual(["org_id", "product_id"]);
    expect(products.columns.find((column) => column.name === "list_price")?.dataType).toBe(
      "numeric(10,2)"
    );
    expect(products.foreignKeys).toEqual([
      {
        columns: ["org_id", "category_id"],
        referencesTable: "categories",
        referencesColumns: ["org_id", "category_id"],
      },
    ]);

    const orders = byName.get("orders")!;
    expect(orders.primaryKey).toEqual(["org_id", "order_id"]);
    expect(orders.foreignKeys).toEqual([
      {
        columns: ["org_id", "customer_id"],
        referencesTable: "customers",
        referencesColumns: ["org_id", "customer_id"],
      },
    ]);

    const orderItems = byName.get("order_items")!;
    expect(orderItems.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    expect(orderItems.columns.find((column) => column.name === "unit_price")?.dataType).toBe(
      "numeric(10,2)"
    );
    expect(orderItems.foreignKeys).toHaveLength(2);
    expect(orderItems.foreignKeys).toEqual(
      expect.arrayContaining([
        {
          columns: ["org_id", "order_id"],
          referencesTable: "orders",
          referencesColumns: ["org_id", "order_id"],
        },
        {
          columns: ["org_id", "product_id"],
          referencesTable: "products",
          referencesColumns: ["org_id", "product_id"],
        },
      ])
    );

    // Every key carries org_id, so no row can point at another company's row.
    for (const table of schema.tables) {
      expect(table.primaryKey[0]).toBe("org_id");
      for (const fk of table.foreignKeys) {
        expect(fk.columns).toContain("org_id");
        expect(fk.referencesColumns).toContain("org_id");
      }
    }

    // No sample values are returned by describe_schema.
    const serialized = JSON.stringify(schema);
    expect(serialized).not.toContain("Standing Desk");
    expect(serialized).not.toContain("Ava Thompson");
  });
});

describe("Seed copy", () => {
  it("copies the demo data into another company idempotently", async () => {
    const orgId = `org_seed_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      try {
        const { copyDemoData } = await import("../src/seed");
        const first = await copyDemoData(client, orgId);
        expect(first).toEqual({
          categories: 4,
          customers: 6,
          products: 10,
          orders: 24,
          orderItems: 37,
          flatSales: 34,
        });
        const second = await copyDemoData(client, orgId);
        expect(second).toEqual({
          categories: 0,
          customers: 0,
          products: 0,
          orders: 0,
          orderItems: 0,
          flatSales: 0,
        });
        const counts = await client.query<{
          customers: number;
          order_items: number;
          flat_rows: number;
        }>(`SELECT
             (SELECT COUNT(*)::integer FROM customers WHERE org_id = $1) AS customers,
             (SELECT COUNT(*)::integer FROM order_items WHERE org_id = $1) AS order_items,
             (SELECT COUNT(*)::integer FROM staging.flat_sales WHERE org_id = $1) AS flat_rows`, [
          orgId,
        ]);
        expect(counts.rows[0]).toEqual({ customers: 6, order_items: 37, flat_rows: 34 });
      } finally {
        await cleanupOrg(client, orgId);
      }
    });
  });
});
