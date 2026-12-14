# Unified Spammable Prompt — Keon Track (K1–K5, Claude Design)

Paste this exact prompt into each new session (5 sessions total for K1–K5). Each run completes **strictly ONE milestone**, enforces zero AI-slop design rules, checks for UI/accessibility bugs, commits cleanly, and stops.

---

```text
Follow HCI minimalism and craft standards (Apple HIG, Emil Design Engineering, Better-UI, Better-Interface, Sardine Mode, Graphify).
Active Project: `Hoot` repository on branch `track/keon-ui` (run `git checkout track/keon-ui && git pull`).

Execute STRICTLY ONE milestone in this session:
1. Read `docs/roadmap/keon-state.json`, `docs/roadmap/ROADMAP_KEON.md`, `src/contracts/hootContract.ts`, `src/contracts/mockAdapter.ts`, and `graphify-out/GRAPH_REPORT.md` (if present).
2. Select the FIRST milestone with `"status": "pending"` (or `"in_progress"`). If all 5 milestones are `"done"`, report DONE and stop.
3. Respect Keon's exclusive file ownership (`src/ui/`, `src/styles/`, `src/config/brand.ts`, `public/icons/`, `index.html`, `docs/roadmap/keon-state.json`). NEVER edit Matt's paths (`src/engine/`, `src/audio/`, `src/alerts/`, `src/storage/`, `src/supabase/`, `supabase/`, `scripts/`, `vercel.json`, `vite.config.ts`). Wire all UI strictly to `HootController` + `MockHootAdapter`.
4. Enforce ZERO AI-slop strictly:
   - NO gradients anywhere.
   - NO flashing or decorative dots/circles before text.
   - NO ALL-CAPS subheadings (`text-transform: uppercase` banned on headers/labels).
   - NO unnecessary badges, pills, buzzwords, or clutter copy.
   - Use Warm Paper Editorial (`#F7F6F2` canvas, `#FFFFFF` panels, `#161616` ink, `#E4E1D8` hairlines), dark mode, high-contrast AAA mode, pure `#000000` OLED standby, tactile `:active { transform: scale(0.97) }`, custom `--ease-out`, concentric border radii, `@media (hover: hover)`, and seizure-safe `prefers-reduced-motion`.
   - Write zero AI-slop code comments.
5. Before marking done, sweep for overlooked layout/a11y/touch/overflow bugs across `320px`, `360px`, and `1280px`, verify `git diff --name-only main` stays inside Keon's paths, and run `pnpm typecheck && pnpm build`.
6. Run `graphify update .` (if `graphify` is installed), update `docs/roadmap/keon-state.json` marking ONLY this milestone `"done"` with timestamp + verification note, commit with a concise human-style commit message (no AI trailers or fluff), and push `track/keon-ui`.
7. Stop after this single milestone and return a <= 15-line summary of what passed and what milestone is next.
```
