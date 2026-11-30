# Design: Hisaab

The locked system. Every page, component, and redesign phase reads this first and shares it. Change it on purpose; the file is the rule. It reconciles the Refract visual identity with `docs/REDESIGN_PLAN.md` (Modern Web Guidance 1.0).

## System
- Genre: atmospheric editorial ledger
- Shape of the first page: app screen (the project's sticky top bar, investments and net worth first)
- Theme: Refract, water/pool (warm plaster paper, deep pool-blue ink, one ocean blue for action)
- Axes: light/grotesk-sans/cool · posture: restrained
- Signature: the net worth / portfolio value set light and large over its performance chart, the one panel per page with cast elevation
- Modes: System (default), Light, and Dark ("pool at night"); `<meta name="color-scheme">` and `color-scheme` on `:root` drive `light-dark()` tokens, backed by `localStorage` (with cross-tab `storage` sync and FOUC-prevention inline `<head>` script) plus the `hisaab-theme` cookie for SSR and `[data-theme]` scopes (such as `/dev/ui`)

## Tokens
`styles/tokens.css` is the source of truth; the names are the project's own (mapped from `docs/REDESIGN_PLAN.md` concepts below). Color pairs use OKLCH raw values (`--*-light` / `--*-dark`) resolved via `light-dark()` inside `@supports (color: light-dark(white, black))`, with `@media (prefers-color-scheme: dark)` and `[data-theme]` fallbacks.

- **Surfaces & Borders:** `--page` (warm plaster / deep pool slate, canvas), `--surface` (elevated card), `--surface-2` (warm parchment stone neutral `oklch(95.4% 0.011 85)` in light mode, pool slate inset in dark mode — for inset strips, segmented tracks, hover states, and KPI wells), `--line` (`1px` crisp card/list hairline), `--line-strong` (emphasized hairline), `--field-edge` (input borders meeting ≥ 3:1 non-text contrast).
- **Text:** `--heading`, `--text`, `--text-2`, `--text-3`, `--text-4` (muted/secondary roles verified at ≥ 4.5:1 text contrast against `--surface` and `--surface-2`).
- **Actions & Semantic Tones:** `--primary`, `--primary-btn`, `--primary-btn-hi`, `--on-primary`, `--primary-soft` (blue tint reserved strictly for accent chips, active badges, and interactive highlights), `--focus` (≥ 3:1 outline contrast), `--gain` / `--gain-tint` / `--gain-tint-strong`, `--warn` / `--warn-tint` / `--warn-tint-strong` (80%–94.9% budget thresholds and due-today chips, always paired with text), `--loss` / `--loss-tint` / `--loss-tint-strong` (≥ 95% / over-budget / losses).
- **Charts & Categories:** `--c1`..`--c8`, `--c-muted`, `--grid`, `--track`.
- **Scale & Shape:** spacing `--space-3xs` (2px) to `--space-2xl` (64px) plus `--space-grid` (20px); fixed type scale `--text-2xs` (11px) to `--text-4xl` (40px), body 15px, table cells 14px; radii `--radius-card: 18px`, `--radius-inner: 12px`, `--radius-control: 10px`, `--radius-pill: 999px`; durations `--dur-micro` (120ms), `--dur-short` (220ms), `--ease-out`.
- **Typography:** `--display: "Funnel Display", sans-serif`, `--sans: "Funnel Sans", system-ui, sans-serif`, `--mono: ui-monospace` (raw SMS and pairing codes only).

### Redesign Plan Token Reconciliation
| `REDESIGN_PLAN.md` concept | Canonical `styles/tokens.css` token |
|---|---|
| `--bg-canvas` / `--bg-surface` / `--bg-subtle` | `--page` / `--surface` / `--surface-2` |
| `--border-hairline` / `--border-strong` | `--line` / `--line-strong` |
| `--text-primary` / `--text-secondary` / `--text-muted` | `--heading` & `--text` / `--text-2` / `--text-3` & `--text-4` |
| `--accent` / `--accent-soft` | `--primary` / `--primary-soft` (note: `--accent` remains a chart dot tone) |
| `--positive` / `--warning` / `--danger` | `--gain` / `--warn` / `--loss` (with `-tint` / `-tint-strong` fills) |

## Type
- Titles and statement figures: Funnel Display 400 (300 for big hero figures), tracking -0.032em, sentence case, one colour.
- Everything else: Funnel Sans; labels and table heads 500, a step smaller, `--text-3`, sentence case, never tracked capitals.
- Numeric discipline: `font-variant-numeric: tabular-nums lining-nums` on `body` and every rupee figure, delta, percentage, date column, and chart axis.
- Wrapping & metrics: `font-size-adjust: from-font` to eliminate font-swap layout shifts; `text-wrap: balance` on headings and `<th>`; `text-wrap: pretty` on prose; `text-box: trim-both cap alphabetic` (behind `@supports`) on pills, badges, and button labels for optical centering. Use `min-block-size` rather than fixed `height` on text-bearing controls.

## Surfaces
- Container recipe: `--surface`, `--radius-card`, `1px solid var(--line)` hairline border, plus restrained ambient elevation (`--shadow-card`) in light mode; **no ambient card shadow in dark mode** (`--shadow-card: none`), relying on tonal surface stepping and `1px solid var(--line)`. Keep `--shadow-cast` for the single signature summary panel per page.
- Rules are horizontal (and paired column) hairlines inside tables, lists, and KPI strips only.
- Colour: ocean blue (`--primary`) only for the primary action, current location, and focus; green and red only for gains, losses, and ≥ 95%/over-budget states; amber (`--warn`) for approaching budgets (80%–94.9%) and due-today reminders; spending in normal text with minus (`−`, U+2212); transfers grey. Colour is never the sole signal.
- Color mixing: always use `color-mix(in oklab, ...)` when mixing with neutrals or transparency (avoids Chromium's powerless-hue `oklch` neutral pink shift).

## Controls & Modern Platform Primitives
- Primary button: `--primary-btn` pill, `--on-primary` text, `--btn-edge` top light, `min-block-size: 40px`; hover `--primary-btn-hi`.
- Secondary button: `--surface` pill with `--line-strong` hairline, same radius and height.
- Sticky navigation & tabs: scroll-state sticky top bar (`container-type: scroll-state`), CSS Anchor Positioning for gliding active nav/segmented pills (behind `@supports`), roving `tabindex` on segmented controls and filter toolbars.
- Overlays & disclosures: native `<dialog>` (`showModal()`) with `100dvh` safety, native `popover="auto"` with CSS Anchor Positioning, pure CSS `@starting-style` + `transition-behavior: allow-discrete` entry/exit, and native `<details>` collapsible groups (no heading inside `<summary>`) animated with `interpolate-size: allow-keywords`.
- Forms: notched white wells (`--surface`), `--field-edge` hairline, `--radius-inner`, `--focus` ring (`>= 3:1` contrast), `:user-invalid` synced with `aria-invalid`, helper hints placed **above** inputs via `aria-describedby`, non-shifting `:autofill` inset styling.
- Large tables & lists: `content-visibility: auto` with `contain-intrinsic-size` on full-page ledgers (`/money`, `/investments`).

## Motion
- Character: calm. Spatial transforms, anchor glides, scroll-driven effects, and smooth scrolling are gated inside `@media (prefers-reduced-motion: no-preference)`.
- Never use a blanket `* { transition: none !important }` reset—keep non-motion state transitions (color, background-color, border-color) active while disabling spatial motion under reduced motion.

## Exports
`styles/tokens.css` and `styles/globals.css` in this project. No Tailwind, third-party UI kits, or external font/CDN runtime requests; DB schema, financial calculation logic (`lib/domain/`), and Indian currency formatting (`en-IN`, `Lakh`/`Crore`) remain untouched.
