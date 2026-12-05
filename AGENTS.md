# AGENTS.md — Agung Twin Engineering & Agent Rules

This file defines the mandatory development workflow, Git rules, and privacy boundaries for **Agung Twin** (`agungdunggio/agung-twin`). Every contributor and AI coding agent must follow these rules without exception.

---

## 1. Branch Strategy

| Branch | Purpose | Push Rules |
| :--- | :--- | :--- |
| **`main`** | Production / release branch | **PR-only.** Direct pushes and `git push --force` are strictly forbidden. |
| **`dev`** | Integration & testing branch | **No force pushes.** Features and fixes are tested here before releasing to `main`. |
| **`<type>/<issue>-<slug>`** | Working branches | Always branch off up-to-date `dev` (e.g. `feat/12-telegram-adapter`, `fix/15-lid-cache`, `docs/18-update-readme`). |

---

## 2. Issue-First & Pull Request Workflow

Every improvement, feature, or bug fix must follow this sequence:

1. **Open an Issue first**: Create a GitHub Issue (`gh issue create` or via `.github/ISSUE_TEMPLATE/`) describing the problem, goal, and acceptance criteria.
2. **Branch from `dev`**:
   ```bash
   git checkout dev && git pull origin dev
   git checkout -b <type>/<issue-number>-<short-slug>
   ```
3. **Implement & Test**:
   - Keep changes focused and add/update Vitest unit tests where applicable.
   - Run full verification before committing:
     ```bash
     pnpm type-check && pnpm test && pnpm build
     ```
4. **Privacy & Security Audit**:
   - Inspect `git diff` / `git diff --cached` before pushing.
   - **NEVER** commit or expose `.env`, `config/contacts.json`, `config/persona.md`, `data/`, `docs-dev/`, API keys, real phone numbers, WhatsApp LIDs, or private chat excerpts.
5. **Open a Pull Request using the `/pr` skill format**:
   - Target `dev` for normal features/bugfixes, or `main` from `dev` for releases.
   - Link the issue in the PR body (`Closes #<issue-number>`).
   - Format the PR body using the `/pr` skill structure (matching `.github/pull_request_template.md`):
     - `## Summary` (smallest clear diagram, diff-sketch, file tree, or Mermaid flow)
     - `## Evidence` (`- **Before:** ...` / `  **After:** ...` with concrete test/command output)
     - `## Merge Danger` (`**Door:** one-way | two-way` and `**Blast Radius:** <one-word>`)
6. **Owner Approval Required**:
   - **NEVER** merge any PR automatically. Wait for explicit approval from the repository owner (`@agungdunggio`) and green CI (`verify`).

---

## 3. Conventional Commits

Use clear, atomic Conventional Commit messages:
- `feat: ...` — New feature
- `fix: ...` — Bug fix
- `docs: ...` — Documentation only
- `refactor: ...` — Code refactoring without behavior change
- `test: ...` — Adding or updating tests
- `chore: ...` — Tooling, CI, governance, or maintenance

---

## 4. Verification Commands

```bash
pnpm type-check   # Must pass with 0 TypeScript errors
pnpm test         # Must pass all Vitest unit tests
pnpm build        # Must compile cleanly to dist/
```
