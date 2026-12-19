import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  validateToken,
  exchangeGitHubCode,
  getGitHubUser,
  findOrCreateUser,
  createAccessToken,
  type UserContext,
} from "./simple-auth";

/**
 * Note structure stored in KV.
 * Each note is now scoped to org and user: org:<orgId>:user:<userId>:note:<id>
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
 * Create MCP server for an authenticated user.
 */
function createAuthenticatedMcpServer(env: Env, userContext: UserContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  const { userId, orgId, role } = userContext;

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

/**
 * Return 401 Unauthorized with OAuth discovery metadata.
 */
function unauthorized(env: Env): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32001,
        message: "Unauthorized",
      },
    }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer resource_metadata="${env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource"`,
      },
    }
  );
}

/**
 * Worker fetch handler with simplified OAuth
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // OAuth authorization endpoint
    if (url.pathname === "/oauth/authorize") {
      const clientId = url.searchParams.get("client_id");
      const redirectUri = url.searchParams.get("redirect_uri");
      const state = url.searchParams.get("state");

      if (!clientId || !redirectUri) {
        return new Response("Missing required parameters", { status: 400 });
      }

      // Redirect to GitHub OAuth
      const githubAuthUrl = new URL("https://github.com/login/oauth/authorize");
      githubAuthUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
      githubAuthUrl.searchParams.set("redirect_uri", `${env.BETTER_AUTH_URL}/oauth/callback`);
      githubAuthUrl.searchParams.set("scope", "user:email");
      githubAuthUrl.searchParams.set("state", JSON.stringify({ clientId, redirectUri, state }));

      return Response.redirect(githubAuthUrl.toString(), 302);
    }

    // OAuth callback from GitHub
    if (url.pathname === "/oauth/callback") {
      const code = url.searchParams.get("code");
      const stateParam = url.searchParams.get("state");

      if (!code || !stateParam) {
        return new Response("Missing code or state", { status: 400 });
      }

      try {
        const state = JSON.parse(stateParam);

        // Exchange code for GitHub access token
        const githubToken = await exchangeGitHubCode(code, env);

        // Get GitHub user info
        const githubUser = await getGitHubUser(githubToken);

        // Find or create user in our database
        const { userId, orgId } = await findOrCreateUser(githubUser, env);

        // Create our MCP access token
        const accessToken = await createAccessToken(userId, orgId, env);

        // Redirect back to MCP client with the code
        const redirectUrl = new URL(state.redirectUri);
        redirectUrl.searchParams.set("code", accessToken);
        if (state.state) {
          redirectUrl.searchParams.set("state", state.state);
        }

        return Response.redirect(redirectUrl.toString(), 302);
      } catch (error) {
        console.error("OAuth callback error:", error);
        const message = error instanceof Error ? error.message : "Unknown error";
        return new Response(`OAuth error: ${message}`, { status: 500 });
      }
    }

    // OAuth token endpoint
    if (url.pathname === "/oauth/token") {
      const formData = await request.formData();
      const code = formData.get("code");

      if (!code || typeof code !== "string") {
        return new Response(
          JSON.stringify({ error: "invalid_request" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }

      // The "code" is actually our JWT token from the callback
      return new Response(
        JSON.stringify({
          access_token: code,
          token_type: "Bearer",
          expires_in: 3600,
        }),
        {
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    // OAuth metadata
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return new Response(
        JSON.stringify({
          issuer: env.BETTER_AUTH_URL,
          authorization_endpoint: `${env.BETTER_AUTH_URL}/oauth/authorize`,
          token_endpoint: `${env.BETTER_AUTH_URL}/oauth/token`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code"],
        }),
        {
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    // MCP protected-resource metadata
    if (url.pathname === "/.well-known/mcp-protected-resource") {
      return new Response(
        JSON.stringify({
          authorization_servers: [`${env.BETTER_AUTH_URL}/.well-known/oauth-authorization-server`],
        }),
        {
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    // MCP endpoint - requires authentication
    if (url.pathname === "/mcp") {
      const authorization = request.headers.get("Authorization");
      const userContext = await validateToken(authorization, env);

      if (!userContext) {
        return unauthorized(env);
      }

      // Create MCP handler with user context
      const mcpHandler = createMcpHandler(
        () => createAuthenticatedMcpServer(env, userContext),
        { route: "/mcp" }
      );

      return mcpHandler(request, env, ctx);
    }

    // All other routes: 404
    return new Response("Not Found", { status: 404 });
  },
};
