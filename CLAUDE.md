# CLAUDE.md: project invariants

MoleculeForge is an offline molecular workbench (`ui/`, `compute/`, `app-shell/`, `android/`) with a
game on top of it (`shared/`, `server/`, `ui/src/game/`). The game's specification is
`docs/GAME_UPGRADE_SPEC_LOCKED.md`; how it maps to this repository is in `docs/CODEBASE_AUDIT.md`.

1. **Non-interactive commands.** Pass `CI=true` / `--yes`; use `vitest run`, never watch mode. Run
   servers in the background, poll `/api/health` for at most 15 s, and stop them by PID afterwards.
2. **The simulator core stays intact.** The game reaches it only through `GameSimulationBridge`
   (`ui/src/game/bridge/`), which snapshots the workbench on entry and restores it on exit. The host
   canvas is kept in step with its container by `ResizeObserver` (0 px pointer drift).
3. **Offline promise.** The desktop app, MoleculeForge Lite and the Android app make no network
   requests. Accounts and global rankings exist only when the page is served by `server/`, which
   announces its API in the page itself (`<meta name="mf-game-api">`). Never probe for a server.
4. **Zero-config dual adapters.** PostgreSQL, Redis, SMTP/Resend and OAuth are used when their
   environment variables are set; otherwise SQLite (WAL), an in-process sorted set and the
   development outbox. `/api/dev/outbox` never exists when `NODE_ENV=production`.
5. **One source of chemistry.** `shared/src/chemistryConstants.ts` (28 elements, 25 bond enthalpies)
   and the 15 precision rules in `shared/src/` are imported by client and server alike. After
   changing the catalogue run `scripts/build_game_catalog.py`, then `scripts/chem_accuracy_verifier.py`.
6. **The server decides.** Scores, elapsed time, hint counts and first tries are computed by the server
   from `workspace_challenge_nonces`; certificate signatures are compared with `crypto.timingSafeEqual`.
7. **No suppressions.** No `@ts-ignore`, `as any`, empty `catch {}`, skipped tests or placeholder text.
8. **Red team.** All 35 vectors (`tests/redteam/`) and the 15 precision rules (`tests/chem-precision/`)
   must pass before `docs/CLAUDE_EXECUTION_STATE.json` may say `CONVERGED_ZERO_DEFECTS`. The Stop hook
   in `.claude/settings.json` enforces that; never set the status without a green run behind it.

Every user-facing string lives in `ui/src/locales/{en,th}/`; `pnpm --dir ui i18n:check` enforces it.
