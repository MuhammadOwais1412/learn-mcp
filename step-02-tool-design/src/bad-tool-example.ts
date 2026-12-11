/**
 * BAD TOOL DESIGN EXAMPLE
 *
 * This is a deliberately poorly designed version of create_note.
 * DO NOT USE THIS IN PRODUCTION.
 *
 * This file exists only to demonstrate anti-patterns.
 */

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { env as workersEnv } from "cloudflare:workers";

const env = workersEnv as Env;

function generateNoteId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 9);
  return `${timestamp}-${random}`;
}

/**
 * Example of how NOT to register a tool.
 * Compare this with the good version in index.ts.
 */
export function registerBadTool(server: McpServer) {
  server.registerTool(
    // ❌ BAD: Vague name with no verb
    "note",
    {
      // ❌ BAD: No description at all
      description: "",

      // ❌ BAD: Loose schema - everything optional, no limits, no descriptions
      inputSchema: z.object({
        title: z.string().optional(),
        content: z.string().optional(),
      }),

      // ❌ BAD: No annotations (host assumes worst case)
      annotations: {},
    },
    // ❌ BAD: Handler throws errors instead of returning them
    async ({ title, content }) => {
      // ❌ BAD: No validation - accepts empty/undefined values
      if (!title) {
        throw new Error("Title missing"); // ❌ Crashes the transport
      }

      const now = new Date().toISOString();
      const id = generateNoteId();

      const note = {
        id,
        title,
        content: content || "", // ❌ Silent fallback hides problems
        createdAt: now,
        updatedAt: now,
      };

      await env.NOTES.put(`note:${id}`, JSON.stringify(note));

      // ❌ BAD: Vague success message without the ID
      // Claude can't reference what it just created
      return {
        content: [
          {
            type: "text",
            text: "Success",
          },
        ],
        // ❌ BAD: No structured output
      };
    }
  );
}
