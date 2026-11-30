# Hisaab Dashboard Redesign Plan (Modern Web Guidance 1.0)

## 0. Ground Rules Before Editing
1. Read `CLAUDE.md`, `DESIGN.md`, `package.json`, and all files in `styles/` first. Preserve existing domain rules, Indian rupee formatting (`Lakh`/`Crore`, `en-IN` grouping), privacy invariants (local-only, no external font/CDN trackers), and passing Vitest suite.
2. Keep Hisaab's calm, warm editorial ledger personality—upgrade craft, density balance, semantic clarity, and modern web platform foundations rather than turning it into a flashy SaaS dashboard.
3. Follow **Chrome Modern Web Guidance 1.0** (`modern-web-guidance` skill) for every HTML, CSS, accessibility, animation, and performance pattern.

---

## 1. Visual System & Design Tokens

### Surface & Color Architecture (`color-scheme` + `light-dark()`)
- Add `<meta name="color-scheme" content="light dark">` in root layout `<head>` so dark-mode users never see a white FOUC on load.
- Set `color-scheme` cleanly on `:root` (`light dark` for System, `light` or `dark` when overridden) so native scrollbars, date inputs, and form controls automatically theme themselves.
- Define semantic tokens using CSS `light-dark()` so light and dark themes stay synchronized without duplicated rule blocks:
  - `--bg-canvas`: `light-dark(#F7F5F0, #111315)` (warm paper / deep slate charcoal)
  - `--bg-surface`: `light-dark(#FFFFFF, #181B1E)`
  - `--bg-subtle`: `light-dark(#F3F0E9, #202428)` (inset strips, hover rows, KPI wells)
  - `--border-hairline`: `light-dark(#E5E0D5, #2A2F35)` (1px crisp card edges)
  - `--border-strong`: `light-dark(#D1C9BA, #3A4149)`
  - `--text-primary`: `light-dark(#18191B, #F2F4F6)`
  - `--text-secondary`: `light-dark(#5B616A, #9AA3AE)`
  - `--text-muted`: `light-dark(#767C85, #7B848E)` (verify WCAG AA >= 4.5:1 contrast)
  - `--accent`: `light-dark(#005A8B, #4EA8DE)`
  - `--accent-soft`: `light-dark(#E6F1F7, color-mix(in oklch, #4EA8DE 16%, transparent))`
  - `--positive`: `light-dark(#137345, #3CC480)` + `--positive-soft`
  - `--warning`: `light-dark(#A85D0A, #E5A046)` + `--warning-soft` (for 85–95% budget & due-today chips)
  - `--danger`: `light-dark(#B83227, #F06D61)` + `--danger-soft` (for >95% / over-budget / deficit)

### Elevation & Radii
- Replace diffuse Material drop shadows with **hairline borders + restrained ambient elevation**:
  - Card border: `1px solid var(--border-hairline)`
  - Card shadow (light): `0 1px 2px rgba(24, 25, 27, 0.04), 0 4px 12px rgba(24, 25, 27, 0.03)`
  - Card shadow (dark): `none` (rely on tonal surface stepping + hairline border)
  - Radius scale: `--radius-card: 16px`, `--radius-inset: 12px`, `--radius-control: 10px`, `--radius-pill: 999px`.

### Typography & Numeric Discipline
- Strictly enforce `font-variant-numeric: tabular-nums lining-nums` on every rupee amount, delta, percentage, date column, and chart axis.
- Apply `text-wrap: balance` to headings and KPI labels; `text-wrap: pretty` to helper/description copy.
- Define `font-size-adjust` on fallback font stacks to eliminate font-swap layout shifts (CLS).
- Use `text-box-trim: trim-both; text-box-edge: cap alphabetic;` (behind `@supports`) on pill badges and buttons for exact optical vertical centering.

---

## 2. Dashboard Layout Blueprint (Zero Dead Space)

Use a `max-width: 1320px` centered container with a 12-column responsive CSS Grid (`gap: 20px`) and **CSS Container Queries (`container-type: inline-size`)** on every major card so cards adapt to their own width.

