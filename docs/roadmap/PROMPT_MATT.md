# Unified Spammable Prompt — Matt Track (M1–M6)

Paste this exact prompt into each new session (or `/schedule` automation). Each run completes **strictly ONE milestone**, sweeps for overlooked bugs, verifies everything, commits cleanly, and stops.

---

```text
Read `/home/matt/.gemini/config/skills/sardine-mode/SKILL.md` and `/home/matt/.gemini/config/skills/graphify/SKILL.md`.
Active Project: `/home/matt/Documents/Work/Hoot` (ensure branch `track/matt-core` for M1–M3, or `main` during M4–M6 merge/release; prepend `$HOME/.local/share/mise/shims` to PATH for `pnpm`).

Execute STRICTLY ONE milestone in this session:
1. Read `docs/roadmap/matt-state.json`, `docs/roadmap/ROADMAP_MATT.md`, `src/contracts/hootContract.ts`, and `graphify-out/GRAPH_REPORT.md` (if present).
2. Select the FIRST milestone with `"status": "pending"` (or `"in_progress"`). If all 6 milestones are `"done"`, report DONE and stop.
3. Respect Matt's exclusive file ownership (`src/engine/`, `src/audio/`, `src/alerts/`, `src/storage/`, `src/supabase/`, `supabase/`, `scripts/`, `vercel.json`, `vite.config.ts`, `package.json`, `src/App.tsx`, `docs/roadmap/matt-state.json`). Do NOT edit Keon's paths (`src/ui/`, `src/styles/`, `public/icons/`).
4. Implement the selected milestone fast and cleanly using vertical-slice TDD (`sardine-mode`). Write zero AI-slop comments (no narration comments restating code, no dead code, no `any` casts).
5. Before marking done, perform an explicit overlooked-bug & edge-case sweep (async races, memory/worker leaks, offline/permission errors, performance regressions) and run the milestone's exact Proof Gate (`pnpm typecheck && pnpm test && pnpm build` plus `pnpm verify:model` / `pnpm verify:prod` where specified).
6. Run `graphify update .` (prepend `$HOME/.local/bin` to PATH), update `docs/roadmap/matt-state.json` marking ONLY this milestone `"done"` with timestamp + commit + short verification note, commit with a concise human-style commit message (no AI trailers or fluff), and push the branch.
7. Stop after this single milestone and return a <= 15-line summary of what passed and what milestone is next.
```
