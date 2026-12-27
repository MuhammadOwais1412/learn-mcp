import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  answerBusinessQuestion,
  compareDesigns,
  QUESTION_NAMES,
  type SalesRow,
} from "../src/sales";
import { copyDemoData } from "../src/seed";
import {
  testEnv,
  ensureAuthSchema,
  seedAuthUser,
  tokenFor,
  callTool,
  postMcp,
  parseMcpResponse,
  withTestDb,
  cleanupOrg,
  type McpToolCallResponse,
} from "./helpers";

// A unique company for this test run, loaded with the demo dataset by the seed
// helper (the same copy flow the learner runs for their own company).
const DEMO_ORG = `org_sales_${crypto.randomUUID()}`;
const DEMO_USER = { userId: "sales_tester", orgId: DEMO_ORG };

// Expected answers worked out by hand from the 34 flat rows in migration
// 0001 (and checked in Node with plain arithmetic, not with the server's SQL).
const EXPECTED: Record<(typeof QUESTION_NAMES)[number], SalesRow[]> = {
  monthly_revenue: [
    { month: "2025-01", revenue: 215 },
    { month: "2025-02", revenue: 200 },
    { month: "2025-03", revenue: 490 },
    { month: "2025-04", revenue: 193 },
    { month: "2025-05", revenue: 330 },
    { month: "2025-06", revenue: 205 },
    { month: "2025-07", revenue: 256 },
    { month: "2025-08", revenue: 423 },
    { month: "2025-09", revenue: 179 },
    { month: "2025-10", revenue: 186 },
    { month: "2025-11", revenue: 213 },
    { month: "2025-12", revenue: 530 },
  ],
  top_products_by_revenue: [
    { product: "Standing Desk", units: 3, revenue: 1050 },
    { product: "Monitor Arm", units: 4, revenue: 360 },
    { product: "USB-C Hub", units: 8, revenue: 360 },
    { product: "Notebook", units: 48, revenue: 312 },
    { product: "Coffee Beans", units: 22, revenue: 308 },
  ],
  top_products_by_units: [
    { product: "Notebook", units: 48, revenue: 312 },
    { product: "Coffee Beans", units: 22, revenue: 308 },
    { product: "Gel Pens (12-pack)", units: 21, revenue: 252 },
    { product: "Green Tea Box", units: 21, revenue: 168 },
    { product: "Binder Clips", units: 20, revenue: 90 },
  ],
  best_customers: [
    { customer: "Mason Brooks", orders: 3, revenue: 723 },
    { customer: "Emma Garcia", orders: 4, revenue: 683 },
    { customer: "Sophia Kim", orders: 4, revenue: 617 },
    { customer: "Ava Thompson", orders: 5, revenue: 564 },
    { customer: "Noah Patel", orders: 4, revenue: 447 },
  ],
  sales_by_category: [
    { category: "Furniture", units: 16, revenue: 1680 },
    { category: "Office Supplies", units: 89, revenue: 654 },
    { category: "Electronics", units: 18, revenue: 610 },
    { category: "Breakroom", units: 43, revenue: 476 },
  ],
  sales_by_city: [
    // Liam Chen's city comes from customers (latest order = Dallas), not the
    // stray "Austin" row on ORD-1006.
    { city: "Austin", revenue: 1247 },
    { city: "Houston", revenue: 1170 },
    { city: "Dallas", revenue: 1003 },
  ],
  average_order_value: [{ average_order_value: 142.5 }],
  monthly_order_count: [
    { month: "2025-01", orders: 2 },
    { month: "2025-02", orders: 2 },
    { month: "2025-03", orders: 2 },
    { month: "2025-04", orders: 2 },
    { month: "2025-05", orders: 2 },
    { month: "2025-06", orders: 2 },
    { month: "2025-07", orders: 2 },
    { month: "2025-08", orders: 2 },
    { month: "2025-09", orders: 2 },
    { month: "2025-10", orders: 2 },
    { month: "2025-11", orders: 2 },
    { month: "2025-12", orders: 2 },
  ],
  revenue_by_month_and_category: [
    { month: "2025-01", category: "Electronics", revenue: 90 },
    { month: "2025-01", category: "Office Supplies", revenue: 125 },
    { month: "2025-02", category: "Breakroom", revenue: 84 },
    { month: "2025-02", category: "Furniture", revenue: 90 },
    { month: "2025-02", category: "Office Supplies", revenue: 26 },
    { month: "2025-03", category: "Electronics", revenue: 50 },
    { month: "2025-03", category: "Furniture", revenue: 440 },
    { month: "2025-04", category: "Breakroom", revenue: 40 },
    { month: "2025-04", category: "Electronics", revenue: 135 },
    { month: "2025-04", category: "Office Supplies", revenue: 18 },
    { month: "2025-05", category: "Breakroom", revenue: 80 },
    { month: "2025-05", category: "Office Supplies", revenue: 250 },
    { month: "2025-06", category: "Electronics", revenue: 145 },
    { month: "2025-06", category: "Furniture", revenue: 60 },
    { month: "2025-07", category: "Furniture", revenue: 180 },
    { month: "2025-07", category: "Office Supplies", revenue: 76 },
    { month: "2025-08", category: "Breakroom", revenue: 28 },
    { month: "2025-08", category: "Furniture", revenue: 350 },
    { month: "2025-08", category: "Office Supplies", revenue: 45 },
    { month: "2025-09", category: "Breakroom", revenue: 64 },
    { month: "2025-09", category: "Electronics", revenue: 115 },
    { month: "2025-10", category: "Furniture", revenue: 120 },
    { month: "2025-10", category: "Office Supplies", revenue: 66 },
    { month: "2025-11", category: "Electronics", revenue: 75 },
    { month: "2025-11", category: "Furniture", revenue: 90 },
    { month: "2025-11", category: "Office Supplies", revenue: 48 },
    { month: "2025-12", category: "Breakroom", revenue: 180 },
    { month: "2025-12", category: "Furniture", revenue: 350 },
  ],
  repeat_customers: [
    { customer: "Ava Thompson", orders: 5 },
    { customer: "Emma Garcia", orders: 4 },
    { customer: "Liam Chen", orders: 4 },
    { customer: "Noah Patel", orders: 4 },
    { customer: "Sophia Kim", orders: 4 },
    { customer: "Mason Brooks", orders: 3 },
  ],
};

