# Contributing to Agung Twin

Thank you for contributing! Please follow the workflow below so `main` stays clean, tested, and release-ready.

## Workflow

1. **Create an Issue first**: Open a [Bug Report](.github/ISSUE_TEMPLATE/bug_report.yml) or [Feature Request](.github/ISSUE_TEMPLATE/feature_request.yml) describing the problem, goal, and acceptance criteria.
2. **Branch from `dev`**:
   ```bash
   git checkout dev && git pull origin dev
   git checkout -b feat/<issue-number>-short-description
   ```
   - Never push directly to `main` or force-push to `main` or `dev`.
3. **Develop & Verify**:
   ```bash
   pnpm type-check && pnpm test && pnpm build
   ```
   - Preserve the invariants in [docs/INVARIANTS.md](docs/INVARIANTS.md).
   - Changes to covered state machines (`I2` takeover/pause cancellation or `I3` per-chat batch serialization) also require a formal verification check under `.agents/skills/verify-formal-<property>/` (report as **blocked** if the verifier is not installed; never auto-install).
4. **Privacy & Self-Review**:
   - Never commit `.env`, `config/contacts.json`, `config/persona.md`, `data/`, `docs-dev/`, or any real phone numbers, LIDs, or API keys.
   - Inspect your full diff line-by-line for security, privacy, and invariant regressions before opening a PR.
5. **Open a Pull Request**:
   - Target `dev` (or `main` from `dev` for releases).
   - Fill out `.github/pull_request_template.md` (`Summary`, `Evidence`, `Merge Danger`) and link the issue (`Closes #<id>`).
   - Arrange an independent code review (separate from the author), then wait for CI (`verify`) and explicit owner approval (`@agungdunggio`) before merging.

See [AGENTS.md](AGENTS.md) and [docs/INVARIANTS.md](docs/INVARIANTS.md) for the complete engineering & AI-agent ruleset.
