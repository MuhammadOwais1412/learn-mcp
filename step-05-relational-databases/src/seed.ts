import type { Client } from "pg";

export interface SeedCounts {
  categories: number;
  customers: number;
  products: number;
  orders: number;
  orderItems: number;
  flatSales: number;
}

/**
 * Copy the demo company's sample data (loaded by the migrations as org 'demo')
 * into another company inside one transaction. Inserts are idempotent:
 * business keys that already exist in the target company are left unchanged,
 * and flat staging rows are copied only when the target has none yet.
 */
export async function copyDemoData(client: Client, targetOrgId: string): Promise<SeedCounts> {
  if (!targetOrgId || targetOrgId.trim() === "") {
    throw new Error("A target organization id is required.");
  }

  await client.query("BEGIN");
  try {
    const categories = await client.query(
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name FROM categories WHERE org_id = 'demo'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    const customers = await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = 'demo'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    const products = await client.query(
      `INSERT INTO products (org_id, product_id, name, category_id, list_price)
       SELECT $1, product_id, name, category_id, list_price FROM products WHERE org_id = 'demo'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    const orders = await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date)
       SELECT $1, order_id, customer_id, order_date FROM orders WHERE org_id = 'demo'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    const orderItems = await client.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    const existingFlat = await client.query<{ count: number }>(
      "SELECT COUNT(*)::integer AS count FROM staging.flat_sales WHERE org_id = $1",
      [targetOrgId]
    );
    let flatSales = 0;
    if (existingFlat.rows[0].count === 0) {
      const copied = await client.query(
        `INSERT INTO staging.flat_sales (
           org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city,
           product_id, product_name, category_id, category_name, quantity, unit_price
         )
         SELECT $1, order_id, order_date, customer_id, customer_name, customer_email, customer_city,
                product_id, product_name, category_id, category_name, quantity, unit_price
         FROM staging.flat_sales
         WHERE org_id = 'demo'`,
        [targetOrgId]
      );
      flatSales = copied.rowCount ?? 0;
    }

    await client.query("COMMIT");
    return {
      categories: categories.rowCount ?? 0,
      customers: customers.rowCount ?? 0,
      products: products.rowCount ?? 0,
      orders: orders.rowCount ?? 0,
      orderItems: orderItems.rowCount ?? 0,
      flatSales,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Keep the original error.
    }
    throw error;
  }
}
