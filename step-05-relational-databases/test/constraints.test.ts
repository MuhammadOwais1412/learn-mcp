import { describe, it, expect } from "vitest";
import type pg from "pg";
import { withTestDb, cleanupOrg } from "./helpers";

function pgErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String((error as { code: unknown }).code);
  }
  return undefined;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, "expected the database to reject this statement").toBeDefined();
  expect(pgErrorCode(caught)).toBe(code);
}

async function insertCategory(client: pg.Client, orgId: string, id: string, name: string) {
  await client.query(
    "INSERT INTO categories (org_id, category_id, name) VALUES ($1, $2, $3)",
    [orgId, id, name]
  );
}

async function insertCustomer(
  client: pg.Client,
  orgId: string,
  id: string,
  name: string,
  email: string,
  city = "Austin"
) {
  await client.query(
    "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5)",
    [orgId, id, name, email, city]
  );
}

async function insertProduct(
  client: pg.Client,
  orgId: string,
  id: string,
  name: string,
  categoryId: string,
  listPrice: number
) {
  await client.query(
    "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1, $2, $3, $4, $5)",
    [orgId, id, name, categoryId, listPrice]
  );
}

async function insertOrder(
  client: pg.Client,
  orgId: string,
  id: string,
  customerId: string,
  orderDate = "2031-01-10"
) {
  await client.query(
    "INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4)",
    [orgId, id, customerId, orderDate]
  );
}

