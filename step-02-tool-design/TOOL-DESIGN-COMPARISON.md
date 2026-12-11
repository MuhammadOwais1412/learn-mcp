# Tool Design Comparison: Good vs Bad

This document compares a well-designed tool (`create_note`) with a deliberately poorly designed version (`note`) to demonstrate why tool design matters.

## Side-by-Side Comparison

### Tool Name

| ❌ Bad | ✅ Good | Why it matters |
|--------|---------|----------------|
| `note` | `create_note` | **Bad:** Vague—does it create, read, update, or delete? Claude might call it for any note-related request.<br>**Good:** Clear action verb. Claude knows this creates a note, not reads one. |

### Description

| ❌ Bad | ✅ Good |
|--------|---------|
| `""` (empty) | `"Create a new note with a title and content. Use this when the user wants to save information, create a reminder, or store any text for later."` |

**Why it matters:**
- **Bad:** Claude has no clue when to call this tool. It might call it when the user wants to read notes, list notes, or do something completely unrelated.
- **Good:** Tells Claude exactly when to use it ("save information", "create a reminder", "store text"). The model can confidently distinguish this from `get_note` or `list_notes`.

### Input Schema

#### Bad Schema
```typescript
inputSchema: z.object({
  title: z.string().optional(),
  content: z.string().optional(),
})
```

**Problems:**
- ✗ Both fields optional—Claude can call it with empty input
- ✗ No length limits—Claude might send a 50,000-character title
- ✗ No `.describe()`—Claude doesn't know what these fields are for
- ✗ No validation—errors happen at runtime, not at the schema level

#### Good Schema
```typescript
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
})
```

**Benefits:**
- ✓ Both required—invalid calls fail fast with clear schema errors
- ✓ Length limits—protects against gigantic inputs
- ✓ Descriptions—Claude knows exactly what to put in each field
- ✓ Prevents bad calls before the handler even runs

### Annotations

| ❌ Bad | ✅ Good |
|--------|---------|
| `annotations: {}` | `annotations: { destructiveHint: false }` |

**Why it matters:**
- **Bad:** No hints—Claude Desktop treats it as potentially dangerous and always asks for confirmation, even though it just creates data.
- **Good:** `destructiveHint: false` signals "creates new data but doesn't modify or delete existing." Host can make smarter permission decisions.

### Error Handling

#### Bad
```typescript
if (!title) {
  throw new Error("Title missing");
}
```

**Problem:** Crashes the JSON-RPC transport. Claude sees a protocol-level failure, not a recoverable tool error.

#### Good
```typescript
// Schema enforces required fields, but if we needed runtime validation:
return {
  content: [{
    type: "text",
    text: `Error: Note with ID '${noteId}' not found. Use list_notes to see available notes.`
  }],
  isError: true
};
```

**Benefit:** Returns a structured error. Claude sees the message, understands what went wrong, and knows what to do next ("Use list_notes...").

### Return Value

#### Bad
```typescript
return {
  content: [{ type: "text", text: "Success" }]
};
```

**Problems:**
- ✗ No ID—Claude can't reference the note it just created
- ✗ No structured data—a UI can't parse this
- ✗ Vague—user has no confirmation of what was saved

#### Good
```typescript
return {
  content: [
    {
      type: "text",
      text: `Note created successfully!\n\nTitle: ${title}\nID: ${id}\n\nUse get_note with ID '${id}' to read it, or list_notes to see all notes.`
    },
    {
      type: "resource",
      resource: {
        uri: `note://${id}`,
        mimeType: "application/json",
        text: JSON.stringify(note, null, 2)
      }
    }
  ]
};
```

**Benefits:**
- ✓ Includes the ID—Claude can call `get_note` or `delete_note` on this note
- ✓ Structured JSON—UIs can parse and display it properly
- ✓ Actionable guidance—tells Claude what to do next
- ✓ User sees what was saved

---

## Impact on Model Behavior

### Scenario: User says "Save a reminder to call Ali on Friday"

#### With the bad tool (`note`)

1. **Tool selection:** Claude sees an empty description. It might call `note`, or it might skip it entirely and apologize that it can't help.
2. **Arguments:** Schema allows optional fields. Claude might call it with just `{ "title": "Call Ali" }` and no content, or just `{ "content": "Friday" }` with no title.
3. **Execution:** If `title` is missing, the tool throws an error and crashes the transport. Claude sees a JSON-RPC error, not a recoverable message.
4. **Follow-up:** Claude can't reference the note because the response was `"Success"` with no ID.

**Result:** Broken conversation, confused user.

#### With the good tool (`create_note`)

1. **Tool selection:** Description says "save information, create a reminder"—perfect match. Claude calls `create_note`.
2. **Arguments:** Schema requires both fields with descriptions. Claude calls:
   ```json
   {
     "title": "Call Ali on Friday",
     "content": "Reminder to call Ali at Karachi Foods on Friday to discuss the price list."
   }
   ```
3. **Execution:** Validation passes. Note is created.
4. **Response:** Claude tells the user: "I've saved your reminder. The note ID is `lx3k9a-7h2m5n`. You can ask me to show it anytime."
5. **Follow-up:** When the user later says "Show my reminder," Claude can call `list_notes` or `get_note` with that ID.

**Result:** Smooth conversation, confident model.

---

## Key Takeaways

| Design Element | Bad Design → Bad Outcomes | Good Design → Good Outcomes |
|----------------|---------------------------|------------------------------|
| **Name** | Vague name → wrong tool calls | Verb+noun → correct selection |
| **Description** | Empty → model guesses | Clear intent → confident calls |
| **Schema** | Optional fields → invalid calls | Required + constraints → valid calls |
| **Annotations** | Missing → always asks permission | Correct hints → smart permissions |
| **Errors** | Throws → crashes transport | Returns isError → recoverable |
| **Output** | Vague → no follow-up possible | Structured + ID → seamless flow |

**The bottom line:** Tool design is prompt engineering. Every improvement in the schema is tokens saved and mistakes prevented.
