import { z } from "zod";
import type pg from "pg";
import { rows, withDb } from "./db";

/** The five normalized sales tables, owned by a company through org_id. */
export const SALES_TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products_by_revenue",
  "top_products_by_units",
  "best_customers",
  "sales_by_category",
  "sales_by_city",
  "average_order_value",
  "monthly_order_count",
  "revenue_by_month_and_category",
  "repeat_customers",
] as const;

export const questionNameSchema = z
  .enum(QUESTION_NAMES)
  .describe(
    "The named business question to answer: monthly_revenue (revenue for each month of 2025), " +
      "top_products_by_revenue (top five products by revenue), top_products_by_units (top five by units sold), " +
      "best_customers (top five customers by revenue), sales_by_category, sales_by_city, average_order_value, " +
      "monthly_order_count, revenue_by_month_and_category, or repeat_customers (customers with more than one order)."
  );

export const salesRowSchema = z.record(z.string(), z.union([z.string(), z.number()]));
export type SalesRow = Record<string, string | number>;

export interface QuestionDefinition {
  keyColumns: readonly string[];
  valueColumns: readonly string[];
  /** Fixed SQL over the normalized 3NF tables. $1 is always the caller's org_id. */
  normalizedSql: string;
  /**
   * Same question over the raw flat spreadsheet. The repeating groups are
   * split with unnest so the query can run, which makes the comparison fair:
   * the remaining differences come from the flat design's repeated facts.
   */
  flatSql: string;
}

export type QuestionName = (typeof QUESTION_NAMES)[number];

export function questionColumns(question: QuestionName): {
  keyColumns: readonly string[];
  valueColumns: readonly string[];
} {
  const definition = QUESTIONS[question];
  return { keyColumns: definition.keyColumns, valueColumns: definition.valueColumns };
}