describe("Schema constraints", () => {
  it("keeps customer emails unique within a company but lets another company reuse an email", async () => {
    const orgA = `org_cons_${crypto.randomUUID()}`;
    const orgB = `org_cons_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      try {
        await insertCustomer(client, orgA, "C-1", "First Buyer", "shared@example.com");
        await expectPgError(
          insertCustomer(client, orgA, "C-2", "Second Buyer", "shared@example.com"),
          "23505"
        );
        // The same email in a different company is not a duplicate.
        await insertCustomer(client, orgB, "C-1", "Other Company Buyer", "shared@example.com");
      } finally {
        await cleanupOrg(client, orgB);
        await cleanupOrg(client, orgA);
      }
    });
  });

  it("refuses a foreign key that points at another company's row", async () => {
    const orgA = `org_cons_${crypto.randomUUID()}`;
    const orgB = `org_cons_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      try {
        await insertCategory(client, orgA, "CAT-A", "Company A Category");
        await insertCustomer(client, orgA, "CUST-A", "Company A Buyer", "buyer-a@example.com");
        await insertCategory(client, orgB, "CAT-B", "Company B Category");
        await insertCustomer(client, orgB, "CUST-B", "Company B Buyer", "buyer-b@example.com");
        await insertProduct(client, orgB, "PROD-B", "Company B Product", "CAT-B", 10);
        await insertProduct(client, orgA, "PROD-A", "Company A Product", "CAT-A", 10);

        // An order owned by A cannot point at B's customer, even though the
        // customer id exists in the table.
        await expectPgError(
          insertOrder(client, orgA, "ORD-A", "CUST-B"),
          "23503"
        );

        // Nor can A's order line point at B's product.
        await insertOrder(client, orgA, "ORD-A", "CUST-A");
        await expectPgError(
          client.query(
            "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-A', 'PROD-B', 1, 10.00)",
            [orgA]
          ),
          "23503"
        );

        // A's own links are fine.
        await client.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-A', 'PROD-A', 2, 10.00)",
          [orgA]
        );
      } finally {
        await cleanupOrg(client, orgB);
        await cleanupOrg(client, orgA);
      }
    });
  });

  it("rejects non-positive quantities, negative prices and blank names with CHECK constraints", async () => {
    const orgId = `org_cons_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      try {
        await insertCategory(client, orgId, "CAT-1", "Category");
        await insertCustomer(client, orgId, "CUST-1", "Buyer", "buyer@example.com");
        await insertProduct(client, orgId, "PROD-1", "Product", "CAT-1", 10);
        await insertOrder(client, orgId, "ORD-1", "CUST-1");

        await expectPgError(
          client.query(
            "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-1', 'PROD-1', 0, 10.00)",
            [orgId]
          ),
          "23514"
        );
        await expectPgError(
          client.query(
            "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-1', 'PROD-1', -3, 10.00)",
            [orgId]
          ),
          "23514"
        );
        await expectPgError(
          client.query(
            "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-1', 'PROD-1', 1, -1.00)",
            [orgId]
          ),
          "23514"
        );

        // A duplicate line for the same product on the same order breaks the primary key.
        await client.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-1', 'PROD-1', 1, 10.00)",
          [orgId]
        );
        await expectPgError(
          client.query(
            "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-1', 'PROD-1', 2, 10.00)",
            [orgId]
          ),
          "23505"
        );

        await expectPgError(
          client.query(
            "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1, 'PROD-2', 'Bad Price', 'CAT-1', -5)",
            [orgId]
          ),
          "23514"
        );
        await expectPgError(
          insertCustomer(client, orgId, "CUST-2", "   ", "blank-name@example.com"),
          "23514"
        );
        await expectPgError(
          client.query(
            "INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'CAT-2', '')",
            [orgId]
          ),
          "23514"
        );
      } finally {
        await cleanupOrg(client, orgId);
      }
    });
  });

  it("refuses to delete a customer while their orders still exist", async () => {
    const orgId = `org_cons_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      try {
        await insertCategory(client, orgId, "CAT-1", "Category");
        await insertCustomer(client, orgId, "CUST-1", "Buyer", "buyer@example.com");
        await insertProduct(client, orgId, "PROD-1", "Product", "CAT-1", 10);
        await insertOrder(client, orgId, "ORD-1", "CUST-1");
        await client.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-1', 'PROD-1', 1, 10.00)",
          [orgId]
        );

        await expectPgError(
          client.query("DELETE FROM customers WHERE org_id = $1 AND customer_id = 'CUST-1'", [orgId]),
          "23503"
        );

        // Removing the history in dependency order lets the customer go.
        await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
        await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
        await client.query(
          "DELETE FROM customers WHERE org_id = $1 AND customer_id = 'CUST-1'",
          [orgId]
        );
      } finally {
        await cleanupOrg(client, orgId);
      }
    });
  });

  it("keeps the sale price on the order line when the catalog price changes", async () => {
    const orgId = `org_cons_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      try {
        await insertCategory(client, orgId, "CAT-1", "Category");
        await insertCustomer(client, orgId, "CUST-1", "Buyer", "buyer@example.com");
        await insertProduct(client, orgId, "PROD-1", "Widget", "CAT-1", 20);
        await insertOrder(client, orgId, "ORD-1", "CUST-1");
        await client.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-1', 'PROD-1', 2, 10.00)",
          [orgId]
        );

        // Raise the catalog price. The past sale still records 10.00 each.
        await client.query(
          "UPDATE products SET list_price = 50 WHERE org_id = $1 AND product_id = 'PROD-1'",
          [orgId]
        );
        const sale = await client.query<{ list_price: string; unit_price: string; revenue: string }>(
          `SELECT p.list_price, oi.unit_price, (oi.quantity * oi.unit_price)::numeric(10, 2) AS revenue
           FROM order_items oi
           JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
           WHERE oi.org_id = $1 AND oi.order_id = 'ORD-1'`,
          [orgId]
        );
        expect(sale.rows[0]).toEqual({
          list_price: "50.00",
          unit_price: "10.00",
          revenue: "20.00",
        });
      } finally {
        await cleanupOrg(client, orgId);
      }
    });
  });

  it("keeps category and product names unique inside a company", async () => {
    const orgId = `org_cons_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      try {
        await insertCategory(client, orgId, "CAT-1", "Furniture");
        await expectPgError(
          insertCategory(client, orgId, "CAT-2", "Furniture"),
          "23505"
        );
        await insertProduct(client, orgId, "PROD-1", "Desk Lamp", "CAT-1", 30);
        await expectPgError(
          insertProduct(client, orgId, "PROD-2", "Desk Lamp", "CAT-1", 35),
          "23505"
        );
      } finally {
        await cleanupOrg(client, orgId);
      }
    });
  });
});
