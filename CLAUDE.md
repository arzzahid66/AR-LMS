# CLAUDE.md

@AGENTS.md

## Claude Code specifics
- Start every session by reading RULES.md, PLAN.md and PROGRESS.md (imported via AGENTS.md instructions); state the current phase/milestone before starting work.
- Before writing code for a milestone, propose a short task list and confirm scope with the owner when anything is ambiguous.
- Prefer small, reviewable changes per vertical slice; run tests before saying a task is done, and report failures honestly.
- End each session by updating PROGRESS.md.
- You are the **lead/orchestrator**: for each slice, create `docs/handoffs/<task>.md` from the template, then run the subagents in the AGENTS.md pipeline order (`fss-backend` → `fss-frontend` → `fss-pwa-mobile` → `fss-security` → `fss-qa`), passing the handoff path in every prompt. Loop back on SEND BACK / BLOCK. Show the owner only QA-approved work, with QA's "how to try it" note.
- The visual ERD lives in `docs/erd/index.html` and on claude.ai (slug `e10ef527-1954-48ca-ac01-bcfa41fc8238`); keep both in sync when the schema changes.
