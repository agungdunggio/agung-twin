import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = resolve(
  process.cwd(),
  '.agents/skills/workspace-cleanup/scripts/cleanup.sh',
);

const createdDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  createdDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();
}

function runCleanup(cwd: string, args: string[]): string {
  return execFileSync('bash', [SCRIPT_PATH, ...args], {
    cwd,
    encoding: 'utf-8',
  });
}

function initFixtureRepo(prefix = 'agung-twin-cleanup-'): string {
  const repoDir = createTempDir(prefix);

  runGit(repoDir, ['init', '-b', 'main']);
  runGit(repoDir, ['config', 'user.email', 'test@example.com']);
  runGit(repoDir, ['config', 'user.name', 'Test User']);

  mkdirSync(join(repoDir, 'docs', 'assets'), { recursive: true });
  writeFileSync(join(repoDir, 'docs', 'assets', 'icon.png'), 'tracked-icon');
  writeFileSync(
    join(repoDir, '.gitignore'),
    ['.env', 'config/contacts.json', 'config/persona.md', 'data/', 'dist/', 'coverage/', '.vitest/', 'node_modules/'].join(
      '\n',
    ) + '\n',
  );

  runGit(repoDir, ['add', '.gitignore', 'docs/assets/icon.png']);
  runGit(repoDir, ['commit', '-m', 'chore: initial commit']);
  runGit(repoDir, ['checkout', '-b', 'dev']);

  return repoDir;
}

