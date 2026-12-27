import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { getAuth, mcpResource } from "./auth";
import { handleConsentPage, handleSignInPage } from "./pages";
import { resolveTenant, type Tenant } from "./tenant";
import {
  answerBusinessQuestion,
  answerBusinessQuestionOutputSchema,
  compareDesigns,
  compareDesignsOutputSchema,
  describeSchema,
  describeSchemaOutputSchema,
  questionColumns,
  questionNameSchema,
  type SchemaDescription,
  type SalesRow,
} from "./sales";

function formatValue(value: string | number): string {
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  return value;
}

function formatRows(rows: SalesRow[]): string {
  if (rows.length === 0) return "(no rows)";
  return rows
    .map((row) =>
      "• " +
      Object.entries(row)
        .map(([column, value]) => `${column}: ${formatValue(value)}`)
        .join(", ")
    )
    .join("\n");
}

function formatSchemaText(schema: SchemaDescription): string {
  return schema.tables
    .map((table) => {
      const columns = table.columns
        .map((column) => `${column.name} ${column.dataType}${column.nullable ? "" : " NOT NULL"}`)
        .join(", ");
      const keys = [`primary key (${table.primaryKey.join(", ")})`];
      for (const fk of table.foreignKeys) {
        keys.push(
          `foreign key (${fk.columns.join(", ")}) references ${fk.referencesTable} (${fk.referencesColumns.join(", ")})`
        );
      }
      return `${table.name}:\n  columns: ${columns}\n  keys: ${keys.join("; ")}`;
    })
    .join("\n\n");
}

function toolError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Create the MCP server for one request, acting for one tenant.
 */
function createAuthenticatedMcpServer(env: Env, tenant: Tenant): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  const { orgId, role } = tenant;

  // ===== TOOLS =====

  // Explain the normalized sales schema for any signed-in company.
  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe the Stockroom sales database for the signed-in user's company: the tables, their columns and types, primary keys and foreign keys. Use this when the user asks how the sales data is organized, what a table contains, or how orders, customers, products and categories relate. Returns the schema only, with no business rows.",
      inputSchema: z.object({}),
      outputSchema: describeSchemaOutputSchema,
      annotations: {
        readOnlyHint: true,
      },
    },
    async () => {
      try {
        const schema = await describeSchema(env);
        return {
          content: [
            {
              type: "text",
              text: `Stockroom sales schema (each company's rows are kept apart by org_id):\n\n${formatSchemaText(schema)}`,
            },
          ],
          structuredContent: schema,
        };
      } catch (error) {
        return toolError(`Could not read the sales schema: ${errorMessage(error)}`);
      }
    }
  );

  // Answer one of ten named business questions using fixed SQL.
  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer a business question about the signed-in user's company's sales. Choose one of ten named questions; each runs a fixed, parameterized query, so the model never writes SQL. Use monthly_revenue, top_products_by_revenue, top_products_by_units, best_customers, sales_by_category, sales_by_city, average_order_value, monthly_order_count, revenue_by_month_and_category or repeat_customers.",
      inputSchema: z.object({
        question: questionNameSchema,
      }),
      outputSchema: answerBusinessQuestionOutputSchema,
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ question }) => {
      try {
        const result = { question, rows: await answerBusinessQuestion(env, orgId, question) };
        const text =
          result.rows.length === 0
            ? `No sales data is loaded for this company, so "${question}" returned no rows.`
            : `${question} (${result.rows.length} row${result.rows.length === 1 ? "" : "s"}):\n${formatRows(result.rows)}`;
        return {
          content: [{ type: "text", text }],
          structuredContent: result,
        };
      } catch (error) {
        return toolError(`Could not answer "${question}": ${errorMessage(error)}`);
      }
    }
  );

  // Show what the flat spreadsheet and the normalized tables each report.
  server.registerTool(
    "compare_designs",
    {
      description:
        "Compare the answer to one of the ten named business questions from the normalized sales tables with the same answer from the original flat spreadsheet (staging.flat_sales) for the signed-in user's company. Also reports the flat table's design problems: customers listed with more than one city and rows that pack several products into one cell. Use this when the user asks why normalization matters, why the old spreadsheet disagreed with itself, or how the designs differ.",
      inputSchema: z.object({
        question: questionNameSchema,
      }),
      outputSchema: compareDesignsOutputSchema,
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ question }) => {
      try {
        const result = await compareDesigns(env, orgId, question);
        const { valueColumns } = questionColumns(question);

        const diffLines =
          result.differences.length === 0
            ? "No differences for this question; the flat table needed the repeating groups split on the fly, but its repeated facts did not change this answer for this company."
            : result.differences
                .map((diff) => {
                  const key =
                    Object.entries(diff.key)
                      .map(([column, value]) => `${column}=${value}`)
                      .join(", ") || "overall";
                  const show = (row: SalesRow | null) =>
                    row === null
                      ? "missing"
                      : valueColumns
                          .map((column) => `${column}: ${formatValue(row[column])}`)
                          .join(", ");
                  return `• ${key}: normalized ${show(diff.normalized)} | flat ${show(diff.flat)}`;
                })
                .join("\n");

        const anomalyLines: string[] = [];
        const { anomalies } = result;
        if (anomalies.customersWithMultipleCities.length > 0) {
          anomalyLines.push("Customers with more than one city in staging.flat_sales:");
          for (const customer of anomalies.customersWithMultipleCities) {
            anomalyLines.push(
              `• ${customer.name} (${customer.customerId}): ${customer.cities.join(", ")}`
            );
          }
        }
        if (anomalies.rowsWithMultipleProducts.length > 0) {
          anomalyLines.push("Rows packing several products into one cell:");
          for (const row of anomalies.rowsWithMultipleProducts) {
            anomalyLines.push(`• ${row.orderId} (${row.orderDate}): ${row.productsCell}`);
          }
        }
        if (anomalyLines.length === 0) {
          anomalyLines.push("No flat-table anomalies found for this company.");
        }
        anomalyLines.push(
          `Row counts: staging.flat_sales has ${anomalies.rowCounts.flatRows} rows for this company; the normalized tables have ${anomalies.rowCounts.orderItems} order items, ${anomalies.rowCounts.customers} customers, ${anomalies.rowCounts.products} products and ${anomalies.rowCounts.categories} categories.`
        );

        return {
          content: [
            {
              type: "text",
              text:
                `compare_designs: ${question}\n\n` +
                `Differences between the designs:\n${diffLines}\n\n` +
                `Flat-table anomalies:\n${anomalyLines.join("\n")}`,
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        return toolError(`Could not compare designs for "${question}": ${errorMessage(error)}`);
      }
    }
  );

  // Admin-only tool: list company members from D1 (auth database).
  server.registerTool(
    "list_company_members",
    {
      description:
        "List all members of your organization. Admin only. Shows user IDs, emails, and roles.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
      },
    },
    async () => {
      // Check role - admins only
      if (role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Error: Permission denied. This tool is only available to organization administrators.",
            },
          ],
          isError: true,
        };
      }

      // Query members of this organization from the auth database (D1).
      const result = await env.AUTH_DB.prepare(
        `SELECT m.userId, m.role, u.email, u.name
         FROM member m
         JOIN user u ON m.userId = u.id
         WHERE m.organizationId = ?
         ORDER BY m.role DESC, u.name`
      )
        .bind(orgId)
        .all<{ userId: string; role: string; email: string; name: string }>();

      if (!result.results || result.results.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No members found in your organization.",
            },
          ],
        };
      }

      const memberList = result.results
        .map((m) => `• ${m.name} (${m.email}) - ${m.role}`)
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `Organization members (${result.results.length}):\n\n${memberList}`,
          },
          {
            type: "resource",
            resource: {
              uri: "org://members",
              mimeType: "application/json",
              text: JSON.stringify(result.results, null, 2),
            },
          },
        ],
      };
    }
  );

  return server;
}

