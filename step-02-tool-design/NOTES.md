# Step 02: Designing Good Tools - Notes

**Live MCP Server URL:** https://learn-mcp-step-02.muhammadowais.workers.dev/mcp

## What This Server Does

A notes management system demonstrating well-designed MCP tools. Four tools with precise schemas, clear descriptions, and proper annotations:

- **`list_notes`** - List all notes with IDs and titles
- **`get_note`** - Retrieve a specific note's full content by ID
- **`create_note`** - Create a new note with title and content
- **`delete_note`** - Permanently delete a note by ID

Built with:
- TypeScript and Cloudflare Workers
- MCP SDK v2 (`@modelcontextprotocol/server`)
- Cloudflare's stateless `createMcpHandler` (from `agents/mcp/server`)
- Zod 4 for input validation
- Workers KV for persistent storage

## Key Design Principles Applied

### 1. Clear Names (verb_noun pattern)
- `list_notes`, `get_note`, `create_note`, `delete_note`
- Each name makes the action obvious
- Under 64 characters (Directory requirement)

### 2. Descriptions Are Contracts
Every tool description:
- States what it does
- Explains when to use it
- Hints at related tools

Example:
```typescript
"Get the full content of a specific note by its ID. Use this when the user 
wants to read, view, or check the details of a particular note."
```

### 3. Tight Input Schemas
- Required fields (`title`, `content`, `noteId`)
- Length limits (title: 1-200 chars, content: 1-10,000 chars)
- `.describe()` on every parameter
- Zod validation catches bad input before the handler runs

### 4. Structured Output
Every tool returns:
- Human-readable text (for chat display)
- Structured JSON resource (for UIs and follow-up calls)

```typescript
content: [
  { type: "text", text: "Human summary..." },
  { 
    type: "resource", 
    resource: { 
      uri: "note://id",
      mimeType: "application/json",
      text: JSON.stringify(note)
    }
  }
]
```

