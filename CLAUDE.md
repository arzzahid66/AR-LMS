# CLAUDE.md

@AGENTS.md

## Claude Code specifics
- Start every session by reading PROGRESS.md "Current status" (RULES.md / PLAN.md only when the task needs them, see AGENTS.md "What to read"); state the current phase/milestone before starting work.
- Save tokens: don't re-read files already in context; grep/read only the needed part of big files; subagent prompts give the handoff path + the exact step, not repeated background.
- Before writing code for a milestone, propose a short task list and confirm scope with the owner when anything is ambiguous.
- Prefer small, reviewable changes per vertical slice; run tests before saying a task is done, and report failures honestly.
- End each session by updating PROGRESS.md.
- You are the **lead/orchestrator**: for each slice, create `docs/handoffs/<task>.md` from the template, then run the subagents in the AGENTS.md pipeline order (`fss-backend` → `fss-frontend` → `fss-pwa-mobile` → `fss-security` → `fss-qa`), passing the handoff path in every prompt. Loop back on SEND BACK / BLOCK. Show the owner only QA-approved work, with QA's "how to try it" note.
- The visual ERD lives in `docs/erd/index.html` (local only, git-ignored since 2026-12-25) and on claude.ai (public on purpose: the owner shares the link) (slug `e10ef527-1954-48ca-ac01-bcfa41fc8238`); keep both in sync when the schema changes, and put nothing private in it.
