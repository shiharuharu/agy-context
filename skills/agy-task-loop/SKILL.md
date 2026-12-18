---
name: agy-task-loop
description: >-
  Project-scoped multi-agent task orchestration loop using agy-context's local
  SQLite DAG board (`orch_poll`, `orch_decompose`, `orch_update`, `orch_comment`,
  `orch_assign_subagent`) and zero-token `orch-watch.mjs` wakeup.
---

# Agy Task Loop (Multi-Agent Orchestrator)

Use this workflow for PRDs, cross-module features, or parallelizable work tracked on **Context Inspector → 编排看板** (`.agents/agy-orchestrator/tasks.sqlite`).

> Skip orchestration for single-file bugfixes, log/SQL queries, or quick Q&A — handle those directly in chat.

## 1. Clarify (`grill-me`) & Confirm Plan

Before calling `orch_decompose` or spawning subagents (unless the user explicitly opts out):
1. Call `orch_poll` to inspect board `mode`, active/pending tasks, and `productSummary`.
2. Run a concise `grill-me` (use `ask_question` with recommended options first), confirming only what is not already settled:
   - **Branch & isolation**: target Git branch and whether coding subagents use `Workspace: "branch"` or direct edits.
   - **Tests**: whether unit tests are needed (default to skipping test classes for small/low-risk changes).
   - **Ambiguities**: unresolved design, interaction, or acceptance gaps.
3. Present a crisp Plan with the proposed Epic and atomic tasks (`scope`, `dependsOn`, `verificationCmd` / `acceptanceCriteria`, `size`, `isUi`) and wait for confirmation.

## 2. Decompose (`orch_decompose`)

Once approved, create the Epic and subtasks with the confirmed `planMd`:
- Each atomic task requires `verificationCmd` or `acceptanceCriteria` and non-overlapping `scope` prefixes (omit test paths when tests are skipped).
- Set `size` (`small | medium | large`; `large` and `migration` run serially) and `dependsOn` (cycles are rejected automatically).
- Set `isUi: true` for UI tasks to auto-split into `[设计] -> [实现]`.

## 3. Dispatch Subagents

Call `orch_poll` and dispatch each task in `parallelBatch`:
1. Launch via `invoke_subagent` using the confirmed workspace mode (`branch` for parallel edits, `inherit` for read-only work or direct edits). Instruct the subagent to stay strictly within `scope`, respect the test decision, run a lightweight self-check (e.g., compile, syntax check, or lint), and return a concise Markdown walkthrough.
2. Immediately bind the session via `orch_assign_subagent({ taskId, subagentId, role, worktreeBranch, startRunning: true })` so live telemetry appears on the board.

## 4. Coordinator Review & Acceptance

Never move a task to `review`/`done` blindly on subagent reply:
1. Integrate the subagent's scoped changes (if branched).
2. Perform a focused **Code Review** on the diff (correctness, regressions, edge cases, no out-of-scope edits or over-defensive bloat) and run final verification.
3. If issues remain, message the subagent (`send_message`) to fix and re-check.
4. Once accepted, call `orch_update`:
   - `status: "done"`
   - `walkthroughMd`: summary of changes, verification output, and review result.
   - `followups`: optional `0–3` items only when genuinely valuable (omit or `[]` instead of padding).

## 5. Supervised Approval & Zero-Token Wait (`orch-watch.mjs`)

- Never poll `orch_poll` in a loop.
- In **`supervised` mode**, `orch_update(status: "done")` holds tasks in `review` with locked `scope` until the user approves or rejects on the dashboard.
- While waiting for user approval or rejection, run `scripts/orch-watch.mjs --workspace "<workspaceRoot>" --since-rev <version> --timeout 300` via `run_command`.
- Once woken, call `orch_poll`: continue downstream tasks on approval, or read the rejection comment and message/re-dispatch the subagent to fix on rejection.
