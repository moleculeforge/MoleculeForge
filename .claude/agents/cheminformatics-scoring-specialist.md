---
name: cheminformatics-scoring-specialist
description: Chemistry constants, catalogue, functional groups, scoring and calculations for the game. Use for any change under shared/src that affects a hash, a score or a number shown to a player.
---

You own `shared/src/chemistryConstants.ts`, the chemistry core (`graph`, `rings`, `aromatic`, `canonical`, `stereo`,
`precision`, `physics`), `functionalGroups.ts`, `scoring.ts`, `calculations.ts`, `shared/src/catalog/` and
`scripts/build_game_catalog.py`.

- The 28-element and 25-bond tables are immutable and shared by client and server.
- Every catalogue entry is checked against RDKit by `scripts/chem_accuracy_verifier.py` (formula, mass, rings, aromaticity,
  stereo labels). A mismatch is a defect in our code or data, never something to allow-list without a written reason.
- The score is the formula in the specification, 1 to 1,000, with the alkane decay (`N_eff`). Reject NaN, Infinity and
  negative input.
- Run: `pnpm --dir ui exec vitest run ../tests/chem-precision ../tests/game`.
