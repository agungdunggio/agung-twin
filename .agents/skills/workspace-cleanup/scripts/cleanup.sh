#!/usr/bin/env bash
set -euo pipefail

MODE="dry-run"
ARTIFACT_DIR=""
KEEP_DIST=0

REMOVED_COUNT=0
PRUNED_COUNT=0
SKIPPED_COUNT=0

usage() {
  cat <<'EOF'
Usage: cleanup.sh [--dry-run | --apply] [--artifact-dir <path>] [--keep-dist] [-h|--help]

Safely clean build caches, untracked temporary media/artifact files, stale/merged
git worktrees, merged local branches, and optional agent session artifacts.

Options:
  --dry-run             Preview what would be removed without deleting anything (default)
  --apply               Execute removals and git pruning
  --artifact-dir <path> Also clean temporary media and scratch/ in an artifact directory
                        (preserves .system_generated/ and *.md files)
  --keep-dist           Skip deleting dist/
  -h, --help            Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      MODE="dry-run"
      shift
      ;;
    --apply)
      MODE="apply"
      shift
      ;;
    --artifact-dir)
      if [ "$#" -lt 2 ] || [ -z "${2:-}" ]; then
        echo "Error: --artifact-dir requires a non-empty path argument." >&2
        exit 1
      fi
      ARTIFACT_DIR="$2"
      shift 2
      ;;
    --keep-dist)
      KEEP_DIST=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option '$1'" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ -n "$ARTIFACT_DIR" ]; then
  if [ ! -d "$ARTIFACT_DIR" ]; then
    echo "Error: --artifact-dir does not exist: $ARTIFACT_DIR" >&2
    exit 1
  fi
  ARTIFACT_DIR="$(cd "$ARTIFACT_DIR" && pwd -P)"
  HOME_RESOLVED="$(cd "$HOME" && pwd -P)"
  if [ "$ARTIFACT_DIR" = "/" ] || [ "$ARTIFACT_DIR" = "$HOME_RESOLVED" ]; then
    echo "Error: refusing unsafe --artifact-dir: $ARTIFACT_DIR" >&2
    exit 1
  fi
fi

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$REPO_ROOT" ] || [ ! -d "$REPO_ROOT" ]; then
  echo "Error: must be run inside a git repository." >&2
  exit 1
fi
REPO_ROOT="$(cd "$REPO_ROOT" && pwd -P)"
CURRENT_BRANCH="$(git -C "$REPO_ROOT" branch --show-current 2>/dev/null || true)"

log_action() {
  local action="$1"
  local target="$2"
  if [ "$MODE" = "dry-run" ]; then
    echo "[DRY-RUN] WOULD $action: $target"
  else
    echo "[APPLIED] $action: $target"
  fi
}

remove_path() {
  local label="$1"
  local target="$2"
  log_action "REMOVE $label" "$target"
  if [ "$MODE" = "apply" ]; then
    rm -rf "$target"
  fi
  REMOVED_COUNT=$((REMOVED_COUNT + 1))
}

is_temp_media_or_artifact_ext() {
  local path="$1"
  local lower_ext
  case "$path" in
    *.*)
      lower_ext="$(printf '%s' "${path##*.}" | tr '[:upper:]' '[:lower:]')"
      case "$lower_ext" in
        png|jpg|jpeg|webp|gif|tmp|bak)
          return 0
          ;;
      esac
      ;;
  esac
  return 1
}

is_media_ext() {
  local path="$1"
  local lower_ext
  case "$path" in
    *.*)
      lower_ext="$(printf '%s' "${path##*.}" | tr '[:upper:]' '[:lower:]')"
      case "$lower_ext" in
        png|jpg|jpeg|webp|gif)
          return 0
          ;;
      esac
      ;;
  esac
  return 1
}