### 5. Proper Annotations
- `readOnlyHint: true` on `list_notes` and `get_note` (safe, no confirmation needed)
- `destructiveHint: false` on `create_note` (creates but doesn't modify existing)
- `destructiveHint: true` on `delete_note` (permanent deletion requires confirmation)

### 6. Recoverable Errors
Return `isError: true` with actionable guidance:
```typescript
return {
  content: [{ 
    type: "text", 
    text: `Error: Note '${noteId}' not found. Use list_notes to see available notes.`
  }],
  isError: true
};
```

## Why Workers KV Instead of Memory?

**The critical reason: Cloudflare runs many copies of your Worker.**

If we stored notes in a Worker's memory:
- User creates a note → stored in the Paris data center's copy
- Next request routes to London → that copy has empty memory
- User asks to list notes → "No notes found"

Workers KV solves this: every copy reads from the same shared store.

## Test Results

Tested with five realistic prompts in Claude and ChatGPT:

| Prompt | Expected Tool(s) | Result |
|--------|-----------------|--------|
| "Save a reminder to call Hamza tomorrow about the Q1 sales report" | `create_note` | ✅ Correct |
| "Remember that the Karachi Foods client prefers deliveries on Mondays" | `create_note` | ✅ Correct |
| "What notes do I have?" | `list_notes` | ✅ Correct |
| "Show me the note about Karachi Foods" | `list_notes` → `get_note` | ✅ Correct |
| "Delete the reminder about calling Hamza by ID" | `delete_note` | ✅ Correct |

**All tools selected correctly on the first try** in both Claude and ChatGPT, demonstrating that:
- Descriptions effectively guide tool selection
- Schema constraints prevent invalid calls
- Models can chain tools (list → get, list → delete)
- Natural user language maps cleanly to tool names

## Bad vs Good Design Comparison

Created `TOOL-DESIGN-COMPARISON.md` and `src/bad-tool-example.ts` showing what happens when you violate design principles:

| Bad Design | Good Design | Impact |
|------------|-------------|--------|
| Vague name (`"note"`) | Clear verb+noun (`"create_note"`) | Model picks right tool |
| Empty description | Clear intent | Confident calls |
| Optional fields, no limits | Required + constraints | Valid calls only |
| Missing annotations | Proper hints | Smart permissions |
| Throws errors | Returns `isError: true` | Recoverable |
| Vague output (`"Success"`) | Structured + ID | Seamless follow-up |

**Key insight:** Tool design is prompt engineering. Every improvement in the schema saves tokens and prevents mistakes.

## How to Run Locally

```bash
cd step-02-tool-design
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

## Testing in Claude

1. Settings → Connectors → "+ Add Connector"
2. Name: `Stockroom Notes (Step 02)`
3. URL: `https://learn-mcp-step-02.muhammadowais.workers.dev/mcp`
4. Save

Try natural prompts like:
- "Save a note that..."
- "What notes do I have?"
- "Show me the note about X"
- "Delete the note about Y"

## Testing in ChatGPT

1. Settings → Beta features → Custom MCP servers
2. Add server with the live URL

Same test prompts work across both clients.

## Key Files

- `src/index.ts` - Main server with four well-designed tools
- `src/bad-tool-example.ts` - Anti-pattern example (do not use)
- `TOOL-DESIGN-COMPARISON.md` - Side-by-side comparison
- `wrangler.toml` - Workers config with KV binding
- `package.json` - Dependencies (agents, MCP SDK v2, Zod 4)

## Architecture Decisions

### Stateless Factory Pattern
```typescript
const mcpHandler = createMcpHandler(
  () => {
    const server = new McpServer({ name: "learn-mcp-step-02", version: "0.1.0" });
    // Register tools...
    return server;
  },
  { route: "/mcp" }
);
```

The factory builds a **fresh McpServer for every request**. No state is shared between requests.

### Accessing Environment Bindings
```typescript
import { env as workersEnv } from "cloudflare:workers";
const env = workersEnv as Env;

// Now tools can access env.NOTES directly
await env.NOTES.put(`note:${id}`, JSON.stringify(note));
```

The `cloudflare:workers` module provides access to KV namespaces, D1 databases, and other bindings.

---

## Reflection

### What I learned

I learned that **tool design is the interface of an MCP server**—the model never reads the code, only the tool names, descriptions, and schemas. Every design decision (name clarity, schema tightness, annotation accuracy) directly impacts whether Claude picks the right tool with valid arguments. The comparison between good and bad versions made it concrete: a vague name or loose schema isn't just "not ideal," it actively causes wrong tool calls and broken conversations.

I also learned the stateless architecture pattern: the handler is created once at module level, but the factory builds a fresh McpServer per request. This ensures no state leaks between concurrent users. And critically, **why Workers KV is necessary**—Cloudflare runs many copies of the Worker, so anything in memory vanishes between requests.

### What was hard and how I got past it

The hardest part was figuring out how to access the KV binding (`env.NOTES`) from inside tool handlers. The stateless factory pattern meant `env` wasn't passed as an argument to the factory, so the initial attempts (trying to pass `request, env, ctx` to the factory, or accessing it from tool handler context) all failed with TypeScript errors.

The breakthrough came from reading the agents package documentation (`node_modules/agents/docs/mcp-servers.md`), which showed the correct pattern: import `env` from `cloudflare:workers` and type-assert it. This works because `cloudflare:workers` provides ambient access to the Worker's bindings through AsyncLocalStorage. Once I saw the pattern, the fix was straightforward: `import { env as workersEnv } from "cloudflare:workers"; const env = workersEnv as Env;`

### What I will learn next on my own

I want to understand **how different MCP clients interpret annotations differently**. The spec defines `readOnlyHint`, `destructiveHint`, and others, but each client (Claude Desktop, Claude Code, ChatGPT, MCP Inspector) can use them however it wants. I'll test the same server across multiple clients with verbose logging to see when confirmations are shown, when tools are auto-approved, and whether annotations actually change the user experience as intended.

I also want to explore **tool descriptions as search keys**. The step-02 README mentioned that some clients (like claude.ai) load tools on-demand by searching their names and descriptions. I'll experiment with what happens when key user words appear only deep in the description vs. in the first sentence, and whether adding synonyms ("save", "store", "remember", "create") to descriptions improves tool selection rates.