```text
+-------------------------------------------------------------------------+
| hisaab.   [ Dashboard | Money | Investments | Reports | Tax | Settings ] | (Eye) (Theme) |
+-------------------------------------------------------------------------+
| Dashboard · 30 Nov 2026                                 [+ Add transaction] |
+-------------------------------------------------------------------------+
| [8 cols] NET WORTH                     | [4 cols] RIGHT RAIL (Stacked)  |
|  Net worth           [1D 1W 1M 3M 1Y]  |  +---------------------------+ |
|  ₹40.64 Lakh  [+₹1,92,325 · +4.97%]    |  | NEEDS YOU            (2)  | |
|  [Bridge: 23 Nov ₹38.71L -> Today ...] |  | • Amazon Pay bill  [Pay]  | |
|  [  Smooth Area-Line Chart          ]  |  | • 2 missing prices [Add]  | |
|  Rose most        | Fell most          |  +---------------------------+ |
|  (clean rows, no raw blue underlines)  |  +---------------------------+ |
|                                        |  | LIQUIDITY SNAPSHOT        | |
|                                        |  | Total after card bills    | |
|                                        |  | ₹16,93,607                | |
|                                        |  | • Banks (5)    ₹8,75,061  | |
|                                        |  | • Deposits/Wal ₹8,87,533  | |
|                                        |  | • Card dues    −₹68,987   | |
|                                        |  +---------------------------+ |
+-------------------------------------------------------------------------+
| [12 cols] NOVEMBER SO FAR            Day 30 of 30 · Manage budgets ->   |
|  [Spent ₹2,45,591] [Left ₹18,909] [Earned ₹1,78,165] [Saved -₹67,426]   |
|  [7 cols] Spending pace (area + pace)  | [5 cols] Closest to budget     |
|                                        |  (semantic color thresholds!)  |
+-------------------------------------------------------------------------+
| [5 cols] ACCOUNTS & CARDS  [All|B|C|W] | [7 cols] LATEST TRANSACTIONS   |
|  ▸ Banks                   ₹8,75,061   |  [All | Spending | Income] ->  |
|  ▸ Credit cards            −₹68,987    |  8–10 compact ledger rows with |
|  ▸ Deposits & Wallets      ₹8,87,533   |  real category pills & date    |
|  ▸ 2 low-balance accounts (collapsed)  |  grouping (matches left height)|
+-------------------------------------------------------------------------+
```

### Detailed Component Upgrades

#### A. Sticky Navigation & Compact Header
- Make the top nav bar `position: sticky; top: 0` inside a scroll-state container (`container-type: scroll-state`), transitioning smoothly to a subtle translucent surface (`backdrop-filter: blur(12px)`) + bottom hairline ONLY when `@container scroll-state(stuck: top)` is active (with safe fallback, zero scroll JS listeners).
- Implement the active nav pill underline/highlight using **CSS Anchor Positioning** so switching routes/tabs glides smoothly (respecting `prefers-reduced-motion`).
- Upgrade the dark-mode toggle to a **3-state System / Light / Dark** selector (not a binary lock-in) and sync across open tabs with a `storage` event listener.
- Keep the existing right-hand utility button (`aria-label` + native `popover` tooltip); if there is no privacy mask toggle yet, consider adding a clean amounts-masking toggle (`•••`) next to theme toggle.
- Move `1D 1W 1M 3M 1Y` OUT of the page header and INTO the **Net worth** card header right.

#### B. Band 1 — Net Worth (8 cols) + Stacked Right Rail (4 cols)
- **Net worth card:**
  - Timeframe segmented control (`1D 1W 1M 3M 1Y`) uses **roving `tabindex`** (single tab stop + ArrowLeft/ArrowRight navigation) and CSS Anchor Positioning for the active pill thumb.
  - Pair `₹40.64 Lakh` with a soft green delta badge `+₹1,92,325 (+4.97%)` and subtle `over 1 week` context.
  - Place the attribution bridge inside a calm `--bg-subtle` inset bar: clear start (`23 Nov · ₹38.71L`) and end (`Today · ₹40.64L`) labels flanking a clean 2-part stacked progress bar (`Market moves +₹41,312` emerald + `Money in & out +₹1,51,013` marine blue).
  - **Chart improvements:** Fix X-axis tick spacing so dates distribute proportionally across the time scale; add a subtle top-to-bottom area gradient fill beneath the line; use subtle dashed horizontal gridlines; include crisp hover crosshair + popover/floating tooltip.
  - **Rose most / Fell most:** Remove harsh default underlines from holding links (show clean hover color + subtle underline on hover/focus only). Separate the two columns with a subtle vertical divider (`1px solid var(--border-hairline)`). Put `%` deltas in compact tinted badges. Move `See investments →` to the card footer or header consistently across all cards.
