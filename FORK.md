# Acorn's T3 Code fork

A personal fork of [T3 Code](https://github.com/pingdotgg/t3code). It brings the habits of
[Codex Tabs](https://github.com/acorn1010/codex-idea-tabs) to T3 Code: many agent chats at once,
with the ones that need you first.

## What is different

- **"Needs you" at the top of the sidebar.** Threads that wait on an approval, a question, a guest
  request, a usage limit or an unseen failure move into one amber group with a count. They go back
  to their place when answered. These rows never dim and keep their label on hover.
- **One color for "needs you".** Questions are amber like approvals. Labels say "Approval" and
  "Question".
- **Two-line sidebar rows.** The title gets the full first line. Project, branch and status share
  the second line. All eight demo threads fit at 1100x760.
- **Working threads stay near the top.** The Working shelf at the bottom is off by default. Turn it
  back on in Settings.
- **Honest status.** A thread that waits on you says "Waiting for you" in amber, not
  "Working for 8m".
- **Real Approve and Decline buttons** in the transcript, instead of small text links.
- **`Ctrl+Alt+A` (`Cmd+Alt+A`) goes to the next thread that needs you.** It is also in the command
  palette. With nothing waiting, a toast says "No thread needs you". This key opened the theme
  picker upstream. The theme picker is still in the palette.
- **`Ctrl+Alt+N` (`Cmd+Alt+N`) starts a new thread in the current project**, like `Ctrl+Shift+N`.
  Upstream used it for a thread without a project, which is still in the command palette.
- **The header's project name on a new thread opens a project dropdown**, the same one as under
  the heading. Picking a project moves the draft there.
- **Copy a whole chat as Markdown** from the thread header, the thread menu, the command palette
  or Settings > Archive. "Copy conversation" has only messages. "Copy full chat" adds thinking,
  commands, file changes and questions. Older history and archived threads are included.
- **Output speed and context in the composer.** "64 tok/s" for the last reply, and a ring with the
  percent of the context window used. Hover either one for exact numbers.
- **T3-owned background processes and watchers.** Background commands, watchers, and background
  subagents run outside the Claude CLI process (`t3_process_*` and `delegate_task`) so changing
  models, thinking, permission mode, or providers never gets blocked or kills running watchers.
- **Local cross-project `delegate_task`.** A thread in a parent workspace can delegate isolated
  worktree or shared subagents directly into another registered local project via `target.projectId`.
- **No telemetry.** No product analytics or owner IDs, no relay connection traces, no mobile crash
  reports, and link icons never come from Google's favicon service.

New UI strings are in every locale catalog with English text until someone translates them.

## Dev replay usage

The dev replay agent now reports token usage, so the speed and context readouts show in dev.

## Keeping up with upstream

```sh
git fetch upstream
git merge upstream/main
```