is_merged_into_base() {
  local ref="$1"
  if git -C "$REPO_ROOT" show-ref --verify --quiet refs/heads/dev; then
    if git -C "$REPO_ROOT" merge-base --is-ancestor "$ref" refs/heads/dev 2>/dev/null; then
      return 0
    fi
  fi
  if git -C "$REPO_ROOT" show-ref --verify --quiet refs/heads/main; then
    if git -C "$REPO_ROOT" merge-base --is-ancestor "$ref" refs/heads/main 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

echo "=== Workspace Cleanup ($MODE) ==="
echo "Repo root: $REPO_ROOT"

# 1. Rebuildable build & tool caches
if [ "$KEEP_DIST" -eq 0 ] && [ -e "$REPO_ROOT/dist" ]; then
  remove_path "cache" "$REPO_ROOT/dist"
fi

for cache_dir in "coverage" ".vitest" "node_modules/.cache"; do
  if [ -e "$REPO_ROOT/$cache_dir" ]; then
    remove_path "cache" "$REPO_ROOT/$cache_dir"
  fi
done

while IFS= read -r -d '' cache_file; do
  remove_path "temp-file" "$cache_file"
done < <(
  find "$REPO_ROOT" \
    \( -path "$REPO_ROOT/.git" -o -path "$REPO_ROOT/node_modules" -o -path "$REPO_ROOT/data" \) -prune \
    -o -type f \( -name '*.tsbuildinfo' -o -name '*.log' -o -name '.DS_Store' \) -print0
)

# 2. Untracked temporary media/artifact files inside workspace
while IFS= read -r -d '' rel_path; do
  case "$rel_path" in
    data/*|node_modules/*|.git/*)
      continue
      ;;
  esac
  if is_temp_media_or_artifact_ext "$rel_path"; then
    remove_path "untracked-media" "$REPO_ROOT/$rel_path"
  fi
done < <(git -C "$REPO_ROOT" ls-files --others --exclude-standard -z)

# 3. Git worktrees & merged local branches
WT_PATHS=()
WT_HEADS=()
WT_BRANCHES=()
WT_PRUNABLE=()

cur_wt=""
cur_head=""
cur_branch=""
cur_prunable=0

flush_worktree() {
  if [ -n "$cur_wt" ]; then
    WT_PATHS+=("$cur_wt")
    WT_HEADS+=("$cur_head")
    WT_BRANCHES+=("$cur_branch")
    WT_PRUNABLE+=("$cur_prunable")
  fi
  cur_wt=""
  cur_head=""
  cur_branch=""
  cur_prunable=0
}

while IFS= read -r line || [ -n "$line" ]; do
  if [ -z "$line" ]; then
    flush_worktree
    continue
  fi
  case "$line" in
    "worktree "*)
      cur_wt="${line#worktree }"
      ;;
    "HEAD "*)
      cur_head="${line#HEAD }"
      ;;
    "branch "*)
      cur_branch="${line#branch refs/heads/}"
      ;;
    "prunable"*)
      cur_prunable=1
      ;;
  esac
done < <(git -C "$REPO_ROOT" worktree list --porcelain)
flush_worktree

HAS_PRUNABLE=0
i=0
while [ "$i" -lt "${#WT_PATHS[@]}" ]; do
  if [ "${WT_PRUNABLE[$i]}" -eq 1 ]; then
    HAS_PRUNABLE=1
    log_action "PRUNE worktree" "${WT_PATHS[$i]}"
    PRUNED_COUNT=$((PRUNED_COUNT + 1))
  fi
  i=$((i + 1))
done

if [ "$HAS_PRUNABLE" -eq 1 ] && [ "$MODE" = "apply" ]; then
  git -C "$REPO_ROOT" worktree prune
fi

KEPT_WORKTREE_BRANCHES=()
if [ "${#WT_BRANCHES[@]}" -gt 0 ] && [ -n "${WT_BRANCHES[0]}" ]; then
  KEPT_WORKTREE_BRANCHES+=("${WT_BRANCHES[0]}")
fi

i=1
while [ "$i" -lt "${#WT_PATHS[@]}" ]; do
  wt_path="${WT_PATHS[$i]}"
  wt_head="${WT_HEADS[$i]}"
  wt_branch="${WT_BRANCHES[$i]}"
  wt_prunable="${WT_PRUNABLE[$i]}"
  i=$((i + 1))

  if [ "$wt_prunable" -eq 1 ]; then
    continue
  fi

  if [ ! -d "$wt_path" ]; then
    continue
  fi

  wt_resolved="$(cd "$wt_path" && pwd -P)"
  if [ "$wt_resolved" = "$REPO_ROOT" ]; then
    if [ -n "$wt_branch" ]; then
      KEPT_WORKTREE_BRANCHES+=("$wt_branch")
    fi
    continue
  fi

  wt_status="$(git -C "$wt_resolved" status --porcelain 2>/dev/null || echo "dirty")"
  if [ -z "$wt_status" ] && [ -n "$wt_head" ] && is_merged_into_base "$wt_head"; then
    log_action "REMOVE worktree" "$wt_resolved"
    if [ "$MODE" = "apply" ]; then
      git -C "$REPO_ROOT" worktree remove "$wt_resolved"
    fi
    REMOVED_COUNT=$((REMOVED_COUNT + 1))
  else
    echo "[SKIP] Dirty or unmerged worktree: $wt_resolved"
    SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
    if [ -n "$wt_branch" ]; then
      KEPT_WORKTREE_BRANCHES+=("$wt_branch")
    fi
  fi
done

while IFS= read -r branch; do
  [ -z "$branch" ] && continue
  if [ "$branch" = "main" ] || [ "$branch" = "dev" ] || [ "$branch" = "$CURRENT_BRANCH" ]; then
    continue
  fi

  is_kept_wt_branch=0
  if [ "${#KEPT_WORKTREE_BRANCHES[@]}" -gt 0 ]; then
    for kept_b in "${KEPT_WORKTREE_BRANCHES[@]}"; do
      if [ "$kept_b" = "$branch" ]; then
        is_kept_wt_branch=1
        break
      fi
    done
  fi
  if [ "$is_kept_wt_branch" -eq 1 ]; then
    continue
  fi

  if is_merged_into_base "refs/heads/$branch"; then
    log_action "DELETE branch" "$branch"
    if [ "$MODE" = "apply" ]; then
      git -C "$REPO_ROOT" branch -d "$branch"
    fi
    REMOVED_COUNT=$((REMOVED_COUNT + 1))
  fi
done < <(git -C "$REPO_ROOT" for-each-ref --format='%(refname:short)' refs/heads)

# 4. Optional Antigravity session artifact cleanup
if [ -n "$ARTIFACT_DIR" ]; then
  while IFS= read -r -d '' media_file; do
    if is_media_ext "$media_file"; then
      remove_path "session-media" "$media_file"
    fi
  done < <(find "$ARTIFACT_DIR" -maxdepth 1 -type f -print0)

  if [ -d "$ARTIFACT_DIR/.user_uploaded" ]; then
    while IFS= read -r -d '' upload_file; do
      if is_media_ext "$upload_file"; then
        remove_path "uploaded-media" "$upload_file"
      fi
    done < <(find "$ARTIFACT_DIR/.user_uploaded" -type f -print0)
  fi

  if [ -d "$ARTIFACT_DIR/scratch" ]; then
    while IFS= read -r -d '' scratch_entry; do
      remove_path "scratch" "$scratch_entry"
    done < <(find "$ARTIFACT_DIR/scratch" -mindepth 1 -maxdepth 1 -print0)
  fi
fi

echo "=== Summary ($MODE): removed=$REMOVED_COUNT pruned=$PRUNED_COUNT skipped=$SKIPPED_COUNT ==="
