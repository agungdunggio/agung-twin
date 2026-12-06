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
6. **Release & Semantic Versioning**:
   - Every `dev → main` release PR MUST bump `version` (`major` / `minor` / `patch`) in `package.json` + `CHANGELOG.md` and list `Closes #<id>` for every included issue.
   - Merge `dev → main` ONLY with `--merge` (without `--delete-branch`), then tag `vX.Y.Z` on `main`, publish GitHub Release `Agung Twin vX.Y.Z`, and fast-forward `dev` to `origin/main`.
