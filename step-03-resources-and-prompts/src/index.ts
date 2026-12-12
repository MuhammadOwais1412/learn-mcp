import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import { env as workersEnv } from "cloudflare:workers";

// Type assertion to tell TypeScript about our bindings
const env = workersEnv as Env;

/**
 * Note structure stored in KV.
 * Each note is stored with key pattern: note:<id>
 */
interface Note {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Generate a unique ID for a note.
 * Uses timestamp + random string for uniqueness.
 */
function generateNoteId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 9);
  return `${timestamp}-${random}`;
}

/**
 * MCP handler created once at module level.
 * The factory function builds a fresh McpServer for every request,
 * ensuring no state is shared between concurrent requests.
 */
const mcpHandler = createMcpHandler(
  // Factory function: builds a fresh server for each request
  () => {
    const server = new McpServer({
      name: "learn-mcp-step-03",
      version: "0.1.0",
    });

    // Register list_notes tool
    server.registerTool(
      "list_notes",
      {
        description:
          "List all notes with their IDs, titles, and timestamps. Use this when the user wants to see all their notes, browse notes, or find a note to read or delete.",
        inputSchema: z.object({}),
        annotations: {
          readOnlyHint: true,
        },
      },
      async () => {
        // List all keys with the note: prefix
        // env is accessed from the factory's closure
        const list = await env.NOTES.list({ prefix: "note:" });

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

        // Fetch all notes
        const notes: Note[] = [];
        for (const key of list.keys) {
          const noteJson = await env.NOTES.get(key.name);
          if (noteJson) {
            notes.push(JSON.parse(noteJson) as Note);
          }
        }

        // Sort by creation date, newest first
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

    // Register get_note tool
    server.registerTool(
      "get_note",
      {
        description:
          "Get the full content of a specific note by its ID. Use this when the user wants to read, view, or check the details of a particular note.",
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
        const noteJson = await env.NOTES.get(`note:${noteId}`);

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

    // Register create_note tool
    server.registerTool(
      "create_note",
      {
        description:
          "Create a new note with a title and content. Use this when the user wants to save information, create a reminder, or store any text for later.",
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
          destructiveHint: false, // Creates new data but doesn't modify or delete existing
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
        };

        await env.NOTES.put(`note:${id}`, JSON.stringify(note));

        // Notify clients that the resource list has changed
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

    // Register delete_note tool
    server.registerTool(
      "delete_note",
      {
        description:
          "Permanently delete a note by its ID. Use this when the user explicitly asks to remove or delete a specific note. This action cannot be undone.",
        inputSchema: z.object({
          noteId: z
            .string()
            .min(1)
            .describe("The unique ID of the note to delete. Get this from list_notes."),
        }),
        annotations: {
          destructiveHint: true, // Deletes data permanently
        },
      },
      async ({ noteId }) => {
        // Check if note exists first
        const noteJson = await env.NOTES.get(`note:${noteId}`);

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
        await env.NOTES.delete(`note:${noteId}`);

        // Notify clients that the resource list has changed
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

    // ===== RESOURCES =====

    // Register a resource template for note://{id}
    // This exposes every note as a browsable resource
    server.registerResource(
      "note",
      new ResourceTemplate("note://{id}", { list: undefined }),
      {
        title: "Note",
        description: "A note by ID",
        mimeType: "text/plain",
      },
      async (uri, context) => {
        // Extract the note ID from the URI template parameters
        const id = context.id as string;

        // Read the note from KV
        const noteJson = await env.NOTES.get(`note:${id}`);

        if (!noteJson) {
          throw new Error(`Note '${id}' not found`);
        }

        const note = JSON.parse(noteJson) as Note;

        // Return the note content as plain text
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

    // Register a prompt for summarizing notes
    // User picks this from a menu (like a slash command)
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
