# Step 03: Resources and Prompts - Notes

**Live MCP Server URL:** https://learn-mcp-step-03.muhammadowais.workers.dev/mcp

## What This Server Does

A notes management system demonstrating all three MCP primitives: **tools**, **resources**, and **prompts**.

### Tools (Model-controlled)
- **`list_notes`** - List all notes with IDs and titles
- **`get_note`** - Retrieve a specific note's full content by ID
- **`create_note`** - Create a new note with title and content
- **`delete_note`** - Permanently delete a note by ID

### Resources (Application/host-controlled)
- **`note://{id}`** - Resource template exposing each note as a browsable resource
- Clients can attach notes to conversations without the model deciding
- Returns plain text content of the note

### Prompts (User-controlled)
- **`summarize_notes`** - User-invoked workflow to summarize all notes (or by tag)
- Returns instructions for the model to list, read, and summarize notes

Built with:
- TypeScript and Cloudflare Workers
- MCP SDK v2 (`@modelcontextprotocol/server`)
- Cloudflare's stateless `createMcpHandler` (from `agents/mcp/server`)
- Zod 4 for input validation
- Workers KV for persistent storage

## The Three MCP Primitives: Who Controls What

| Primitive | Controller | When Used | Example in This Server |
|-----------|-----------|-----------|------------------------|
| **Tools** | The AI model (Claude) | Model reads descriptions and decides which to call based on conversation | `create_note` - called when Claude understands user wants to save something |
| **Resources** | The host app or user | User/app browses and explicitly attaches to conversation | `note://abc123` - user attaches a specific note as context |
| **Prompts** | The user | User picks from menu (slash command or dropdown) | `/summarize_notes` - user explicitly invokes the workflow |

**Key insight:** The same data (notes) is reachable all three ways. This gives users maximum flexibility: the model can fetch notes autonomously (tools), users can attach specific notes (resources), or users can trigger a pre-built workflow (prompts).

## Resources Implementation

### Resource Template: `note://{id}`

Each note is exposed as a resource with a URI pattern:

```typescript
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
    const noteJson = await env.NOTES.get(`note:${id}`);
    
    if (!noteJson) {
      throw new Error(`Note '${id}' not found`);
    }
    
    const note = JSON.parse(noteJson) as Note;
    
    return {
      contents: [{
        uri: uri.href,
        mimeType: "text/plain",
        text: `${note.title}\n\n${note.content}\n\n---\nCreated: ${note.createdAt}\nLast updated: ${note.updatedAt}`,
      }],
    };
  }
);
```

**What happens automatically:**
- SDK v2 handles `resources/list` - returns all registered resources
- SDK v2 handles `resources/templates/list` - advertises the `note://{id}` pattern
- SDK v2 handles `resources/read` - calls your read callback when a URI is requested

### List-Changed Notifications

When notes are created or deleted, the server notifies clients:

```typescript
// In create_note tool
await env.NOTES.put(`note:${id}`, JSON.stringify(note));
server.sendResourceListChanged();

// In delete_note tool
await env.NOTES.delete(`note:${noteId}`);
server.sendResourceListChanged();
```

**Important constraint:** With `createMcpHandler`'s stateless design, notifications only reach clients with an active `subscriptions/listen` stream on the same handler instance. For production real-time notifications, use:
- Persistent connections (WebSocket/SSE)
- External pub/sub systems (Cloudflare Pub/Sub, Redis, etc.)

The notification mechanism is correct and working—the delivery constraint is architectural.

## Prompts Implementation

### `summarize_notes` Prompt

