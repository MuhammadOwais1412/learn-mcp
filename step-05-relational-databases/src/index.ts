import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate, type AuthInfo } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { getAuth, mcpResource } from "./auth";
import { handleConsentPage, handleSignInPage } from "./pages";
import { resolveTenant, type Tenant } from "./tenant";

/**
 * Note structure stored in KV.
 * Each note is scoped to org and user: org:<orgId>:user:<userId>:note:<id>
 */
interface Note {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  userId: string;
  orgId: string;
}

/**
 * Generate a unique ID for a note.
 */
function generateNoteId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 9);
  return `${timestamp}-${random}`;
}

/**
 * Build KV key for a user's note.
 */
function getNoteKey(orgId: string, userId: string, noteId: string): string {
  return `org:${orgId}:user:${userId}:note:${noteId}`;
}

/**
 * Get KV prefix for all of a user's notes.
 */
function getUserNotesPrefix(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:note:`;
}

/**
 * Create the MCP server for one request, acting for one tenant.
 */
function createAuthenticatedMcpServer(env: Env, tenant: Tenant): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  const { userId, orgId, role } = tenant;

  // ===== TOOLS =====

  // List notes - scoped to authenticated user
  server.registerTool(
    "list_notes",
    {
      description:
        "List all your notes with their IDs, titles, and timestamps. Use this when you want to see all your notes, browse notes, or find a note to read or delete.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
      },
    },
    async () => {
      const prefix = getUserNotesPrefix(orgId, userId);
      const list = await env.NOTES.list({ prefix });

      if (list.keys.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No notes found. Create your first note with create_note.",
            },
          ],
        };
      }

      const notes: Note[] = [];
      for (const key of list.keys) {
        const noteJson = await env.NOTES.get(key.name);
        if (noteJson) {
          notes.push(JSON.parse(noteJson) as Note);
        }
      }

      notes.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const summary = `Found ${notes.length} note${notes.length === 1 ? "" : "s"}:`;
      const notesList = notes.map((note) => ({
        id: note.id,
        title: note.title,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      }));

      return {
        content: [
          {
            type: "text",
            text: `${summary}\n\n${notes.map((n) => `• ${n.title} (ID: ${n.id})`).join("\n")}`,
          },
          {
            type: "resource",
            resource: {
              uri: "notes://list",
              mimeType: "application/json",
              text: JSON.stringify(notesList, null, 2),
            },
          },
        ],
      };
    }
  );

  // Get note - scoped to authenticated user
  server.registerTool(
    "get_note",
    {
      description:
        "Get the full content of a specific note by its ID. Use this when you want to read, view, or check the details of a particular note.",
      inputSchema: z.object({
        noteId: z
          .string()
          .min(1)
          .describe("The unique ID of the note to retrieve. Get this from list_notes."),
      }),
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ noteId }) => {
      const key = getNoteKey(orgId, userId, noteId);
      const noteJson = await env.NOTES.get(key);

      if (!noteJson) {
        return {
          content: [
            {
              type: "text",
              text: `Error: Note with ID '${noteId}' not found. Use list_notes to see available notes.`,
            },
          ],
          isError: true,
        };
      }

      const note = JSON.parse(noteJson) as Note;

      return {
        content: [
          {
            type: "text",
            text: `**${note.title}**\n\n${note.content}\n\n---\nCreated: ${new Date(note.createdAt).toLocaleString()}\nLast updated: ${new Date(note.updatedAt).toLocaleString()}`,
          },
          {
            type: "resource",
            resource: {
              uri: `note://${note.id}`,
              mimeType: "application/json",
              text: JSON.stringify(note, null, 2),
            },
          },
        ],
      };
    }
  );

  // Create note - scoped to authenticated user
  server.registerTool(
    "create_note",
    {
      description:
        "Create a new note with a title and content. Use this when you want to save information, create a reminder, or store any text for later.",
      inputSchema: z.object({
        title: z
          .string()
          .min(1)
          .max(200)
          .describe("The title of the note (1-200 characters). Should be clear and descriptive."),
        content: z
          .string()
          .min(1)
          .max(10000)
          .describe("The content of the note (1-10,000 characters). The main text to save."),
      }),
      annotations: {
        destructiveHint: false,
      },
    },
    async ({ title, content }) => {
      const now = new Date().toISOString();
      const id = generateNoteId();

      const note: Note = {
        id,
        title,
        content,
        createdAt: now,
        updatedAt: now,
        userId,
        orgId,
      };

      const key = getNoteKey(orgId, userId, id);
      await env.NOTES.put(key, JSON.stringify(note));

      server.sendResourceListChanged();

      return {
        content: [
          {
            type: "text",
            text: `Note created successfully!\n\nTitle: ${title}\nID: ${id}\n\nUse get_note with ID '${id}' to read it, or list_notes to see all notes.`,
          },
          {
            type: "resource",
            resource: {
              uri: `note://${id}`,
              mimeType: "application/json",
              text: JSON.stringify(note, null, 2),
            },
          },
        ],
      };
    }
  );

  // Delete note - scoped to authenticated user
  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete a note by its ID. Use this when you explicitly want to remove or delete a specific note. This action cannot be undone.",
      inputSchema: z.object({
        noteId: z
          .string()
          .min(1)
          .describe("The unique ID of the note to delete. Get this from list_notes."),
      }),
      annotations: {
        destructiveHint: true,
      },
    },
    async ({ noteId }) => {
      const key = getNoteKey(orgId, userId, noteId);
      const noteJson = await env.NOTES.get(key);

      if (!noteJson) {
        return {
          content: [
            {
              type: "text",
              text: `Error: Note with ID '${noteId}' not found. Use list_notes to see available notes.`,
            },
          ],
          isError: true,
        };
      }

      const note = JSON.parse(noteJson) as Note;
      await env.NOTES.delete(key);

      server.sendResourceListChanged();

      return {
        content: [
          {
            type: "text",
            text: `Note "${note.title}" (ID: ${noteId}) has been permanently deleted.`,
          },
        ],
      };
    }
  );

  // Admin-only tool: list company members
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

      // Query members of this organization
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

  // ===== RESOURCES =====

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", { list: undefined }),
    {
      title: "Note",
      description: "A note by ID",
      mimeType: "text/plain",
    },
    async (uri, context) => {
      const id = context.id as string;
      const key = getNoteKey(orgId, userId, id);
      const noteJson = await env.NOTES.get(key);

      if (!noteJson) {
        throw new Error(`Note '${id}' not found`);
      }

      const note = JSON.parse(noteJson) as Note;

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\n\n${note.content}\n\n---\nCreated: ${note.createdAt}\nLast updated: ${note.updatedAt}`,
          },
        ],
      };
    }
  );

  // ===== PROMPTS =====

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Generate a summary of your notes, optionally filtered by tag",
      argsSchema: z.object({
        tag: z
          .string()
          .optional()
          .describe("Optional tag to filter notes (not implemented in this step, placeholder for future)"),
      }),
    },
    ({ tag }) => {
      const tagInstruction = tag ? ` tagged with "${tag}"` : "";

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please summarize my notes${tagInstruction}. First, use the list_notes tool to see all available notes. Then read the full content of each note using either the get_note tool or by reading the note://{id} resources directly. Finally, write a concise summary organized by theme. If there are actionable items, list them at the end.`,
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
