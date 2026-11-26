# Agent Notes

## Persistent Project Memory

- At the start of a task, read this file and the relevant sections of `PROJECT.md`, `DECISIONS.md`, `CHANGELOG.md`, `ROADMAP.md`, and `TASKS.md` before changing code or project configuration.
- Consult relevant project documentation before implementing changes.
- Record significant changes, decisions, fixes, and new ideas in the appropriate memory file.
- Update relevant documentation after completing tasks.
- Never silently remove or overwrite existing functionality.
- Preserve previously agreed requirements and design decisions.
- Record unfinished tasks so future sessions can continue them.
- Run relevant regression tests before marking work complete. If no relevant test exists or external verification is unavailable, say so explicitly; do not claim verification.
- Keep documentation concise, accurate, and synchronized with the codebase.
- Never invent historical decisions or mark unverified features as completed.

## Memory Maintenance

- Treat source code, SQL migrations, extension manifests, and checked-in provider configuration as evidence. Clearly label production or provider-side state that this repository cannot verify.
- Keep `PROJECT.md` as the current codebase map and architecture guide. Keep `DECISIONS.md` for durable constraints and reasons supported by evidence. Append factual, dated entries to `CHANGELOG.md`; do not backfill inferred history.
- Use `TASKS.md` as the handoff list: mark completed work with evidence, retain open work with its blocker or next action, and remove only tasks confirmed obsolete.
- Use `ROADMAP.md` for verified gaps and proposed priorities. Label proposals as proposals and do not imply they were approved.
- Before editing a memory file, read its current contents and update deliberately; preserve unrelated history.
- At task completion, check `git diff --check`, inspect the final diff, and update the memory files affected by the work. Stage only files relevant to the user's request.

## Project Notes

- This repository builds Chrome and Firefox browser extension packages with WXT. The workspace branch and package version are not proof that a release has been published.
- Do not read, print, or commit local secret files such as `.env`. Never place provider secrets or license keys in project memory.
- Read `README.md` for sync migration and paid-license deployment instructions before changing those systems.