```typescript
server.registerPrompt(
  "summarize_notes",
  {
    title: "Summarize my notes",
    description: "Generate a summary of your notes, optionally filtered by tag",
    argsSchema: z.object({
      tag: z.string().optional().describe("Optional tag to filter notes"),
    }),
  },
  ({ tag }) => {
    const tagInstruction = tag ? ` tagged with "${tag}"` : "";
    
    return {
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: `Please summarize my notes${tagInstruction}. First, use the list_notes tool to see all available notes. Then read the full content of each note using either the get_note tool or by reading the note://{id} resources directly. Finally, write a concise summary organized by theme. If there are actionable items, list them at the end.`,
        },
      }],
    };
  }
);
```

**MCP Spec constraints:**
- Argument schemas are **string-only** (even though we might want `tag` to be an array, it must be a string)
- Prompts return `messages[]`, not data
- No side effects—just builds instructions for the model

## Why MCP Prompts Are Rarely Used Today

Prompts are still part of the MCP specification and not deprecated, but **MCP's maintainers say they have mostly fallen out of use**. Here's why:

### The Problem with Prompts

1. **Static templates only** - Prompts just return pre-written message templates. They can't contain logic, loops, or conditionals.
2. **User must invoke explicitly** - The model can't load a prompt when it recognizes the need. The user has to know the prompt exists and pick it.
3. **Client UI dependency** - Each client shows prompts differently (slash commands, menus, search). Some clients barely surface them.
4. **No composition** - You can't chain prompts or build complex workflows from them.

### How Skills Over MCP (Step 10) Differ

**Skills** are the modern replacement for prompts. They solve all the problems above:

| Aspect | Prompts (Step 3) | Skills over MCP (Step 10) |
|--------|-----------------|---------------------------|
| **Who picks it** | User explicitly invokes from menu | Model loads when it recognizes the need |
| **When it loads** | User types `/summarize_notes` or picks from menu | Model sees the skill name/description in `skills/list` and decides to fetch it |
| **What it contains** | Static message template with instructions | Full procedure with logic, conditionals, loops, and sub-tasks |
| **How it's delivered** | Built into prompt handler | Served as `skill://{name}` resource, fetched via `resources/read` |
| **Portability** | Depends on client UI for discoverability | Works across any MCP client—model-driven, not UI-driven |
| **Composability** | Can't chain or nest | Can call other skills, tools, and resources |

### Example: Summarize Notes as a Skill vs Prompt

**As a prompt (what we built in step 3):**
```
User: (types /summarize_notes or picks from menu)
Server: Returns static message: "Please summarize my notes..."
Model: Follows the instructions
```

**As a skill (what step 10 teaches):**
```
User: "Give me a summary of my notes"
Model: (sees "summarize-notes" skill in skills/list)
Model: (fetches skill://summarize-notes via resources/read)
Model: (executes the skill's procedure, which can have conditionals like "if >10 notes, group by date")
```

### Why Skills Work Better Across Clients

1. **Model-driven discovery** - The model sees the skill in `skills/list` and loads it when relevant. No client UI required.
2. **Uniform behavior** - Every client that supports MCP resources can use skills. No special prompt UI needed.
3. **Richer procedures** - Skills can contain multi-step logic, not just static text.
4. **Better composition** - Skills can call other skills, creating reusable building blocks.

**The key shift:** Prompts put the burden on the user (know it exists, invoke it). Skills put the burden on the model (discover it, load it, execute it). This matches how AI agents actually work.

## Testing in Claude

1. Settings → Connectors → "+ Add Connector"
2. Name: `Stockroom Notes (Step 03)`
3. URL: `https://learn-mcp-step-03.muhammadowais.workers.dev/mcp`
4. Save

### Testing Tools
Try natural prompts like:
- "Save a note that..."
- "What notes do I have?"
- "Show me the note about X"

### Testing Resources
In Claude Desktop (if the UI supports browsing resources):
- Look for available resources in the connector panel
- Attach a `note://{id}` resource to the conversation
- Ask Claude to read it

### Testing Prompts
In Claude Desktop (if the UI supports prompts):
- Look for `/summarize_notes` in the slash command menu or prompt picker
- Invoke it with or without a tag argument
- Claude should list notes, read them, and write a summary

**Note:** Client support for resources and prompts varies. Tools work everywhere; resources and prompts depend on the client's MCP implementation.

## Testing in ChatGPT

1. Settings → Beta features → Custom MCP servers
2. Add server with the live URL

Same test prompts work across both clients for tools. Resource and prompt support depends on ChatGPT's MCP implementation.

## Key Files

- `src/index.ts` - Main server with tools, resources, and prompts
- `src/bad-tool-example.ts` - Anti-pattern example from step 2 (still present)
- `TOOL-DESIGN-COMPARISON.md` - From step 2 (still relevant)
- `wrangler.toml` - Workers config with KV binding
- `package.json` - Dependencies (agents, MCP SDK v2, Zod 4)

## Feature Classification Review

This section analyzes each feature in the server and explains why it's classified as a tool, resource, or prompt, and whether anything should move between categories.

