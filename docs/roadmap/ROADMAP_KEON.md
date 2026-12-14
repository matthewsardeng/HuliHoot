# Keon Track Roadmap (`track/keon-ui` — Claude Design & HCI Frontend)

Target pace: **5 sessions (K1–K5), ~25–35 min each (< 3 hours total)**.
Each session completes **strictly ONE milestone**, checks for visual/responsive/accessibility bugs, runs `pnpm typecheck && pnpm build`, updates Graphify, and commits cleanly.

## Exclusive File Ownership
- Write allowed: `src/ui/`, `src/styles/`, `src/config/brand.ts`, `public/icons/`, `index.html`, `docs/roadmap/keon-state.json`
- Read-only reference: `src/contracts/hootContract.ts` and `src/contracts/mockAdapter.ts`
- NEVER edit: `src/engine/`, `src/audio/`, `src/alerts/`, `src/storage/`, `src/supabase/`, `supabase/`, `scripts/`, `vercel.json`, `vite.config.ts`

## Mandatory HCI & Anti-Slop Design Contract
Apply `/awesome-design`, `/apple-design`, `/emil-design-eng`, `/better-ui`, `/better-interface`:
1. **Zero Gradients:** Pure flat surfaces only (`#F7F6F2` matte paper, `#FFFFFF` panels, `#161616` ink, `#595854` muted ink, `#E4E1D8` 1px borders; dark `#111110` / `#1B1B19`; OLED Standby `#000000`).
2. **Zero Decorative Dots:** No flashing or static colored circles/dots placed before text or headings.
3. **Zero ALL-CAPS Subheadings:** Never use `uppercase` on section headers or labels—use calm sentence-case hierarchy through size, weight, and optical tracking.
4. **Zero Unnecessary Badges/Pills:** No badge walls, tag clouds, or redundant status chips cluttering the primary surface.
5. **Zero Buzzwords or Clutter Copy:** Plain, human everyday words only (*"Listening"*, *"Muted"*, *"Door knock"*, *"Room tuning"*). No *"AI-Powered"*, *"Smart Engine"*, *"Next-Gen"*.
6. **Craft & Motion:** Concentric border radii (`outer = inner + padding`), `:active { transform: scale(0.97) }` with `160ms cubic-bezier(0.23, 1, 0.32, 1)`, never `transition: all`, never `ease-in`, never `scale(0)` entries, `@media (hover: hover) and (pointer: fine)` on hover states, and `@media (prefers-reduced-motion: reduce)` static fallbacks.

---

## Milestones

### K1 — Brand Identity, Geometric Logo & Anti-Slop Token System
- **Goal:** Craft a distinctive, flat geometric **Hoot** emblem, crisp PWA icons, and foundational design tokens.
- **Changes:**
  - Design minimal geometric single-stroke **Hoot** SVG mark (`src/ui/components/HootLogo.tsx` using `currentColor`) + export flat crisp PWA assets (`public/icons/favicon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable.png`).
  - Update `index.html` (clean typography setup, theme-color, apple-touch-icon, safe-area viewport).
  - Create `src/styles/tokens.css` defining Light (Warm Paper), Dark (Studio Charcoal), High-Contrast (WCAG AAA), and OLED Standby (`#000000`) CSS variables, custom `--ease-out` / `--ease-drawer` curves, tabular numerals, and `prefers-reduced-motion` / `prefers-contrast` rules.
  - Create `src/ui/devPreview.ts` helper (temporary entry or `?mock=1` preview note) without modifying Matt's `src/App.tsx`—verify via Vite build + component render check.
- **Proof Gate:** `pnpm typecheck && pnpm build` PASS; verify 0 gradients & 0 `uppercase` rules in `src/styles/`; icons render crisp at 16px, 192px, 512px.

### K2 — Primary Calm Instrument Surface (`src/ui/`)
- **Goal:** Build the clean, straightforward primary interface wired strictly to `HootController` via `useSyncExternalStore`.
- **Changes:**
  - `src/ui/HootShell.tsx`: Root responsive layout (`<= 680px` centered column on desktop, thumb-friendly mobile layout) accepting `{ controller: HootController; diagnosticsNode?: ReactNode }`.
  - `src/ui/components/TopBar.tsx`: Hoot mark + wordmark, quiet theme/standby button, Room Tuning trigger, Account/Privacy trigger.
  - `src/ui/components/ListenInstrument.tsx`: Single calm primary **Listen / Mute** control integrated with a smooth acoustic level indicator (`transform`/`opacity` only), clear current-state readout, mic-error recovery card, and inline active alert card (distinct icon + plain-English reason + Dismiss).
  - `src/ui/components/TriggerList.tsx`: Clean flat rows for the 4 built-in triggers + `"Teach a sound"` row (accessible native switches, `>= 44px` touch targets).
  - `src/ui/components/RecentAlerts.tsx`: Compact recent alert list (3 visible inline, expandable) with reversible `"False alarm"` and `"Undo"` buttons.
