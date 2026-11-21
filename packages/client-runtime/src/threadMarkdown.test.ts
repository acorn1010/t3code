import type { OrchestrationV2ThreadTranscript } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadMarkdown } from "./threadMarkdown.ts";

type Row = OrchestrationV2ThreadTranscript["items"][number];

function row(fields: Record<string, unknown>): Row {
  return { item: { status: "completed", title: null, ...fields } } as unknown as Row;
}

const items: ReadonlyArray<Row> = [
  row({
    type: "user_message",
    text: "Fix the **table**.",
    attachments: [
      { type: "image", id: "img-1", name: "shot (1).png", mimeType: "image/png", sizeBytes: 1 },
      { type: "file", id: "file-1", name: "notes.txt", mimeType: "text/plain", sizeBytes: 1 },
    ],
  }),
  row({ type: "reasoning", text: "THINKING_MARKER", streaming: false }),
  row({ type: "reasoning", text: "  \n", streaming: false }),
  row({
    type: "command_execution",
    input: 'printf "```"',
    output: "```\nok",
    exitCode: 0,
  }),
  row({
    type: "command_execution",
    status: "failed",
    input: "cat big.log",
    output: `START${"x".repeat(10_000)}END`,
    exitCode: 1,
  }),
  row({ type: "file_change", fileName: "src/a.ts", additions: 3, deletions: 1 }),
  row({
    type: "file_change",
    fileName: "src/b.ts",
    diffStr: "--- src/b.ts\n+++ src/b.ts\n@@ -1,2 +1,3 @@\n keep\n+one\n+two\n-old",
  }),
  row({
    type: "user_input_request",
    questions: [
      {
        id: "q1",
        header: "Layout",
        question: "Which layout?",
        options: [
          { label: "Compact", description: "Dense" },
          { label: "Roomy", description: "Airy" },
        ],
      },
    ],
    questionAnswer: { requestId: "r1", answers: { q1: "Compact" }, attachmentsByQuestionId: {} },
  }),
  row({
    type: "assistant_message",
    text: "\nDone:\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
    streaming: false,
  }),
  row({ type: "assistant_message", text: "", streaming: true }),
];

describe("threadMarkdown", () => {
  it("keeps only messages in conversation mode, with headings, fences and image links", () => {
    const result = threadMarkdown(
      { title: "Fix #1", items },
      "conversation",
      new Map([["img-1", "https://host/api/assets/t/shot.png"]]),
    );
    expect(result.messageCount).toBe(2);
    expect(result.markdown).toBe(
      [
        "# Fix \\#1",
        [
          "## User",
          "Fix the **table**.",
          "![shot (1).png](<https://host/api/assets/t/shot.png>)",
          "*Attached: notes.txt*",
        ].join("\n\n"),
        "## Assistant\n\nDone:\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |",
      ].join("\n\n---\n\n") + "\n",
    );
  });

  it("adds thinking, commands, file changes and answers in full mode", () => {
    const { markdown, messageCount } = threadMarkdown({ title: "", items }, "full");
    expect(messageCount).toBe(2);
    expect(markdown.startsWith("# Thread\n")).toBe(true);
    expect(markdown).toContain("*Attached: shot (1).png*");
    expect(markdown).toContain("### Thinking\n\nTHINKING_MARKER");
    expect(markdown.match(/### Thinking/g)).toHaveLength(1);
    expect(markdown).toContain(
      '### Command\n\n````shell\nprintf "```"\n````\n\n````text\n```\nok\n````\n\nExit code: 0',
    );
    expect(markdown).toContain("### Command (failed)\n\n```shell\ncat big.log\n```");
    expect(markdown).toMatch(/STARTx+\n\.\.\. 6008 characters cut \.\.\.\nx+END/);
    expect(markdown).toContain("### File change\n\n- `src/a.ts` (+3 -1)");
    expect(markdown).toContain("### File change\n\n- `src/b.ts` (+2 -1)");
    expect(markdown).toContain(
      "### Question\n\nWhich layout?\n\n- Compact\n- Roomy\n\n**Answer:** Compact",
    );
  });
});
