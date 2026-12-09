# Step 01: Hello World - Notes

**Live MCP Server URL:** https://learn-mcp-step-01.muhammadowais.workers.dev/mcp

## What This Server Does

A minimal remote MCP server with two tools:
- `greet`: Takes a name and returns a friendly greeting
- `get_time`: Returns the current time in any IANA timezone (defaults to UTC)

Built with:
- TypeScript and Cloudflare Workers
- MCP SDK v2 (`@modelcontextprotocol/server`)
- Cloudflare's stateless `createMcpHandler` (from `agents/mcp/server`)
- Zod 4 for input validation

## How to Run Locally

```bash
# Install dependencies
npm install

# Start the dev server
npm run dev
```

The server runs at http://127.0.0.1:8787/mcp

**Note:** If you visit this URL in a browser, you'll see `{"jsonrpc":"2.0","error":{"code":-32000,"message":"Method not allowed."}}` - this is correct! Browsers send GET requests, but MCP requires POST with JSON-RPC payloads.

## How to Test

### Local Testing with MCP Inspector

While the dev server is running, open a **second terminal**:

```bash
npx @modelcontextprotocol/inspector http://127.0.0.1:8787/mcp
```

This opens a web UI where you can:
- See the two tools listed
- Call `greet` with `{"name": "Your Name"}`
- Call `get_time` with `{"timezone": "Asia/Karachi"}` (or any IANA timezone)

### Testing the Deployed Server

```bash
npx @modelcontextprotocol/inspector https://learn-mcp-step-01.muhammadowais.workers.dev/mcp
```

Should show the same tools and responses as local testing.

## How to Deploy

```bash
# Login to Cloudflare (first time only)
npx wrangler login

# Type-check before deploying
npm run typecheck

# Deploy to Cloudflare Workers
npm run deploy
```

After deployment, Wrangler prints your live URL: `https://learn-mcp-step-01.<your-account>.workers.dev`

## Testing in Claude

**Add the connector:**
1. Go to claude.ai → Profile → Customize → Connectors
2. Click "+ Add Connector"
3. Name: `Stockroom MCP`
4. URL: `https://learn-mcp-step-01.muhammadowais.workers.dev/mcp`
5. Save

**Test prompt:**
```
Use the greet tool from the Stockroom MCP Connector to greet Hamza.
```

Claude should call the `greet` tool and return: ""Hello, Hamza! Welcome to Stockroom's MCP server."

**Also test:**
```
Use the get_time tool from the Stockroom MCP Connector to tell me the Current time in Karachi.
```

Claude should call `get_time` with timezone "Asia/Karachi".

## Testing in ChatGPT

**Add the custom MCP server:**
1. Go to chatgpt.com → Settings → Beta features or ChatGPT Plugins
2. Look for "Custom MCP servers" or "Developer mode"
3. Add custom server with URL: `https://learn-mcp-step-01.muhammadowais.workers.dev/mcp`

**Test prompt:**
```
Use the greet tool from the Stockroom MCP Connector to greet Hamza.
```

ChatGPT should use the `greet` tool.

## Screenshots

Saved in this folder:
- `claude.png` - Claude calling the greet tool
- `chatgpt.png` - ChatGPT calling the greet tool

## Key Architecture Decisions

**Why stateless?**
- The `createMcpHandler` is created once at module level
- The factory function builds a **fresh McpServer for every request**
- No state is kept in memory between requests
- This allows Cloudflare to load-balance across many Worker instances

**Why this matters:**
If we created the McpServer once at module level instead of inside the factory, concurrent requests would share the same server instance and could mix users' data. The factory pattern ensures complete isolation between requests.

---

## Reflection

**What I learned:**

I learned how to build a remote MCP server from scratch using TypeScript and Cloudflare Workers. The key insight was understanding the stateless architecture - creating a handler once but building a fresh server per request ensures no data leaks between concurrent users. I also learned the difference between the deprecated `McpAgent` class and the current `createMcpHandler` pattern, and how to structure tool descriptions and Zod schemas so the model understands when to call each tool.

**What was hard and how I got past it:**

The hardest part was getting the package versions to work together - `agents` requires Zod 4, the Cloudflare Vitest plugin required Vitest 5, and there were peer dependency conflicts. I solved this by checking each package's actual peer dependencies with `npm view` and installing the exact versions they required. Another challenge was understanding the new Vitest 5 pool API versus the old `poolOptions` syntax that was deprecated.

**What I will learn next on my own:**

I want to understand the MCP protocol itself more deeply - reading the 2026-07-28 specification to see how JSON-RPC messages flow between client and server, and what the other MCP primitives (resources, prompts, sampling) do beyond tools. I'll also explore how to debug MCP servers when things go wrong, and practice writing better tool descriptions that help the model make the right choice between multiple tools.
