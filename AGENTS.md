# AGENTS.md

Persistent memory plugin for OpenCode (Turso vector search, auto-capture, Svelte web UI).

## Stack

| Piece     | Details                                                               |
| --------- | --------------------------------------------------------------------- |
| Runtime   | **Bun** only (`bun` / `bunx`, not npm/npx)                            |
| Backend   | TypeScript under `src/` (folders = domains: host, memory, capture, …) |
| UI        | Svelte in `web/`, built to `dist/web`                                 |
| Plugin    | Entry `src/plugin.ts` + `src/host/`; tags via package export `./tags` |
| Platforms | Apple Silicon / Linux / Windows OK — **not** Intel Mac (`darwin/x64`) |

## Commands

```bash
bun install
bun test                         # full suite (~local Quality/smoke gate)
bun test path/to/file.test.ts    # targeted
bun run typecheck
bun run check                    # format + lint + typecheck (must be green before PR)
bun run build
bun run web:dev                  # UI only (SIM: OPENCODE_MEM_SIM=1)
```

## Definition of done (local CI)

PR CI is a fail-fast cascade: `check` → Linux smoke → macOS smoke → Windows smoke. Embedding (path-triggered) is likewise staged: Ubuntu → Windows → nested macOS. Full 5-OS matrices run on `main` / weekly / dispatch only.

Locally, before you call a code change done:

1. Touched tests: `bun test <relevant files>`
2. Always when code/config changed: `bun run check`
3. When touching packaging, plugin exports, or `src/embedding/**`: `bun run build`, then consider `node scripts/smoke-test.mjs` after pack if needed
4. Nested OpenCode / real ONNX embedding smokes are heavy — run only when those paths change (`scripts/verify-*.mjs`)

Do **not** claim CI is green from local alone; do claim the gates above passed.

## Git — Conventional Commits required

Use [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/) for every commit **and** (with squash-merge) the **PR title**.

```
<type>[optional scope]: <description>
```

Allowed types: `feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert`  
Imperative, no trailing period; scope optional (`fix(turso):`); breaking via `!` or `BREAKING CHANGE:` footer.

Example: `fix(ai): harden provider discovery`

## Pull requests

- Base: `main` · **PR title** = landing commit on `main` (Conventional Commit subject; repo squash-merges)
- **Ready for review is the default.** Once implementation, self-review, and required local checks are complete, open the PR with `gh pr create` (no `--draft`). Do not wait for maintainer review or pending remote CI to request review.
- Use `--draft` only for unfinished work or when the user explicitly requests it. When finishing work on an existing draft, run `gh pr ready <number>` unless the user asked to keep it in draft.
- **Before reporting a PR task complete**, run `gh pr view <number> --json url,isDraft` and verify `isDraft` is `false`. If the PR remains a draft, report why and what is needed to make it ready. Report pending or failed CI separately.
- Body **must** follow [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) (Summary, Test plan, Checklist) — fill every section; no Conventional Commit syntax in the body
- Before opening / marking ready: `bun run check` + relevant `bun test` (full `bun test` when the change is broad)
- Update README/docs when behavior or process changes

## Habits

- Match local patterns; no drive-by refactors; keep diffs focused
- Prefer libraries already in the tree
- Never commit secrets, `data/`, or `node_modules`
- Only commit when explicitly asked; ask before destructive git (`push --force`, hard reset, history rewrite)
- Prefer a small PR over a mixed large one
