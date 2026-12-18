import type { ChatAttachment, OrchestrationV2ThreadTranscript } from "@t3tools/contracts";
import { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";

import { toolCallLines, turnItemOutputText } from "./work-log/itemDetail.ts";

/** `conversation` keeps user messages and replies. `full` adds thinking and tool activity. */
export type ThreadMarkdownMode = "conversation" | "full";

type ThreadMarkdown = {
  readonly markdown: string;
  readonly messageCount: number;
};

type TurnItem = OrchestrationV2ThreadTranscript["items"][number]["item"];

/** Tool output past this length keeps its start and end, where commands print what matters. */
const TOOL_TEXT_MAX_CHARS = 4_000;

export function threadMarkdown(
  transcript: Pick<OrchestrationV2ThreadTranscript, "title" | "items">,
  mode: ThreadMarkdownMode,
  imageUrlById: ReadonlyMap<string, string> = new Map(),
): ThreadMarkdown {
  const sections = [`# ${escapeHeading(transcript.title.trim() || "Thread")}`];
  let messageCount = 0;
  for (const { item } of transcript.items) {
    const isMessage = item.type === "user_message" || item.type === "assistant_message";
    const section = isMessage
      ? messageSection(item, imageUrlById)
      : mode === "full"
        ? activitySection(item)
        : null;
    if (section === null) continue;
    if (isMessage) messageCount += 1;
    sections.push(section);
  }
  return { markdown: `${sections.join("\n\n---\n\n")}\n`, messageCount };
}

function messageSection(
  item: Extract<TurnItem, { type: "user_message" | "assistant_message" }>,
  imageUrlById: ReadonlyMap<string, string>,
): string | null {
  const attachments = (item.attachments ?? []).map((attachment) =>
    attachmentReference(attachment, imageUrlById.get(attachment.id)),
  );
  return section(item.type === "user_message" ? "## User" : "## Assistant", [
    trimBlankLines(item.text),
    ...attachments,
  ]);
}

function activitySection(item: TurnItem): string | null {
  switch (item.type) {
    case "reasoning":
      return section("### Thinking", [trimBlankLines(item.text)]);
    case "proposed_plan":
      return section("### Plan", [trimBlankLines(item.markdown)]);
    case "todo_list":
      return section("### To-do list", [
        item.steps
          .map((step) => `- [${step.status === "completed" ? "x" : " "}] ${step.text}`)
          .join("\n"),
      ]);
    case "command_execution":
      return section(`### Command${failedSuffix(item)}`, [
        fence(item.input, "shell"),
        outputFence(item),
        item.exitCode === undefined ? "" : `Exit code: ${item.exitCode}`,
      ]);
    case "file_change": {
      const paths = item.changes?.length
        ? item.changes.map((change) => change.path)
        : [item.fileName];
      const counts = diffCounts(item);
      // The counts cover the whole item, so several paths put them on the heading.
      return section(`### File change${paths.length > 1 ? counts : ""}${failedSuffix(item)}`, [
        paths.map((path) => `- \`${path}\`${paths.length > 1 ? "" : counts}`).join("\n"),
      ]);
    }
    case "file_search":
      return section("### File search", [
        item.pattern ? fence(item.pattern, "text") : "",
        outputFence(item),
      ]);
    case "web_search":
      return section("### Web search", [
        (item.patterns ?? []).map((pattern) => `- ${pattern}`).join("\n"),
        outputFence(item),
      ]);
    case "dynamic_tool": {
      const call = toolCallLines({ args: item.input });
      const args = call.args?.map(({ key, text }) => `${key}: ${text}`).join("\n") ?? call.argsText;
      return section(
        `### ${escapeHeading(item.title ?? item.toolName ?? "Tool")}${failedSuffix(item)}`,
        [
          args ? fence(trimToolText(args), "text") : "",
          outputFence(item),
          item.viewedImagePath ? imageLink("Viewed image", item.viewedImagePath) : "",
        ],
      );
    }
    case "subagent":
      return section(`### Subagent${failedSuffix(item)}`, [
        item.prompt.trim() ? quote(trimToolText(item.prompt.trim())) : "",
        item.result?.trim() ? trimToolText(item.result.trim()) : "",
      ]);
    case "user_input_request":
      return section(
        "### Question",
        item.questions.map((question) => {
          const answer = getQuestionAnswerText(item.questionAnswer?.answers[question.id], question);
          return [
            question.question,
            question.options.map((option) => `- ${option.label}`).join("\n"),
            answer ? `**Answer:** ${answer}` : "",
          ]
            .filter(Boolean)
            .join("\n\n");
        }),
      );
    case "approval_request":
      return section("### Approval request", [
        item.reason ?? "",
        item.prompt ? fence(trimToolText(item.prompt), "text") : "",
      ]);
    case "error":
      return section("### Error", [item.failure.message]);
    default:
      return null;
  }
}

function attachmentReference(attachment: ChatAttachment, url: string | undefined): string {
  if (attachment.type === "image" && url) return imageLink(attachment.name, url);
  return `*Attached: ${attachment.name}*`;
}

function failedSuffix(item: { readonly status: string }): string {
  return item.status === "failed" ? " (failed)" : "";
}

/** Null when every part is empty, so an empty item adds no section. */
function section(heading: string, parts: ReadonlyArray<string>): string | null {
  const kept = parts.filter(Boolean);
  return kept.length === 0 ? null : [heading, ...kept].join("\n\n");
}

/** Keeps leading indentation, which can start an indented code block. */
function trimBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
}

function escapeHeading(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>#]/g, "\\$&");
}

/** The fence is longer than any backtick run inside, so the text cannot close it early. */
function fence(text: string, language: string): string {
  let length = 3;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const marker = "`".repeat(length);
  return `${marker}${language}\n${text}\n${marker}`;
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

function imageLink(label: string, target: string): string {
  return `![${label.replace(/[[\]\\]/g, "\\$&")}](<${target.replace(/[\s<>]/g, encodeURIComponent)}>)`;
}

function outputFence(item: TurnItem): string {
  const output = turnItemOutputText(item)?.trimEnd();
  return output ? fence(trimToolText(output), "text") : "";
}

/** Some providers send only the diff, so the counts come from its lines. */
function diffCounts(item: Extract<TurnItem, { type: "file_change" }>): string {
  if (item.additions !== undefined || item.deletions !== undefined) {
    return ` (+${item.additions ?? 0} -${item.deletions ?? 0})`;
  }
  // A failed edit's diffStr holds the provider's error, not a diff.
  if (item.status === "failed" || !item.diffStr) return "";
  const lines = item.diffStr.split("\n");
  const additions = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
  const deletions = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
  return additions + deletions === 0 ? "" : ` (+${additions} -${deletions})`;
}

function trimToolText(text: string): string {
  if (text.length <= TOOL_TEXT_MAX_CHARS) return text;
  const half = TOOL_TEXT_MAX_CHARS / 2;
  const cut = text.length - TOOL_TEXT_MAX_CHARS;
  return `${text.slice(0, half)}\n... ${cut} characters cut ...\n${text.slice(-half)}`;
}