function forbidden(): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: {
        code: -32003,
        message: "Forbidden: you are not a member of this company.",
      },
      id: null,
    },
    { status: 403 }
  );
}

/**
 * Serve /mcp. requireMcpAuth checks the bearer token against this auth
 * instance's signing keys (signature, issuer, audience, expiry and azp) and
 * returns the RFC 9728 challenge when the token is missing or invalid.
 */
async function handleMcp(request: Request, env: Env): Promise<Response> {
  const resource = mcpResource(env);

  const protectedRoute = requireMcpAuth(
    getAuth(env),
    async (verifiedRequest, claims) => {
      const tenant = await resolveTenant(env, claims);
      if (!tenant) return forbidden();

      const authorization = verifiedRequest.headers.get("authorization") ?? "";
      const scope = typeof claims.scope === "string" ? claims.scope : "";
      const authInfo: AuthInfo = {
        token: authorization.replace(/^Bearer\s+/i, ""),
        clientId: typeof claims.azp === "string" ? claims.azp : "",
        scopes: scope.split(" ").filter(Boolean),
        ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
        resource: new URL(resource),
      };

      // The handler is stateless and keeps nothing between requests. Building
      // it here lets the server factory close over this request's env and
      // tenant; the factory still builds a fresh MCP server per request.
      const handler = createMcpHandler(() => createAuthenticatedMcpServer(env, tenant), {
        legacy: "reject",
      });
      return handler.fetch(verifiedRequest, { authInfo });
    },
    { resource }
  );

  return protectedRoute(request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      return handleMcp(request, env);
    }

    if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) {
      return getAuth(env).handler(request);
    }

    // OAuth discovery: protected-resource metadata from mcp(), and
    // authorization-server metadata from the OAuth provider.
    if (pathname.startsWith("/.well-known/")) {
      return getAuth(env).handler(request);
    }

    if (pathname === "/sign-in") {
      return handleSignInPage(getAuth(env), request);
    }

    if (pathname === "/consent") {
      return handleConsentPage(getAuth(env), request);
    }

    return new Response("Not Found", { status: 404 });
  },
};
