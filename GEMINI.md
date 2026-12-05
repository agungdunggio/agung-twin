# GEMINI.md

Read and strictly follow [AGENTS.md](./AGENTS.md) before making any changes in this repository.

## Non-Negotiable Rules for Gemini / Antigravity Agents

1. **Branch Protection**:
   - **NEVER** push directly to `main` or run `git push --force` on `main` or `dev`.
   - **NEVER** merge any Pull Request without explicit approval from `@agungdunggio` and passing CI (`verify`).
2. **Issue-First Workflow**:
   - For every improvement or bug fix, create/link a GitHub Issue first, then branch off `dev` (`<type>/<issue>-<slug>`).
3. **PR Description Format (`/pr` skill)**:
   - When opening or drafting a Pull Request, read and use the `/pr` skill template (`## Summary`, `## Evidence` Before/After, `## Merge Danger` Door + Blast Radius) and reference the issue (`Closes #<id>`).
4. **Public Repository Privacy**:
   - Never stage, commit, or print `.env`, `config/contacts.json`, `config/persona.md`, `data/`, `docs-dev/`, API keys, real phone numbers, or WhatsApp LIDs.
5. **Mandatory Verification**:
   - Always run `pnpm type-check && pnpm test && pnpm build` before committing or opening a PR.