### Tools (Model-Controlled)

#### ✅ `list_notes` - Correctly a Tool
**What it does:** Lists all notes with IDs, titles, and timestamps.

**Why it's a tool:**
- The model decides when to call it (user says "what notes do I have?")
- Has logic: fetches from KV, sorts by date, formats output
- Returns dynamic data based on current state
- Could have parameters in the future (filtering, pagination, search)

**Should it be something else?** No. This is not static reference data the user would attach. It's a query the model runs on-demand.

#### ⚠️ `get_note` - Tool, but Overlaps with Resources
**What it does:** Retrieves a specific note's full content by ID.

**Why it's a tool:**
- The model decides which note to fetch based on conversation
- Takes a parameter (`noteId`)
- Has error handling (note not found)

**Why it could be a resource instead:**
- Getting a note by ID is exactly what `note://{id}` resources do
- Users could attach the resource directly instead of asking the model to fetch it

**Should it move?** No, but it's intentional redundancy. This step demonstrates that **the same data can be reachable via tools AND resources**:
- **Tool approach:** User says "show me note X" → Model calls `get_note` → Returns content
- **Resource approach:** User browses resources → Attaches `note://X` → Content is in conversation

Both are valid. In production, you'd choose one approach or keep both for flexibility.

#### ✅ `create_note` - Correctly a Tool
**What it does:** Creates a new note with title and content.

**Why it's a tool:**
- Has side effects (writes to KV storage)
- The model decides when to create a note based on user intent
- Takes validated parameters (title, content with length limits)
- Sends a notification after creating

**Should it be something else?** No. Resources are read-only. Prompts have no side effects. Only tools can create data.

#### ✅ `delete_note` - Correctly a Tool
**What it does:** Permanently deletes a note by ID.

**Why it's a tool:**
- Has side effects (deletes from KV storage)
- The model decides when deletion is appropriate
- Marked as `destructiveHint: true` (requires confirmation)
- Sends a notification after deleting

**Should it be something else?** No. Same reasoning as `create_note` - only tools can modify/delete data.

### Resources (Application/Host-Controlled)

#### ✅ `note://{id}` - Correctly a Resource
**What it does:** Exposes each note as a browsable resource with a stable URI.

**Why it's a resource:**
- Read-only reference data
- Users can browse available notes and attach them explicitly
- Has a stable URI pattern that doesn't change
- Represents data that exists independently of any conversation
- The app/user decides what to attach, not the model

**Should it be something else?** No. This is the textbook use case for resources: reference data the user wants to attach to a conversation.

**Relationship with `get_note` tool:** Both provide access to the same note data:
- Resource: User-driven ("I want this note in context")
- Tool: Model-driven ("Let me fetch the note you're asking about")

This is intentional flexibility, not duplication.

### Prompts (User-Controlled)

#### ⚠️ `summarize_notes` - Correct for Teaching, Wrong for Production
**What it does:** User-invoked workflow that tells the model to list notes, read them, and write a summary.

**Why it's a prompt:**
- User explicitly invokes it (like a slash command `/summarize_notes`)
- Returns a static message template
- No side effects - just instructions for the model

**Should it be something else?** Yes, in production this should be a **skill** (step 10), not a prompt:

| Aspect | Current (Prompt) | Should Be (Skill) |
|--------|-----------------|-------------------|
| **Discovery** | User must know it exists and invoke it | Model sees it in `skills/list` and loads when relevant |
| **Invocation** | User types `/summarize_notes` | User says "summarize my notes" → model loads skill |
| **Content** | Static message template | Full procedure with logic, conditionals |
| **Portability** | Depends on client UI (some don't show prompts) | Works everywhere (model-driven) |

**Why it's a prompt in this step:** Pedagogical reasons. The step teaches all three MCP primitives. In step 10, we'll convert this to a skill and see why that's better.

### Summary: Should Anything Move?

**No changes needed for this step.** The classifications are intentionally designed to teach:

1. ✅ **Tools for actions and mutations** - `list_notes`, `create_note`, `delete_note` are correct
2. ✅ **Resources for reference data** - `note://{id}` is correct
3. ✅ **Tools AND resources for the same data** - `get_note` tool + `note://{id}` resource demonstrates flexibility
4. ⚠️ **Prompt as a teaching artifact** - `summarize_notes` demonstrates prompts, but step 10 will show why skills are better

**In a production server**, you might:
- Remove `get_note` tool if resources are sufficient (users attach notes explicitly)
- OR remove `note://{id}` resources if model-driven fetching is preferred
- Convert `summarize_notes` prompt to a skill (step 10)

**For this learning step**, keep everything as-is. The redundancy teaches important concepts about primitive choice.

## Architecture Decisions

### Why Resources for Notes?

Notes are reference data the user might want to attach to a conversation. Making them resources means:
- User can browse available notes
- User can attach specific notes without the model deciding
- Notes become conversation context, not just tool output

This is better UX than "Claude, fetch note X" every time the user wants to reference it.

### Why a Prompt for Summarization?

This step demonstrates prompts for pedagogical reasons—to show all three primitives. In a real production server, this would be a **skill** (step 10) instead, because:
- The model could load it automatically when the user says "summarize my notes"
- It could contain logic (e.g., group by date if >10 notes)
- It would work across all clients, not just those with prompt UI

The prompt is here to teach the concept, not because it's the best design choice.

## How to Run Locally

```bash
cd step-03-resources-and-prompts
npm install
npm run dev
```

The server runs at http://127.0.0.1:8787/mcp

Test with MCP Inspector:
```bash
npx @modelcontextprotocol/inspector http://127.0.0.1:8787/mcp
```

## How to Deploy

```bash
npm run typecheck  # Verify types
npm run deploy     # Deploy to Cloudflare
```

After deployment, Wrangler prints your live URL.

---

## Reflection

### What I learned

I learned that **MCP has three primitives, not one**, and each is controlled by a different party: tools by the model, resources by the app/user, and prompts by the user. The same data can be exposed all three ways, giving maximum flexibility. Tools are what most servers focus on, but resources solve a different problem: letting users explicitly attach context rather than relying on the model to fetch it.

I also learned that **prompts have largely fallen out of use** in favor of skills over MCP. Prompts are static message templates that users must invoke explicitly, while skills are full procedures the model can load on-demand. Skills are more portable (no client UI dependency), more powerful (can contain logic), and more discoverable (model-driven). This step teaches prompts for completeness, but step 10's skill approach is the modern pattern.

Finally, I learned the **notification constraint of stateless HTTP**: `server.sendResourceListChanged()` works correctly, but the notification only reaches clients with an active subscription stream on the same handler instance. For production real-time updates, you'd use persistent connections (WebSocket/SSE) or external pub/sub.

### What was hard and how I got past it

The hardest part was figuring out the **correct SDK v2 API for resources**. My first attempt used `server.setRequestHandler("resources/list", ...)` and `server.setRequestHandler("resources/read", ...)`, which are low-level handlers. Those methods don't exist on `McpServer` in SDK v2.

The breakthrough came from running `node -e "const {McpServer} = require('@modelcontextprotocol/server'); ..."` to inspect the actual instance methods, which revealed `registerResource()` and `ResourceTemplate`. The SDK v2 API is higher-level: you register a resource with `server.registerResource()`, and the SDK automatically handles `resources/list`, `resources/templates/list`, and `resources/read` for you. Once I saw the actual signature and understood the pattern, the implementation was straightforward.

The second challenge was understanding the **notification delivery constraint**. The code is correct—`server.sendResourceListChanged()` does send the notification—but I had to explain *why* it might not reach the client in a stateless HTTP architecture. Reading the agents package docs on `createMcpHandler` clarified that notifications are isolate-local, and the step README's prompt explicitly asked me to explain why this is fine for this step.

### What I will learn next on my own

I want to understand **how different MCP clients surface resources and prompts**. The spec defines them, but each client can implement the UI however it wants. I'll test the same step-03 server in Claude Desktop, Claude Code, ChatGPT, and the MCP Inspector to see:
- How resources are browsed (if at all)
- Where prompts appear (slash commands, menus, search)
- Whether clients show resource templates or just individual resources
- How subscriptions and notifications behave in each client

I also want to explore **when resources beat tools**. The step teaches "reference data the user wants to attach," but I'll experiment with other use cases: live logs, schemas, config files, documentation. I'll compare fetching the same data via tool vs resource and measure the difference in model behavior—does explicitly attached context (resources) lead to better answers than model-fetched context (tools)?