- **Proof Gate:** `pnpm typecheck && pnpm build` PASS; zero decorative dots, zero pills, zero ALL-CAPS headers; all interactive controls work cleanly against `MockHootAdapter`.

### K3 — Progressive Disclosure Sheets (Room Tuning, Teach Sound, Account & Privacy)
- **Goal:** Keep the main screen serene by tucking configuration, calibration, custom sound teaching, and Supabase account/privacy controls one calm layer deep.
- **Changes:**
  - `src/ui/components/Sheet.tsx`: Accessible modal/bottom-sheet (`overscroll-behavior: contain`, Escape close, focus management, `--ease-drawer`, static crossfade in reduced-motion).
  - `src/ui/components/TuningSheet.tsx`: 3-second Room Calibration progress view, Environment selector (`Quiet`, `Fan or AC`, `Loud room`), per-trigger reversible sensitivity sliders (`-20%` to `+20%`, step `4%`) with Reset, Output mode (`Visual only` / `Headphone chime`), Test signal buttons, and subtle `Diagnostics` disclosure slot (`diagnosticsNode`).
  - `src/ui/components/TeachSoundDialog.tsx`: 2-second guided sound capture with label input, live progress, and honest quality feedback (`good` / `too_quiet` / `too_noisy`).
  - `src/ui/components/AccountPrivacySheet.tsx`: Plain-English local-first guarantee, Guest vs. Sign-In/Sign-Up form, explicit *"Sync alert history metadata (never audio)"* consent toggle, 1-click Export JSON download, Clear Cloud Logs, Delete Account (with clear confirmation), and assistive-tool disclaimer.
- **Proof Gate:** `pnpm typecheck && pnpm build` PASS; all empty, loading, error, signed-out, and signed-in states verified cleanly.

### K4 — Mobile OLED Desk Standby, Seizure-Safe Alert Glow & Install Guide
- **Goal:** Complete mobile-first PWA ergonomics for Android standalone use and inclusive accessibility.
- **Changes:**
  - `src/ui/components/OledStandby.tsx`: Pure `#000000` full-screen tabletop mode showing dim `Listening` text and Wake-Lock status; transitions to high-contrast alert display when triggered; single tap exits cleanly.
  - `src/ui/components/AlertEdgeGlow.tsx`: Seizure-safe smooth opacity border pulse (`<= 1 Hz`) with static solid high-contrast border under `prefers-reduced-motion`.
  - `src/ui/components/InstallPrompt.tsx`: Quiet, dismissible Android `beforeinstallprompt` action (and brief iOS Safari hint) — zero aggressive popups.
  - Polish responsive spacing across `320px`, `360px`, `768px`, `1280px` and verify `@media (hover: hover)` on all hover styles.
- **Proof Gate:** `pnpm typecheck && pnpm build` PASS; `0 px` horizontal overflow at `320px`, `360px`, `1280px`.

### K5 — Full `/better-interface` Audit, Bug Sweep & Clean Handoff to Matt
- **Goal:** Run a rigorous 7-domain interface audit (accessibility, layout, writing, typography, color, UI polish, motion) and prepare a zero-conflict handoff branch for Matt's M4 merge.
- **Changes:**
  - Audit every file under `src/ui/` and `src/styles/` against `/better-interface` escalation triggers (accessible names, keyboard reachability, focus indicators, contrast ratios, reduced-motion, 320px/200% zoom, zero state by color alone, destructive confirmation).
  - Grep audit confirming `0` gradients, `0` ALL-CAPS subheadings, `0` AI-slop comments, and `0` files modified outside Keon's exclusive paths (`git diff --name-only main`).
  - Run `graphify update` and verify clean `pnpm typecheck && pnpm build`.
- **Proof Gate:** Zero HIGH findings, clean `git diff --name-only main`, `track/keon-ui` pushed and ready for Matt's M4 merge.
