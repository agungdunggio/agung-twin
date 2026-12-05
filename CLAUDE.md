# CLAUDE.md

Read and strictly follow [AGENTS.md](./AGENTS.md) before making any changes in this repository.

## Non-Negotiable Rules for Claude Code

1. **Branch Protection**:
   - **NEVER** push directly to `main` or run `git push --force` on `main` or `dev`.
   - **NEVER** merge any Pull Request without explicit approval from `@agungdunggio` and passing CI (`verify`).
2. **Issue-First Workflow**:
   - For every improvement or bug fix, ensure a GitHub Issue exists first, then create a new branch off `dev` (`<type>/<issue>-<slug>`).
3. **PR Description Format (`/pr` skill)**:
   - Always draft PR bodies using the `/pr` skill template (`## Summary` with minimal visual/diff/tree/Mermaid, `## Evidence` Before/After, `## Merge Danger` Door + Blast Radius) and link the issue (`Closes #<id>`).
4. **Public Repository Privacy**:
   - Never read into commits, stage, or expose `.env`, `config/contacts.json`, `config/persona.md`, `data/`, `docs-dev/`, API keys, real phone numbers, or WhatsApp LIDs.
5. **Mandatory Verification**:
   - Run `pnpm type-check && pnpm test && pnpm build` before committing or opening a PR.
