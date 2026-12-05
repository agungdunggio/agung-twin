## Summary

<!-- Keep brief. Include the smallest diagram, diff-sketch, file tree, or Mermaid flow that makes the change clear. -->

Closes #

## Evidence

- **Before:** <!-- failing test, error log, or prior behavior -->
  **After:** <!-- passing `pnpm type-check && pnpm test && pnpm build` output or screenshot -->

## Merge Danger

**Door:** <!-- two-way (easy to revert) or one-way (destructive/schema/irreversible) -->

**Blast Radius:** <!-- one-word scope, e.g., Isolated / Adapter / Core / Schema -->

<!-- Optional: potential ramifications of merging -->

## Checklist

- [ ] Linked to a GitHub Issue (`Closes #...`)
- [ ] `pnpm type-check && pnpm test && pnpm build` passed locally
- [ ] Audited diff for secrets, phone numbers, LIDs, and private configs (`.env`, `config/contacts.json`, `config/persona.md`, `data/`)
- [ ] Targets `dev` (feature/fix) or `main` from `dev` (release PR)
