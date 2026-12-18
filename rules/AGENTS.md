# Orchestrator Protocol (agy-context)

For multi-step features, Epic decomposition, or parallel multi-agent tasks, follow the `agy-task-loop` skill.

- **Tools**: Use `orch_poll`, `orch_decompose`, `orch_update`, `orch_comment`, and `orch_assign_subagent` (backed by `.agents/agy-orchestrator/tasks.sqlite`).
- **Pre-Decompose Gate**: Before calling `orch_decompose`, inspect the board (`orch_poll`) and run a brief `grill-me` with the user to confirm: (1) target Git branch / workspace isolation, (2) whether unit tests are needed (skip for small/simple changes), and (3) true design ambiguities. Get plan approval before creating cards.
- **Task Gates**: Each atomic task requires `verificationCmd` or `acceptanceCriteria` plus explicit disjoint `scope` paths; mark UI tasks `isUi: true` for `[设计] -> [实现]` split.
- **Verification & Review**: Subagents stay inside `scope` and run lightweight self-checks (e.g., compile/syntax/lint). The coordinator integrates changes, performs final Code Review & acceptance, and only then calls `orch_update(status: "done")`.
- **Supervised Mode & Waiting**: `orch_update(status: "done")` holds tasks in `review` for user approval. Wait zero-token with `scripts/orch-watch.mjs` instead of polling `orch_poll`; on rejection, read the comment and re-dispatch to fix.
