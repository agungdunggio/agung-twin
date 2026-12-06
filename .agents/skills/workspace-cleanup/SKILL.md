---
name: workspace-cleanup
description: >-
  Use this skill when cleaning up the agung-twin workspace after tasks, PRs, or
  multi-worktree sessions: pruning stale/merged git worktrees and merged local
  branches, removing build/test caches, deleting untracked temporary media
  (PNG/JPG/WEBP/GIF) and scratch files, and optionally cleaning temporary
  session artifacts while protecting private configs and runtime data.
---

# Workspace Cleanup

Safely keep the repository, sibling git worktrees, caches, and temporary
session media/scratch artifacts clean across multi-session development.

## Protected Paths (Never Delete)

The cleanup script never deletes:
- Private environment & configs: `.env*`, `config/contacts.json`, `config/persona.md`
- Runtime & database state: `data/` (`auth/`, `*.db*`, `imports/`, `style-samples/`)
- Tracked repository assets: e.g. `docs/assets/*`
- Long-lived or active git state: `main`, `dev`, the current checked-out branch, and any dirty or unmerged worktree
- Session transcripts & markdown artifacts: `<artifact-dir>/.system_generated/` and `*.md` files

## Procedure

1. **Preview first with dry-run:**
   Run the helper script in default `--dry-run` mode from the repository root (pass `--artifact-dir` if also cleaning the current session's temporary images/scratch):
   ```bash
   bash .agents/skills/workspace-cleanup/scripts/cleanup.sh --dry-run
   # Or including session artifacts:
   bash .agents/skills/workspace-cleanup/scripts/cleanup.sh --dry-run --artifact-dir "<artifact-dir>"
   ```
   Optional flag: add `--keep-dist` if you want to preserve `dist/`.

2. **Review the dry-run output:**
   Verify that only rebuildable caches, untracked temp media/artifacts, prunable or clean+merged worktrees, and merged local branches are listed. Stop if any unexpected file appears.

3. **Apply cleanup:**
   Run with `--apply`. Note that pruning/removing git worktrees or cleaning an `--artifact-dir` outside the workspace may require `BypassSandbox: true`:
   ```bash
   bash .agents/skills/workspace-cleanup/scripts/cleanup.sh --apply
   # Or including session artifacts:
   bash .agents/skills/workspace-cleanup/scripts/cleanup.sh --apply --artifact-dir "<artifact-dir>"
   ```

4. **Verify repository health:**
   ```bash
   git status --short
   git worktree list
   git branch -vv
   ```

5. **Post-cleanup maintenance (optional):**
   - Run `pnpm build` if `dist/` was removed and you need compiled output.
   - Re-index `codebase-memory-mcp` if repository files changed after merging/cleaning branches.