function populateCachesAndProtectedFiles(repoDir: string): void {
  mkdirSync(join(repoDir, 'dist'), { recursive: true });
  writeFileSync(join(repoDir, 'dist', 'index.js'), 'console.log(1);');

  mkdirSync(join(repoDir, 'coverage'), { recursive: true });
  writeFileSync(join(repoDir, 'coverage', 'lcov.info'), 'SF:index.ts');

  mkdirSync(join(repoDir, '.vitest'), { recursive: true });
  writeFileSync(join(repoDir, '.vitest', 'results.json'), '{}');

  mkdirSync(join(repoDir, 'node_modules', '.cache'), { recursive: true });
  writeFileSync(join(repoDir, 'node_modules', '.cache', 'dummy'), 'cache');

  writeFileSync(join(repoDir, '.DS_Store'), 'junk');
  writeFileSync(join(repoDir, 'debug.log'), 'log');
  writeFileSync(join(repoDir, 'tsconfig.tsbuildinfo'), '{}');

  writeFileSync(join(repoDir, 'preview.png'), 'untracked-png');
  writeFileSync(join(repoDir, 'shot.jpg'), 'untracked-jpg');
  writeFileSync(join(repoDir, 'photo.JPEG'), 'untracked-jpeg');
  writeFileSync(join(repoDir, 'temp.tmp'), 'untracked-tmp');

  // Protected private & runtime files
  writeFileSync(join(repoDir, '.env'), 'SECRET=1');
  mkdirSync(join(repoDir, 'config'), { recursive: true });
  writeFileSync(join(repoDir, 'config', 'contacts.json'), '[]');
  writeFileSync(join(repoDir, 'config', 'persona.md'), '# Persona');
  mkdirSync(join(repoDir, 'data'), { recursive: true });
  writeFileSync(join(repoDir, 'data', 'agung-twin.db'), 'sqlite-data');
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('workspace-cleanup cleanup.sh', () => {
  it('previews removals in --dry-run without deleting anything', () => {
    const repoDir = initFixtureRepo();
    populateCachesAndProtectedFiles(repoDir);

    const output = runCleanup(repoDir, ['--dry-run']);

    expect(output).toContain('[DRY-RUN] WOULD REMOVE cache:');
    expect(output).toContain(join(repoDir, 'dist'));
    expect(output).toContain(join(repoDir, '.DS_Store'));
    expect(output).toContain(join(repoDir, 'preview.png'));
    expect(output).toContain(join(repoDir, 'shot.jpg'));
    expect(output).toContain(join(repoDir, 'temp.tmp'));

    expect(existsSync(join(repoDir, 'dist', 'index.js'))).toBe(true);
    expect(existsSync(join(repoDir, '.DS_Store'))).toBe(true);
    expect(existsSync(join(repoDir, 'preview.png'))).toBe(true);
    expect(existsSync(join(repoDir, 'shot.jpg'))).toBe(true);
    expect(existsSync(join(repoDir, 'temp.tmp'))).toBe(true);
  });

  it('removes caches and untracked media in --apply while preserving tracked and private files', () => {
    const repoDir = initFixtureRepo();
    populateCachesAndProtectedFiles(repoDir);

    const output = runCleanup(repoDir, ['--apply']);
    expect(output).toContain('=== Workspace Cleanup (apply) ===');

    expect(existsSync(join(repoDir, 'dist'))).toBe(false);
    expect(existsSync(join(repoDir, 'coverage'))).toBe(false);
    expect(existsSync(join(repoDir, '.vitest'))).toBe(false);
    expect(existsSync(join(repoDir, 'node_modules', '.cache'))).toBe(false);
    expect(existsSync(join(repoDir, '.DS_Store'))).toBe(false);
    expect(existsSync(join(repoDir, 'debug.log'))).toBe(false);
    expect(existsSync(join(repoDir, 'tsconfig.tsbuildinfo'))).toBe(false);
    expect(existsSync(join(repoDir, 'preview.png'))).toBe(false);
    expect(existsSync(join(repoDir, 'shot.jpg'))).toBe(false);
    expect(existsSync(join(repoDir, 'photo.JPEG'))).toBe(false);
    expect(existsSync(join(repoDir, 'temp.tmp'))).toBe(false);

    // Tracked & protected files must remain intact
    expect(existsSync(join(repoDir, 'docs', 'assets', 'icon.png'))).toBe(true);
    expect(existsSync(join(repoDir, '.env'))).toBe(true);
    expect(existsSync(join(repoDir, 'config', 'contacts.json'))).toBe(true);
    expect(existsSync(join(repoDir, 'config', 'persona.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'data', 'agung-twin.db'))).toBe(true);
  });

  it('removes clean merged worktrees and merged branches even with spaces in path, keeping dirty/unmerged worktrees', () => {
    const parentDir = createTempDir('agung twin spaces ');
    const repoDir = join(parentDir, 'main repo');
    mkdirSync(repoDir, { recursive: true });

    runGit(repoDir, ['init', '-b', 'main']);
    runGit(repoDir, ['config', 'user.email', 'test@example.com']);
    runGit(repoDir, ['config', 'user.name', 'Test User']);
    writeFileSync(join(repoDir, 'README.md'), '# test\n');
    runGit(repoDir, ['add', 'README.md']);
    runGit(repoDir, ['commit', '-m', 'chore: init']);
    runGit(repoDir, ['checkout', '-b', 'dev']);

    // Merged branch without worktree
    runGit(repoDir, ['checkout', '-b', 'feat/merged-branch']);
    writeFileSync(join(repoDir, 'merged.txt'), 'done\n');
    runGit(repoDir, ['add', 'merged.txt']);
    runGit(repoDir, ['commit', '-m', 'feat: merged']);
    runGit(repoDir, ['checkout', 'dev']);
    runGit(repoDir, ['merge', '--no-ff', 'feat/merged-branch', '-m', 'merge feat/merged-branch']);

    // Clean & merged worktree
    const mergedWt = join(parentDir, 'wt clean merged');
    runGit(repoDir, ['worktree', 'add', '-b', 'chore/wt-merged', mergedWt, 'dev']);

    // Dirty / unmerged worktree
    const dirtyWt = join(parentDir, 'wt dirty unmerged');
    runGit(repoDir, ['worktree', 'add', '-b', 'feat/wt-dirty', dirtyWt, 'dev']);
    writeFileSync(join(dirtyWt, 'wip.txt'), 'uncommitted');

    const output = runCleanup(repoDir, ['--apply']);

    expect(output).toContain(`[APPLIED] REMOVE worktree: ${mergedWt}`);
    expect(output).toContain(`[SKIP] Dirty or unmerged worktree: ${dirtyWt}`);
    expect(output).toContain('[APPLIED] DELETE branch: feat/merged-branch');
    expect(output).toContain('[APPLIED] DELETE branch: chore/wt-merged');

    expect(existsSync(mergedWt)).toBe(false);
    expect(existsSync(dirtyWt)).toBe(true);

    const branches = runGit(repoDir, ['branch', '--format=%(refname:short)']).split('\n');
    expect(branches).toContain('main');
    expect(branches).toContain('dev');
    expect(branches).toContain('feat/wt-dirty');
    expect(branches).not.toContain('feat/merged-branch');
    expect(branches).not.toContain('chore/wt-merged');
  });

  it('cleans temporary media and scratch/ in --artifact-dir while preserving .system_generated/ and .md files', () => {
    const repoDir = initFixtureRepo();
    const artifactDir = createTempDir('agung-twin-artifacts-');

    writeFileSync(join(artifactDir, 'preview.jpg'), 'img');
    writeFileSync(join(artifactDir, 'plan.md'), '# Keep me');

    mkdirSync(join(artifactDir, '.user_uploaded'), { recursive: true });
    writeFileSync(join(artifactDir, '.user_uploaded', 'upload.png'), 'upload');

    mkdirSync(join(artifactDir, 'scratch'), { recursive: true });
    writeFileSync(join(artifactDir, 'scratch', 'temp.txt'), 'scratch');

    mkdirSync(join(artifactDir, '.system_generated', 'logs'), { recursive: true });
    writeFileSync(join(artifactDir, '.system_generated', 'logs', 'transcript.jsonl'), '{}');

    runCleanup(repoDir, ['--apply', '--artifact-dir', artifactDir]);

    expect(existsSync(join(artifactDir, 'preview.jpg'))).toBe(false);
    expect(existsSync(join(artifactDir, '.user_uploaded', 'upload.png'))).toBe(false);
    expect(existsSync(join(artifactDir, 'scratch', 'temp.txt'))).toBe(false);

    expect(existsSync(join(artifactDir, 'plan.md'))).toBe(true);
    expect(existsSync(join(artifactDir, '.system_generated', 'logs', 'transcript.jsonl'))).toBe(true);
  });
});