const QUESTIONS: Record<(typeof QUESTION_NAMES)[number], QuestionDefinition> = {
  monthly_revenue: {
    keyColumns: ["month"],
    valueColumns: ["revenue"],
    normalizedSql: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             SUM(oi.quantity * oi.unit_price)::numeric(12, 2) AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1`,
    flatSql: `
      SELECT to_char(trim(f.order_date)::date, 'YYYY-MM') AS month,
             SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)::numeric(12, 2) AS revenue
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(quantity, unit_price)
      WHERE f.org_id = $1
      GROUP BY 1
      ORDER BY 1`,
  },

  top_products_by_revenue: {
    keyColumns: ["product"],
    valueColumns: ["units", "revenue"],
    normalizedSql: `
      SELECT p.name AS product,
             SUM(oi.quantity)::integer AS units,
             SUM(oi.quantity * oi.unit_price)::numeric(12, 2) AS revenue
      FROM order_items oi
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1
      GROUP BY p.product_id, p.name
      ORDER BY revenue DESC, product ASC
      LIMIT 5`,
    flatSql: `
      SELECT trim(p.product_name) AS product,
             SUM(trim(p.quantity)::integer)::integer AS units,
             SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)::numeric(12, 2) AS revenue
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.product_name, ';'),
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(product_name, quantity, unit_price)
      WHERE f.org_id = $1
      GROUP BY trim(p.product_name)
      ORDER BY revenue DESC, product ASC
      LIMIT 5`,
  },

  top_products_by_units: {
    keyColumns: ["product"],
    valueColumns: ["units", "revenue"],
    normalizedSql: `
      SELECT p.name AS product,
             SUM(oi.quantity)::integer AS units,
             SUM(oi.quantity * oi.unit_price)::numeric(12, 2) AS revenue
      FROM order_items oi
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1
      GROUP BY p.product_id, p.name
      ORDER BY units DESC, product ASC
      LIMIT 5`,
    flatSql: `
      SELECT trim(p.product_name) AS product,
             SUM(trim(p.quantity)::integer)::integer AS units,
             SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)::numeric(12, 2) AS revenue
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.product_name, ';'),
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(product_name, quantity, unit_price)
      WHERE f.org_id = $1
      GROUP BY trim(p.product_name)
      ORDER BY units DESC, product ASC
      LIMIT 5`,
  },

  best_customers: {
    keyColumns: ["customer"],
    valueColumns: ["orders", "revenue"],
    normalizedSql: `
      SELECT c.name AS customer,
             COUNT(DISTINCT o.order_id)::integer AS orders,
             SUM(oi.quantity * oi.unit_price)::numeric(12, 2) AS revenue
      FROM customers c
      JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name
      ORDER BY revenue DESC, customer ASC
      LIMIT 5`,
    flatSql: `
      SELECT trim(f.customer_name) AS customer,
             COUNT(DISTINCT trim(f.order_id))::integer AS orders,
             SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)::numeric(12, 2) AS revenue
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(quantity, unit_price)
      WHERE f.org_id = $1
      GROUP BY trim(f.customer_name)
      ORDER BY revenue DESC, customer ASC
      LIMIT 5`,
  },

  sales_by_category: {
    keyColumns: ["category"],
    valueColumns: ["units", "revenue"],
    normalizedSql: `
      SELECT cat.name AS category,
             SUM(oi.quantity)::integer AS units,
             SUM(oi.quantity * oi.unit_price)::numeric(12, 2) AS revenue
      FROM order_items oi
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE oi.org_id = $1
      GROUP BY cat.category_id, cat.name
      ORDER BY revenue DESC, category ASC`,
    flatSql: `
      SELECT trim(p.category_name) AS category,
             SUM(trim(p.quantity)::integer)::integer AS units,
             SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)::numeric(12, 2) AS revenue
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.category_name, ';'),
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(category_name, quantity, unit_price)
      WHERE f.org_id = $1
      GROUP BY trim(p.category_name)
      ORDER BY revenue DESC, category ASC`,
  },

  sales_by_city: {
    keyColumns: ["city"],
    valueColumns: ["revenue"],
    normalizedSql: `
      SELECT c.city AS city,
             SUM(oi.quantity * oi.unit_price)::numeric(12, 2) AS revenue
      FROM customers c
      JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE c.org_id = $1
      GROUP BY c.city
      ORDER BY revenue DESC, city ASC`,
    flatSql: `
      SELECT trim(f.customer_city) AS city,
             SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)::numeric(12, 2) AS revenue
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(quantity, unit_price)
      WHERE f.org_id = $1
      GROUP BY trim(f.customer_city)
      ORDER BY revenue DESC, city ASC`,
  },

  average_order_value: {
    keyColumns: [],
    valueColumns: ["average_order_value"],
    normalizedSql: `
      SELECT COALESCE(
               ROUND(SUM(oi.quantity * oi.unit_price) / NULLIF(COUNT(DISTINCT o.order_id), 0), 2),
               0
             )::numeric(12, 2) AS average_order_value
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1`,
    flatSql: `
      SELECT COALESCE(
               ROUND(
                 SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)
                 / NULLIF(COUNT(DISTINCT trim(f.order_id)), 0),
                 2
               ),
               0
             )::numeric(12, 2) AS average_order_value
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(quantity, unit_price)
      WHERE f.org_id = $1`,
  },

  monthly_order_count: {
    keyColumns: ["month"],
    valueColumns: ["orders"],
    normalizedSql: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             COUNT(*)::integer AS orders
      FROM orders o
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1`,
    flatSql: `
      SELECT to_char(trim(f.order_date)::date, 'YYYY-MM') AS month,
             COUNT(DISTINCT trim(f.order_id))::integer AS orders
      FROM staging.flat_sales f
      WHERE f.org_id = $1
      GROUP BY 1
      ORDER BY 1`,
  },

  revenue_by_month_and_category: {
    keyColumns: ["month", "category"],
    valueColumns: ["revenue"],
    normalizedSql: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             cat.name AS category,
             SUM(oi.quantity * oi.unit_price)::numeric(12, 2) AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE o.org_id = $1
      GROUP BY 1, cat.name
      ORDER BY 1, category`,
    flatSql: `
      SELECT to_char(trim(f.order_date)::date, 'YYYY-MM') AS month,
             trim(p.category_name) AS category,
             SUM(trim(p.quantity)::integer * trim(p.unit_price)::numeric)::numeric(12, 2) AS revenue
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.category_name, ';'),
        string_to_array(f.quantity, ';'),
        string_to_array(f.unit_price, ';')
      ) AS p(category_name, quantity, unit_price)
      WHERE f.org_id = $1
      GROUP BY 1, 2
      ORDER BY 1, 2`,
  },

  repeat_customers: {
    keyColumns: ["customer"],
    valueColumns: ["orders"],
    normalizedSql: `
      SELECT c.name AS customer,
             COUNT(*)::integer AS orders
      FROM customers c
      JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name
      HAVING COUNT(*) > 1
      ORDER BY orders DESC, customer ASC`,
    flatSql: `
      SELECT trim(f.customer_name) AS customer,
             COUNT(DISTINCT trim(f.order_id))::integer AS orders
      FROM staging.flat_sales f
      WHERE f.org_id = $1
      GROUP BY trim(f.customer_name)
      HAVING COUNT(DISTINCT trim(f.order_id)) > 1
      ORDER BY orders DESC, customer ASC`,
  },
};

async function executeQuestion(
  client: pg.Client,
  orgId: string,
  question: (typeof QUESTION_NAMES)[number],
  source: "normalized" | "flat"
): Promise<SalesRow[]> {
  const definition = QUESTIONS[question];
  const sql = source === "normalized" ? definition.normalizedSql : definition.flatSql;
  const rawRows = await rows<Record<string, unknown>>(client, sql, [orgId]);
  return rawRows.map((raw) => {
    const shaped: SalesRow = {};
    for (const column of definition.keyColumns) shaped[column] = String(raw[column]);
    for (const column of definition.valueColumns) shaped[column] = Number(raw[column]);
    return shaped;
  });
}

/** Run one named business question against the normalized tables for one company. */
export async function answerBusinessQuestion(
  env: Env,
  orgId: string,
  question: (typeof QUESTION_NAMES)[number]
): Promise<SalesRow[]> {
  return withDb(env, (client) => executeQuestion(client, orgId, question, "normalized"));
}

export const foreignKeySchema = z.object({
  columns: z.array(z.string()),
  referencesTable: z.string(),
  referencesColumns: z.array(z.string()),
});

export const tableDescriptionSchema = z.object({
  name: z.string(),
  columns: z.array(
    z.object({
      name: z.string(),
      dataType: z.string(),
      nullable: z.boolean(),
      defaultValue: z.string().nullable(),
    })
  ),
  primaryKey: z.array(z.string()),
  foreignKeys: z.array(foreignKeySchema),
});

export const describeSchemaOutputSchema = z.object({
  tables: z.array(tableDescriptionSchema),
});

export type SchemaDescription = z.infer<typeof describeSchemaOutputSchema>;

/** Read the live shape of the five sales tables from Postgres, with no sample rows. */
export async function describeSchema(env: Env): Promise<SchemaDescription> {
  return withDb(env, async (client) => {
    const tableNames = [...SALES_TABLES];
    const columnRows = await rows<{
      table_name: string;
      column_name: string;
      data_type: string;
      nullable: boolean;
      column_default: string | null;
    }>(
      client,
      `SELECT c.relname AS table_name,
              a.attname AS column_name,
              format_type(a.atttypid, a.atttypmod) AS data_type,
              NOT a.attnotnull AS nullable,
              pg_get_expr(d.adbin, d.adrelid) AS column_default
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE n.nspname = 'public'
         AND c.relname = ANY($1::text[])
         AND a.attnum > 0
         AND NOT a.attisdropped
       ORDER BY c.relname, a.attnum`,
      [tableNames]
    );

    const primaryKeyRows = await rows<{ table_name: string; column_name: string }>(
      client,
      `SELECT tc.table_name, kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_name = tc.constraint_name
        AND kcu.constraint_schema = tc.constraint_schema
        AND kcu.table_name = tc.table_name
       WHERE tc.table_schema = 'public'
         AND tc.table_name = ANY($1::text[])
         AND tc.constraint_type = 'PRIMARY KEY'
       ORDER BY tc.table_name, kcu.ordinal_position`,
      [tableNames]
    );

    const foreignKeyRows = await rows<{
      table_name: string;
      constraint_name: string;
      column_name: string;
      references_table: string;
      references_column: string;
    }>(
      client,
      `SELECT tc.table_name,
              tc.constraint_name,
              fk.column_name,
              pk.table_name AS references_table,
              pk.column_name AS references_column
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage fk
         ON fk.constraint_name = tc.constraint_name
        AND fk.constraint_schema = tc.constraint_schema
        AND fk.table_name = tc.table_name
       JOIN information_schema.referential_constraints rc
         ON rc.constraint_name = tc.constraint_name
        AND rc.constraint_schema = tc.constraint_schema
       JOIN information_schema.key_column_usage pk
         ON pk.constraint_name = rc.unique_constraint_name
        AND pk.constraint_schema = rc.unique_constraint_schema
        AND pk.ordinal_position = fk.position_in_unique_constraint
       WHERE tc.constraint_schema = 'public'
         AND tc.table_name = ANY($1::text[])
         AND tc.constraint_type = 'FOREIGN KEY'
       ORDER BY tc.table_name, tc.constraint_name, fk.ordinal_position`,
      [tableNames]
    );

    const tables = tableNames.map((name) => {
      const foreignKeys: SchemaDescription["tables"][number]["foreignKeys"] = [];
      const byConstraint = new Map<string, (typeof foreignKeys)[number]>();
      for (const row of foreignKeyRows) {
        if (row.table_name !== name) continue;
        let fk = byConstraint.get(row.constraint_name);
        if (!fk) {
          fk = { columns: [], referencesTable: row.references_table, referencesColumns: [] };
          byConstraint.set(row.constraint_name, fk);
          foreignKeys.push(fk);
        }
        fk.columns.push(row.column_name);
        fk.referencesColumns.push(row.references_column);
      }
      return {
        name,
        columns: columnRows
          .filter((row) => row.table_name === name)
          .map((row) => ({
            name: row.column_name,
            dataType: row.data_type,
            nullable: row.nullable,
            defaultValue: row.column_default,
          })),
        primaryKey: primaryKeyRows
          .filter((row) => row.table_name === name)
          .map((row) => row.column_name),
        foreignKeys,
      };
    });

    return { tables };
  });
}

export const answerBusinessQuestionOutputSchema = z.object({
  question: questionNameSchema,
  rows: z.array(salesRowSchema),
});

export const differenceSchema = z.object({
  key: z.record(z.string(), z.string()),
  normalized: salesRowSchema.nullable(),
  flat: salesRowSchema.nullable(),
});

export const anomaliesSchema = z.object({
  customersWithMultipleCities: z.array(
    z.object({
      customerId: z.string(),
      name: z.string(),
      cities: z.array(z.string()),
    })
  ),
  rowsWithMultipleProducts: z.array(
    z.object({
      orderId: z.string(),
      orderDate: z.string(),
      productsCell: z.string(),
    })
  ),
  rowCounts: z.object({
    flatRows: z.number().int(),
    orderItems: z.number().int(),
    customers: z.number().int(),
    products: z.number().int(),
    categories: z.number().int(),
  }),
});

export const compareDesignsOutputSchema = z.object({
  question: questionNameSchema,
  normalized: z.array(salesRowSchema),
  flat: z.array(salesRowSchema),
  differences: z.array(differenceSchema),
  anomalies: anomaliesSchema,
});

export type CompareDesignsResult = z.infer<typeof compareDesignsOutputSchema>;

function rowKey(row: SalesRow, keyColumns: readonly string[]): string {
  return JSON.stringify(keyColumns.map((column) => [column, String(row[column])]));
}

function keyRecord(row: SalesRow, keyColumns: readonly string[]): Record<string, string> {
  const key: Record<string, string> = {};
  for (const column of keyColumns) key[column] = String(row[column]);
  return key;
}

function sameValues(
  a: SalesRow,
  b: SalesRow,
  valueColumns: readonly string[]
): boolean {
  return valueColumns.every((column) => a[column] === b[column]);
}

/**
 * Run one question against both designs for the same company and report where
 * the answers differ, plus the flat table's visible design problems.
 */
export async function compareDesigns(
  env: Env,
  orgId: string,
  question: (typeof QUESTION_NAMES)[number]
): Promise<CompareDesignsResult> {
  const definition = QUESTIONS[question];

  return withDb(env, async (client) => {
    const normalized = await executeQuestion(client, orgId, question, "normalized");
    const flat = await executeQuestion(client, orgId, question, "flat");

    const normalizedByKey = new Map<string, SalesRow>();
    const flatByKey = new Map<string, SalesRow>();
    for (const row of normalized) normalizedByKey.set(rowKey(row, definition.keyColumns), row);
    for (const row of flat) flatByKey.set(rowKey(row, definition.keyColumns), row);

    const allKeys = [...new Set([...normalizedByKey.keys(), ...flatByKey.keys()])].sort();
    const differences: CompareDesignsResult["differences"] = [];
    for (const key of allKeys) {
      const normalizedRow = normalizedByKey.get(key) ?? null;
      const flatRow = flatByKey.get(key) ?? null;
      const same =
        normalizedRow !== null &&
        flatRow !== null &&
        sameValues(normalizedRow, flatRow, definition.valueColumns);
      if (!same) {
        const sample = (normalizedRow ?? flatRow)!;
        differences.push({
          key: keyRecord(sample, definition.keyColumns),
          normalized: normalizedRow,
          flat: flatRow,
        });
      }
    }

    const multipleCityRows = await rows<{
      customer_id: string;
      customer_name: string;
      cities: string[];
    }>(
      client,
      `SELECT customer_id, customer_name,
              array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
       FROM staging.flat_sales
       WHERE org_id = $1
       GROUP BY customer_id, customer_name
       HAVING COUNT(DISTINCT customer_city) > 1
       ORDER BY customer_id`,
      [orgId]
    );

    const multipleProductRows = await rows<{
      order_id: string;
      order_date: string;
      products_cell: string;
    }>(
      client,
      `SELECT order_id, order_date, product_name AS products_cell
       FROM staging.flat_sales
       WHERE org_id = $1 AND product_id LIKE '%;%'
       ORDER BY order_date, order_id`,
      [orgId]
    );

    const countRows = await rows<{
      flat_rows: number;
      order_items: number;
      customers: number;
      products: number;
      categories: number;
    }>(
      client,
      `SELECT
         (SELECT COUNT(*)::integer FROM staging.flat_sales WHERE org_id = $1) AS flat_rows,
         (SELECT COUNT(*)::integer FROM order_items WHERE org_id = $1) AS order_items,
         (SELECT COUNT(*)::integer FROM customers WHERE org_id = $1) AS customers,
         (SELECT COUNT(*)::integer FROM products WHERE org_id = $1) AS products,
         (SELECT COUNT(*)::integer FROM categories WHERE org_id = $1) AS categories`,
      [orgId]
    );
    const counts = countRows[0];

    return {
      question,
      normalized,
      flat,
      differences,
      anomalies: {
        customersWithMultipleCities: multipleCityRows.map((row) => ({
          customerId: row.customer_id,
          name: row.customer_name,
          cities: row.cities,
        })),
        rowsWithMultipleProducts: multipleProductRows.map((row) => ({
          orderId: row.order_id,
          orderDate: row.order_date,
          productsCell: row.products_cell,
        })),
        rowCounts: {
          flatRows: counts.flat_rows,
          orderItems: counts.order_items,
          customers: counts.customers,
          products: counts.products,
          categories: counts.categories,
        },
      },
    };
  });
}