beforeAll(async () => {
  await ensureAuthSchema();
  await seedAuthUser({
    userId: DEMO_USER.userId,
    orgId: DEMO_USER.orgId,
    name: "Sales Tester",
    email: "sales.tester@example.com",
  });
  await withTestDb((client) => copyDemoData(client, DEMO_ORG));
});

afterAll(async () => {
  await withTestDb((client) => cleanupOrg(client, DEMO_ORG));
});

describe("Business questions on the normalized tables", () => {
  for (const question of QUESTION_NAMES) {
    it(`answers ${question} with the hand-computed result`, async () => {
      const rows = await answerBusinessQuestion(testEnv, DEMO_ORG, question);
      expect(rows).toEqual(EXPECTED[question]);
    });
  }

  it("returns no rows for a company with no sales data", async () => {
    const emptyOrg = `org_empty_${crypto.randomUUID()}`;
    for (const question of QUESTION_NAMES) {
      const rows = await answerBusinessQuestion(testEnv, emptyOrg, question);
      // average_order_value returns one zero row (COALESCE), the rest none.
      if (question === "average_order_value") {
        expect(rows).toEqual([{ average_order_value: 0 }]);
      } else {
        expect(rows, question).toEqual([]);
      }
    }
  });
});

describe("compare_designs", () => {
  it("shows where the flat spreadsheet's city disagreement changes the sales_by_city answer", async () => {
    const result = await compareDesigns(testEnv, DEMO_ORG, "sales_by_city");

    expect(result.question).toBe("sales_by_city");
    expect(result.normalized).toEqual(EXPECTED.sales_by_city);
    // Flat rows count Liam's ORD-1006 (50.00) under Austin instead of Dallas.
    expect(result.flat).toEqual([
      { city: "Austin", revenue: 1297 },
      { city: "Houston", revenue: 1170 },
      { city: "Dallas", revenue: 953 },
    ]);

    expect(result.differences).toEqual([
      {
        key: { city: "Austin" },
        normalized: { city: "Austin", revenue: 1247 },
        flat: { city: "Austin", revenue: 1297 },
      },
      {
        key: { city: "Dallas" },
        normalized: { city: "Dallas", revenue: 1003 },
        flat: { city: "Dallas", revenue: 953 },
      },
    ]);

    expect(result.anomalies).toEqual({
      customersWithMultipleCities: [
        { customerId: "CUST-002", name: "Liam Chen", cities: ["Austin", "Dallas"] },
      ],
      rowsWithMultipleProducts: [
        {
          orderId: "ORD-1005",
          orderDate: "2025-03-12",
          productsCell: "Standing Desk; Monitor Arm",
        },
        {
          orderId: "ORD-1010",
          orderDate: "2025-05-20",
          productsCell: "Coffee Beans; Green Tea Box",
        },
        {
          orderId: "ORD-1017",
          orderDate: "2025-09-10",
          productsCell: "USB-C Hub; Wireless Mouse",
        },
      ],
      rowCounts: { flatRows: 34, orderItems: 37, customers: 6, products: 10, categories: 4 },
    });
  });

  it("reports no answer differences for monthly_revenue, because the repeated facts are not used in that total", async () => {
    const result = await compareDesigns(testEnv, DEMO_ORG, "monthly_revenue");
    expect(result.normalized).toEqual(EXPECTED.monthly_revenue);
    expect(result.flat).toEqual(EXPECTED.monthly_revenue);
    expect(result.differences).toEqual([]);
    // The flat table's design problems are still reported.
    expect(result.anomalies.customersWithMultipleCities).toHaveLength(1);
    expect(result.anomalies.rowsWithMultipleProducts).toHaveLength(3);
  });

  it("reports the same answers for the other questions whose facts are not contradicted in the demo data", async () => {
    for (const question of ["top_products_by_revenue", "best_customers", "average_order_value"] as const) {
      const result = await compareDesigns(testEnv, DEMO_ORG, question);
      expect(result.differences, question).toEqual([]);
      expect(result.normalized, question).toEqual(EXPECTED[question]);
    }
  });
});