- **Right Rail (Eliminates the 544px void!):**
  - **Card 1A — `Needs you`:** Add a compact item-count badge. Unify ALL action buttons inside this card to one consistent compact secondary pill style (`Pay`, `Add prices`) with subtle chevron or hover lift—no mixed outline vs tinted styles. When count is 0, render a slim single-row `"All caught up"` state.
  - **Card 1B — `Cash & credit` (Liquidity Snapshot):** Surfaces `Total after card bills` (`₹16,93,607`) above the fold with a 3-row breakdown (`Banks`, `Deposits & wallets`, `Credit card dues` + amber `"₹27,404 due today"` pill) and a thin stacked liquidity bar. Clicking a bucket filters/scrolls to `Accounts and cards`.

#### C. Band 2 — `November so far` (12 cols)
- Card header: `November so far` + `Day 30 of 30` subtle pill on left; `Manage budgets →` on right.
- **4-Column KPI Strip:** Use a clean 4-column grid with subtle vertical dividers (or `--bg-subtle` rounded metric tiles) so all 4 stats visually anchor the full card width. Style negative `Saved` with a restrained `--danger-soft` pill/accent and optional tooltip explaining top driver category.
- **Spending pace (7 cols):** Add subtle area shading under November's line, a highlighted ring marker on today's data point, and cleaner legend chips (`November`, `October`, `Budget pace`).
- **Closest to budget (5 cols):**
  - Introduce **semantic threshold bar colors**:
    - `< 80%`: `--accent` (teal-blue)
    - `80% – 94.9%`: `--warning` (warm amber)
    - `>= 95%` or over budget: `--danger` (muted terracotta/crimson)
  - Show a compact right-aligned remaining or `%` micro-tag (e.g., `₹85 left` / `99.9%`) so Education Loan, Family, and Shopping immediately communicate urgency.

#### D. Band 3 — `Accounts and cards` (5 cols) + `Latest transactions` (7 cols)
- **Accounts and cards (Grouped & Scannable):**
  - Header: `Accounts and cards` + `Manage →` + compact filter pills (`All`, `Banks`, `Cards`, `Wallets`).
  - Group rows using native `<details open>` elements animated cleanly via `interpolate-size: allow-keywords` / `::details-content` (preserves native keyboard support AND browser Find-in-page!).
  - Groups with right-aligned subtotals:
    1. **Banks** (`₹8,75,061`)
    2. **Credit cards** (`−₹68,987`) — show compact amber `Due today` / `Due 30 Nov` badge on cards with upcoming bills.
    3. **Deposits & wallets** (`₹8,87,533`)
    4. **Collapsed disclosure (`<details>`)** for zero / sub-₹100 dust accounts (e.g. `Kotak ₹47`, `Groww ₹0` → `"2 low-balance accounts · ₹47"`), keeping the card tight (`~520px` tall instead of `1060px`!).
  - Compact row height (`44px–48px`), clean `tabular-nums`, hover highlight.
- **Latest transactions (Balanced height, richer context):**
  - Header: `Latest transactions` + quick filter (`All`, `Spending`, `Income`) + `See all →`.
  - Display **8–10 recent transactions** (configurable or matched to natural card density) so the card naturally balances height with the grouped Accounts card—zero blank white void.
  - Replace cryptic unlabeled color dots with **readable tinted category pills** (e.g., `Salary`, `Food`, `Shopping`, `Gifts`) paired cleanly with date and account name.
  - Apply `content-visibility: auto` and `contain-intrinsic-size` on full list views (`/money`, `/investments`) to keep INP fast on large ledgers.

---

## 3. Chrome Modern Web Guidance 1.0 Checklist (Must-Haves)

