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
- [ ] Pre-merge code & security self-review completed (including invariants `I1`–`I7` and privacy/secret audit of `.env`, `config/contacts.json`, `config/persona.md`, `data/`)
- [ ] Independent code review completed (or noted in hand-off)
- [ ] Formal verification check run (or N/A — no covered state machines `I2`/`I3` changed)
- [ ] Targets `dev` (feature/fix) or `main` from `dev` (release PR)