interface ToolsListResponse {
  jsonrpc: "2.0";
  id: string;
  result?: {
    tools: Array<{
      name: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
      outputSchema?: Record<string, unknown>;
      annotations?: Record<string, unknown>;
    }>;
  };
  error?: { code: number; message: string };
}

describe("MCP tools", () => {
  it("lists exactly the schema and sales tools plus the admin member tool, all read-only", async () => {
    const token = await tokenFor(DEMO_USER);
    const response = await postMcp(token, {
      jsonrpc: "2.0",
      id: "tools-list",
      method: "tools/list",
    });
    expect(response.status).toBe(200);
    const body = parseMcpResponse(
      response.headers.get("content-type") ?? "",
      await response.text()
    ) as unknown as ToolsListResponse;
    expect(body.error).toBeUndefined();
    const tools = body.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
    ]);

    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      const tool = byName.get(name)!;
      expect(tool.annotations?.readOnlyHint, name).toBe(true);
      expect(tool.inputSchema?.type, name).toBe("object");
      expect(tool.outputSchema?.type, name).toBe("object");
      expect(tool.description ?? "", name).not.toMatch(/\b(create|update|delete|insert)\b/i);
    }

    // The question tools accept only one of the ten named questions, never SQL.
    for (const name of ["answer_business_question", "compare_designs"]) {
      const schema = byName.get(name)!.inputSchema as {
        properties?: Record<string, { enum?: string[] }>;
        required?: string[];
        additionalProperties?: boolean;
      };
      expect(Object.keys(schema.properties ?? {})).toEqual(["question"]);
      expect(schema.properties?.question?.enum).toEqual([...QUESTION_NAMES]);
      expect(schema.required).toEqual(["question"]);
    }

    // describe_schema takes an empty object and nothing else.
    const describe = byName.get("describe_schema")!.inputSchema as {
      properties?: Record<string, unknown>;
      additionalProperties?: boolean;
    };
    expect(Object.keys(describe.properties ?? {})).toEqual([]);
  });

  it("answers a business question through /mcp with text and structured content", async () => {
    const token = await tokenFor(DEMO_USER);
    const result = await callTool(token, "answer_business_question", {
      question: "top_products_by_revenue",
    });
    expect(result.result?.isError).not.toBe(true);
    const structured = result.result?.structuredContent as {
      question: string;
      rows: SalesRow[];
    };
    expect(structured).toEqual({
      question: "top_products_by_revenue",
      rows: EXPECTED.top_products_by_revenue,
    });
    const text = result.result?.content[0].text ?? "";
    expect(text).toContain("top_products_by_revenue");
    expect(text).toContain("• product: Standing Desk, units: 3, revenue: 1050");
  });

  it("compares designs through /mcp and explains the city difference in the text", async () => {
    const token = await tokenFor(DEMO_USER);
    const result = await callTool(token, "compare_designs", { question: "sales_by_city" });
    expect(result.result?.isError).not.toBe(true);
    const text = result.result?.content[0].text ?? "";
    expect(text).toContain("city=Austin: normalized revenue: 1247 | flat revenue: 1297");
    expect(text).toContain("city=Dallas: normalized revenue: 1003 | flat revenue: 953");
    expect(text).toContain("Liam Chen (CUST-002): Austin, Dallas");
    expect(text).toContain("ORD-1005 (2025-03-12): Standing Desk; Monitor Arm");
    expect(text).toContain("staging.flat_sales has 34 rows");
  });

  it("rejects an unknown question or an attempted SQL string from the model", async () => {
    const token = await tokenFor(DEMO_USER);
    for (const badQuestion of [
      "all_customers",
      "monthly_revenue; DROP TABLE orders",
      "SELECT * FROM customers",
    ]) {
      const response = await postMcp(token, {
        jsonrpc: "2.0",
        id: `bad-${badQuestion}`,
        method: "tools/call",
        params: {
          name: "answer_business_question",
          arguments: { question: badQuestion },
        },
      });
      const text = await response.text();
      if (response.status === 200) {
        const body = parseMcpResponse(
          response.headers.get("content-type") ?? "",
          text
        ) as McpToolCallResponse;
        const rejected = body.error !== undefined || body.result?.isError === true;
        expect(rejected, badQuestion).toBe(true);
        if (body.error) expect(body.error.code).toBe(-32602);
      } else {
        expect([400, 422]).toContain(response.status);
      }
    }

    // The tables and rows are intact after the rejected calls.
    const check = await callTool(token, "answer_business_question", {
      question: "monthly_order_count",
    });
    expect(check.result?.isError).not.toBe(true);
    expect(
      (check.result?.structuredContent as { rows: unknown[] }).rows
    ).toHaveLength(12);
  });
});

