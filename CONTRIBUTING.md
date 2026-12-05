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
4. **Privacy Check**:
   - Never commit `.env`, `config/contacts.json`, `config/persona.md`, `data/`, or any real phone numbers, LIDs, or API keys.
5. **Open a Pull Request**:
   - Target `dev` (or `main` from `dev` for releases).
   - Fill out `.github/pull_request_template.md` (`Summary`, `Evidence`, `Merge Danger`) and link the issue (`Closes #<id>`).
   - Wait for CI (`verify`) and owner approval (`@agungdunggio`) before merging.

See [AGENTS.md](AGENTS.md) for the complete engineering & AI-agent ruleset.
