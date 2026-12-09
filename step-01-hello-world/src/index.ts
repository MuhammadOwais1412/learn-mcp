import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * MCP handler created once at module level.
 * The factory function builds a fresh McpServer for every request,
 * ensuring no state is shared between concurrent requests.
 */
const mcpHandler = createMcpHandler(
  // Factory function: builds a fresh server for each request
  () => {
    const server = new McpServer({
      name: "learn-mcp-step-01",
      version: "0.1.0",
    });

    // Register the greet tool
    server.registerTool(
      "greet",
      {
        description: "Greet someone by name with a friendly message.",
        inputSchema: z.object({
          name: z.string().min(1).describe("The name of the person to greet"),
        }),
        annotations: {
          readOnlyHint: true,
        },
      },
      async ({ name }) => {
        const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
        return {
          content: [
            {
              type: "text",
              text: greeting,
            },
          ],
        };
      }
    );

    // Register the get_time tool
    server.registerTool(
      "get_time",
      {
        description:
          "Get the current time in a specific timezone. Returns the current date and time formatted for the given IANA timezone (e.g., 'America/New_York', 'Asia/Karachi', 'Europe/London').",
        inputSchema: z.object({
          timezone: z
            .string()
            .optional()
            .describe(
              "IANA timezone name (e.g., 'America/New_York', 'Asia/Karachi'). Defaults to UTC if not provided."
            ),
        }),
        annotations: {
          readOnlyHint: true,
        },
      },
      async ({ timezone }) => {
        const tz = timezone || "UTC";
        const now = new Date();

        try {
          const formatted = now.toLocaleString("en-US", {
            timeZone: tz,
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            timeZoneName: "short",
          });

          return {
            content: [
              {
                type: "text",
                text: `Current time in ${tz}: ${formatted}`,
              },
            ],
          };
        } catch (error) {
          return {
            content: [
              {
                type: "text",
                text: `Error: Invalid timezone '${tz}'. Please use a valid IANA timezone name (e.g., 'America/New_York', 'Asia/Karachi', 'Europe/London').`,
              },
            ],
            isError: true,
          };
        }
      }
    );

    return server;
  },
  // Options: route defaults to "/mcp"
  {
    route: "/mcp",
  }
);

/**
 * Worker fetch handler.
 * Routes /mcp to the MCP handler, returns 404 for everything else.
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // The handler routes /mcp internally, so we just pass through
    return mcpHandler(request, env, ctx);
  },
};