Use the `modern-web-guidance` skill (`npx -y modern-web-guidance@latest search "<query>"`) before implementing each UI primitive. Specifically enforce these rules that AI models commonly get wrong:

1. **Top-Layer Modals & Popovers (Zero legacy scroll-lock hacks):**
   - Use native `<dialog>` (`showModal()`) for `+ Add transaction`, `Pay` credit card bill, and quick-edit sheets—gives native focus trap, `inert` background, `Esc` + Android back-gesture dismissal, and native overscroll containment (do NOT lock scroll via `html { overflow: hidden }`).
   - Use native `popover` + CSS Anchor Positioning for contextual menus, tooltips, and filter popovers.
   - Animate top-layer entry/exit in pure CSS with `@starting-style` and `transition-behavior: allow-discrete` (no `requestAnimationFrame` + `setTimeout` state machines).
2. **Keyboard Focus & Contrast:**
   - Move focus into newly opened dialogs/views and restore focus to the exact trigger element on close.
   - Use roving `tabindex` on segmented controls (`1D 1W 1M 3M 1Y`) and filter toolbars.
   - Ensure `:focus-visible` outlines have **>= 3:1 contrast** against adjacent surfaces in both light and dark modes.
3. **Reduced Motion (Done Right):**
   - Gate `scroll-behavior: smooth`, view transitions (`@view-transition`), scroll-driven animations, and sliding anchor transitions inside `@media (prefers-reduced-motion: no-preference)`.
   - NEVER use a blanket `* { transition-duration: 0.01ms !important }` reset (preserve subtle non-motion state transitions like color/opacity feedback).
4. **Forms (`+ Add transaction`, `Pay`, `Add prices`):**
   - Use CSS `:user-invalid` synced properly with `aria-invalid` (never flag untouched required fields prematurely on tab/blur).
   - Place format/helper hints **above** inputs (not below, where mobile keyboards/autofill cover them) linked via `aria-describedby`.
   - Style `:autofill` with a non-layout-shifting visual cue (`box-shadow: inset ...`), not border-color alone.
5. **Viewport & Mobile Safety:**
   - Use `dvh` / `svh` instead of `vh` for full-height drawers/sheets to prevent mobile toolbar CLS.
   - Use CSS Scroll Snap + `overscroll-behavior-x: none` for horizontal mobile tab/card scrolling instead of JS touchmove listeners.
6. **Security & Performance Hygiene:**
   - Maintain strict React escaping (or native `setHTML()` / lazy DOMPurify if any untrusted HTML is ever parsed, especially around SMS review) and keep CSP clean in `next.config.ts`.
   - Use `scheduler.yield()` if any client-side heavy table filtering/aggregation risks blocking the main thread (>50ms INP).

---

## 4. Phased Implementation Plan

- **Phase 1 — Foundation & Tokens:** Audit `styles/` & `DESIGN.md`; add `<meta name="color-scheme">`, `light-dark()` tokens, hairline elevation, `tabular-nums`, `font-size-adjust`, and 3-state theme toggle with cross-tab `storage` sync.
- **Phase 2 — Top Bar & Hero Row:** Sticky scroll-state navbar with Anchor Positioning active pill; compact page header; Net Worth card (internal `1D–1Y` control, refined attribution bridge, evenly scaled area-line chart, un-underlined mover rows); stacked Right Rail (`Needs you` unified buttons + new `Cash & credit` snapshot card).
- **Phase 3 — `November so far` Card:** Aligned 4-KPI strip, shaded Spending Pace chart with Today indicator, semantic color thresholds + remaining badges on `Closest to budget`.
- **Phase 4 — Ground Row & Native Overlays:** Grouped collapsible `<details>` `Accounts and cards` (with low-balance disclosure) + richer 8–10 row `Latest transactions` with category pills; migrate modal/tooltip overlays to native `<dialog>` / `popover` + `@starting-style`.
- **Phase 5 — Verify & Polish:** Run `npm test`, `npm run build`, `npx modern-web-guidance@latest legacy-scan .`, and inspect desktop + mobile + dark mode + `prefers-reduced-motion` + keyboard navigation in Chrome DevTools.
