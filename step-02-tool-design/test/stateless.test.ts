import { describe, it, expect } from "vitest";

// Define the MCP response types
interface McpToolCallResponse {
  jsonrpc: "2.0";
  id: string;
  result: {
    content: Array<{
      type: "text";
      text: string;
    }>;
  };
}

describe("Stateless MCP Server", () => {
  it("handles 20 concurrent greet requests without mixing data", async () => {
    // Create 20 different names
    const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);

    // Send 20 concurrent tools/call requests to greet
    const requests = names.map((name) => {
      const mcpRequest = {
        jsonrpc: "2.0",
        id: name, // Use name as ID for easy tracking
        method: "tools/call",
        params: {
          name: "greet",
          arguments: { name },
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

    // Check each response has the correct name
    responses.forEach((response, index) => {
      const expectedName = names[index];

      expect(response).toHaveProperty("result");
      expect(response.result).toHaveProperty("content");
      expect(response.result.content).toBeInstanceOf(Array);
      expect(response.result.content[0]).toHaveProperty("type", "text");
      expect(response.result.content[0]).toHaveProperty("text");

      const text = response.result.content[0].text;
      expect(text).toContain(expectedName);

      // Ensure it doesn't contain any other user's name
      names.forEach((otherName) => {
        if (otherName !== expectedName) {
          expect(text).not.toContain(otherName);
        }
      });
    });
  });

  it("handles concurrent get_time requests with different timezones", async () => {
    const timezones = [
      "UTC",
      "America/New_York",
      "Europe/London",
      "Asia/Karachi",
      "Asia/Tokyo",
    ];

    const requests = timezones.map((timezone) => {
      const mcpRequest = {
        jsonrpc: "2.0",
        id: timezone,
        method: "tools/call",
        params: {
          name: "get_time",
          arguments: { timezone },
        },
      };

      return fetch("http://localhost/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mcpRequest),
      }).then((res) => res.json() as Promise<McpToolCallResponse>);
    });

    const responses = await Promise.all(requests);

    // Each response should contain its own timezone
    responses.forEach((response, index) => {
      const expectedTimezone = timezones[index];

      expect(response).toHaveProperty("result");
      expect(response.result).toHaveProperty("content");

      const text = response.result.content[0].text;
      expect(text).toContain(expectedTimezone);
    });
  });
});