describe("Tenant scoping on the sales tools", () => {
  it("shows a second company only its own rows and leaves the demo company untouched", async () => {
    const otherOrg = `org_other_${crypto.randomUUID()}`;
    await withTestDb(async (client) => {
      await client.query(
        "INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'CAT-X', 'Toys')",
        [otherOrg]
      );
      await client.query(
        "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 'CUST-X', 'Xavier Buyer', 'xavier@example.com', 'Denver')",
        [otherOrg]
      );
      await client.query(
        "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1, 'PROD-X', 'Puzzle', 'CAT-X', 20.00)",
        [otherOrg]
      );
      await client.query(
        "INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 'ORD-X1', 'CUST-X', '2031-03-05'), ($1, 'ORD-X2', 'CUST-X', '2031-04-06')",
        [otherOrg]
      );
      // Sale price (10.00) differs from the catalog price (20.00): revenue
      // must use the price on the order line.
      await client.query(
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'ORD-X1', 'PROD-X', 2, 10.00), ($1, 'ORD-X2', 'PROD-X', 3, 10.00)",
        [otherOrg]
      );
    });

    try {
      expect(await answerBusinessQuestion(testEnv, otherOrg, "monthly_revenue")).toEqual([
        { month: "2031-03", revenue: 20 },
        { month: "2031-04", revenue: 30 },
      ]);
      expect(await answerBusinessQuestion(testEnv, otherOrg, "top_products_by_revenue")).toEqual([
        { product: "Puzzle", units: 5, revenue: 50 },
      ]);
      expect(await answerBusinessQuestion(testEnv, otherOrg, "sales_by_city")).toEqual([
        { city: "Denver", revenue: 50 },
      ]);
      expect(await answerBusinessQuestion(testEnv, otherOrg, "sales_by_category")).toEqual([
        { category: "Toys", units: 5, revenue: 50 },
      ]);
      expect(await answerBusinessQuestion(testEnv, otherOrg, "best_customers")).toEqual([
        { customer: "Xavier Buyer", orders: 2, revenue: 50 },
      ]);
      expect(await answerBusinessQuestion(testEnv, otherOrg, "repeat_customers")).toEqual([
        { customer: "Xavier Buyer", orders: 2 },
      ]);
      expect(await answerBusinessQuestion(testEnv, otherOrg, "average_order_value")).toEqual([
        { average_order_value: 25 },
      ]);

      const comparison = await compareDesigns(testEnv, otherOrg, "sales_by_city");
      expect(comparison.normalized).toEqual([{ city: "Denver", revenue: 50 }]);
      // This company has no flat staging rows, so the flat answer is empty.
      expect(comparison.flat).toEqual([]);
      expect(comparison.anomalies.customersWithMultipleCities).toEqual([]);
      expect(comparison.anomalies.rowsWithMultipleProducts).toEqual([]);
      expect(comparison.anomalies.rowCounts).toEqual({
        flatRows: 0,
        orderItems: 2,
        customers: 1,
        products: 1,
        categories: 1,
      });

      // The demo company's answers are unchanged.
      expect(await answerBusinessQuestion(testEnv, DEMO_ORG, "sales_by_city")).toEqual(
        EXPECTED.sales_by_city
      );
    } finally {
      await withTestDb((client) => cleanupOrg(client, otherOrg));
    }
  });
});
