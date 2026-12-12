import { describe, it, expect, beforeAll } from "vitest";

// Define the MCP response types
interface McpToolCallResponse {
  jsonrpc: "2.0";
  id: string;
  result: {
    content: Array<{
      type: "text" | "resource";
      text: string;
    }>;
  };
}

describe("Stateless MCP Server - Notes Tools", () => {
  // Store note IDs created during tests for cleanup
  const createdNoteIds: string[] = [];

  it("handles 10 concurrent create_note requests without mixing data", async () => {
    // Create 10 different notes with unique titles and content
    const notes = Array.from({ length: 10 }, (_, i) => ({
      title: `Concurrent Note ${i + 1}`,
      content: `This is the content for note number ${i + 1}. It should not mix with other notes.`,
    }));

    // Send 10 concurrent tools/call requests to create_note
    const requests = notes.map((note, index) => {
      const mcpRequest = {
        jsonrpc: "2.0",
        id: `create-${index}`,
        method: "tools/call",
        params: {
          name: "create_note",
          arguments: note,
        },
      };

      return fetch("http://localhost/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mcpRequest),
      }).then((res) => res.json() as Promise<McpToolCallResponse>);
    });

    // Wait for all responses
    const responses = await Promise.all(requests);

    // Verify each response
    responses.forEach((response, index) => {
      const expectedTitle = notes[index].title;
      const expectedContent = notes[index].content;

      expect(response).toHaveProperty("result");
      expect(response.result).toHaveProperty("content");
      expect(response.result.content).toBeInstanceOf(Array);

      const text = response.result.content[0].text;

      // Verify the response contains the correct title and content
      expect(text).toContain(expectedTitle);

      // Extract note ID from response for later cleanup
      const idMatch = text.match(/ID: ([a-z0-9-]+)/);
      if (idMatch) {
        createdNoteIds.push(idMatch[1]);
      }

      // Ensure it doesn't contain other notes' titles
      notes.forEach((otherNote, otherIndex) => {
        if (otherIndex !== index) {
          expect(text).not.toContain(otherNote.title);
        }
      });
    });

    // Verify all notes got unique IDs
    const uniqueIds = new Set(createdNoteIds);
    expect(uniqueIds.size).toBe(10);
  });

  it("handles concurrent get_note requests without mixing data", async () => {
    // Skip if no notes were created
    if (createdNoteIds.length === 0) {
      console.warn("Skipping get_note test: no notes created");
      return;
    }

    // Take first 5 note IDs (or fewer if less were created)
    const idsToFetch = createdNoteIds.slice(0, Math.min(5, createdNoteIds.length));

    // Send concurrent get_note requests
    const requests = idsToFetch.map((noteId) => {
      const mcpRequest = {
        jsonrpc: "2.0",
        id: `get-${noteId}`,
        method: "tools/call",
        params: {
          name: "get_note",
          arguments: { noteId },
        },
      };

      return fetch("http://localhost/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mcpRequest),
      }).then((res) => res.json() as Promise<McpToolCallResponse>);
    });

    const responses = await Promise.all(requests);

    // Verify each response returns the correct note
    responses.forEach((response, index) => {
      const expectedId = idsToFetch[index];

      expect(response).toHaveProperty("result");
      const text = response.result.content[0].text;

      // Verify the response contains the correct note ID
      expect(text).toContain(expectedId);

      // Ensure it doesn't contain other note IDs
      idsToFetch.forEach((otherId) => {
        if (otherId !== expectedId) {
          expect(text).not.toContain(otherId);
        }
      });
    });
  });

  it("handles concurrent list_notes requests consistently", async () => {
    // Send 5 concurrent list_notes requests
    const requests = Array.from({ length: 5 }, (_, i) => {
      const mcpRequest = {
        jsonrpc: "2.0",
        id: `list-${i}`,
        method: "tools/call",
        params: {
          name: "list_notes",
          arguments: {},
        },
      };

      return fetch("http://localhost/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mcpRequest),
      }).then((res) => res.json() as Promise<McpToolCallResponse>);
    });

    const responses = await Promise.all(requests);

    // All responses should be valid
    responses.forEach((response) => {
      expect(response).toHaveProperty("result");
      expect(response.result).toHaveProperty("content");
      expect(response.result.content).toBeInstanceOf(Array);
    });

    // All responses should contain the same notes (same count)
    const firstResponseText = responses[0].result.content[0].text;
    const noteCountMatch = firstResponseText.match(/(\d+) note/);

    if (noteCountMatch) {
      const expectedCount = noteCountMatch[1];
      responses.forEach((response) => {
        const text = response.result.content[0].text;
        expect(text).toContain(`${expectedCount} note`);
      });
    }
  });
});
