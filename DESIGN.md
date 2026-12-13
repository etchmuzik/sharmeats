# Sharm Eats — Design System

Source of truth for the customer/driver apps is `apps/customer/src/theme.ts`
(mirrored in the driver app). The Next.js dashboards + landing use Tailwind with
the same brand colors. This file documents the system; when you change a token,
change it in `theme.ts` (apps) or `tailwind.config` (web) too.

## Source of truth

Active, 13 December 2026. `PRODUCT.md` defines the audiences. The admin and merchant dashboards ship independently as Next.js apps. The driver and restaurant apps use Expo. The mobile apps share the artwork in `packages/mobile-icons`. Each app bundles the artwork it uses. Customer controls use `GlassSurface`, `TabBar`, and `PrimaryButton` in `apps/customer/src/components`.

## Brand

Warm paper, forest green and the coral Sharm Eats wordmark connect all six surfaces. Use the existing wordmark and local photography where there is space to introduce the workspace.

## Product goals

Customers can browse as guests, compare food, set a precise delivery handoff, review every charge and check an order without losing their basket.

Help dispatchers match orders with reachable drivers, couriers act on the next pickup, and kitchen staff identify the next order to prepare. A useful screen makes the next action clear even when there is only one order.

## Personas and jobs

Dispatchers coordinate orders and drivers at a desk or on a phone. Merchants manage the queue alongside menu, staff and finance work. Kitchen staff use the restaurant app during service. Drivers work outdoors, often one-handed.

## Information architecture

The customer bar keeps Home, Browse, Cart, Orders and Profile together. Cart stays in the middle. Profile opens Saved and Rewards. Mirror order and selection for Arabic. The lock-screen preview opens Orders, where customers can select their active order for the latest details.

Admin opens to dispatch. Secondary destinations are grouped by operations, catalogue and money. Merchant and restaurant tools lead with orders. The driver's shift state and current delivery take priority over earnings and account settings.

## Design principles

Show operational status where a person can act on it. Give queued work more visual weight than summary counts. Keep destructive actions distinct from the action that advances an order.

## Visual language

Use the color and typography scales below. Brand photography belongs at entry points. Keep working screens focused on order tickets, drivers and real statuses.

## Color

Light customer screens use paper `#F8F5EB`, forest ink `#1D3327` and navigation `#244434`. Secondary copy uses `#465A49`. The primary button uses `#28513B` with a near-white label. Dark mode uses a `#101D17` canvas and `#1D3025` cards. The named light and dark tables in each app govern working surfaces.

Coral belongs to the brand mark and selected editorial accents. Retain the established green, red, amber and blue status meanings alongside labels on delivery, kitchen and dispatch screens.

## Typography

Use Instrument Serif for editorial headings. The apps load the bundled typeface and use system fallbacks for Arabic or unsupported scripts. Keep operational labels, EGP prices and dense text in a readable sans serif. Use the original two-colour wordmark artwork.

- Scale (`font.sizes`, in pt): xs `12`, base `15`, lg `16`, xl `17`, 2xl `18`,
  up through display 9xl `34` / 10xl `40` / 11xl `48`. Steps are fine-grained — when
  building hierarchy pick steps ≥1.25 apart (e.g. body `15` → heading `22`/`28`),
  don't stack adjacent sizes.
- Weights: `regular 400` body, `semibold 600`/`bold 700` labels+headings,
  `extrabold 800`/`black 900` for screen titles and prices. Hierarchy comes from
  weight × scale contrast, not color alone.
- Arabic: render Eastern-Arabic numerals where culturally expected (prices in
  Arabic-locale contexts, addresses); keep Latin numerals in EN.

## Spacing & Radius

- `spacing` (pt): xs 4, sm 8, md 12, lg 16, xl 20, xxl 24, xxxl 32, huge 48.
  Vary it for rhythm — screen padding `xl`/`xxl`, tight chip gaps `sm`.
- `radius` (pt): sm 8, md 12, lg 14, xl 16, xxl 18, xxxl 24, pill 999. Cards/
  sheets lean `xl`–`xxxl` (soft, friendly); chips/pills use `pill`.

## Elevation

Three shadow tiers in `theme.ts`, all low-opacity (soft, daylight, not heavy):
- `shadow.soft` — list items, subtle lift (opacity .05, r8).
- `shadow.card` — featured cards, sheets (opacity .10, r16).
- `shadow.accentGlow` — forest shadow for the primary CTA / hero only (opacity .30).
  Use sparingly; it's a spotlight, not a default.

## Components

### Customer iOS controls

- Use one native glass surface for the navigation bar and one for each floating action. Use a forest tint for ordering buttons, theme-aware navigation controls and a dark tint over photos. Keep food cards, prices, instructions, consent and error messages on legible solid surfaces.
- Show all five realistic icons with labels at rest. On iOS, the bar narrows to icons while browsing down a feed. Scrolling back up or changing screens restores the labels. Keep Cart and its count reachable in either state. Never collapse on Cart.
- Browse gives the search field room when focused. Cancel dismisses the keyboard and preserves the query. Clear removes the query. When typing on a menu, item or checkout screen, move the action into the scrolling content.
- Reserve space based on the measured navigation, active-order banner and action heights. Check the last list item at large type and in Arabic.

- `PrimaryButton` (forest, pill, optional accentGlow), `BackButton` (sand circle,
  uses `useGoBack` guard), `FlagBadge` (dietary: Halal/Tourist-safe/etc.),
  `QuantityStepper`, `ModifierGroup`, `AllergyChipRow`.
- **MV / no-ViewModels** (per repo CLAUDE.md): screens are pure SwiftUI-style
  state expressions in React; logic lives in `src/data` repositories + zustand
  stores (`src/store`). Keep components small and focused.
- RTL: only the Arabic screen wrappers set `dir="rtl"`; layout must mirror, not
  just translate.

## Motion

- Use short ease-out motion. Prefer transforms and opacity. The iOS bar and expanding search can resize their own bounds on the UI thread so touch targets track visible controls. Keep page content stable throughout a drag.
- Haptics are part of the motion language: `selection`/`tap`/`success` from
  `src/haptics` fire on meaningful interactions (add to cart, place order, pin
  set). Keep them purposeful.

## Absolute bans (from impeccable shared laws)

No side-stripe borders, no gradient text, no decorative glassmorphism, no
hero-metric template, no identical-card-grid monotony, no modal-as-first-thought,
no em dashes in copy.

## Accessibility

Keep navigation labels visible with VoiceOver, Reduce Motion, enlarged type or a horizontally scrolling tab bar. Respect Reduce Transparency and Increase Contrast with solid controls. Maintain 44-point iOS touch targets. The moving selection is decorative and has no separate accessibility element.

Pair icons and status colors with text. Preserve keyboard focus in web navigation and dialogs, visible control labels, touch-sized mobile actions and typed status announcements. Keep Arabic controls and long labels legible.

## Responsive behavior

At narrow widths, place dispatch orders and the driver roster in reading order. Use expandable navigation for admin sections. On phones, allow forms and cards to grow vertically with translated copy.

## Interaction states

Keep the queue, elapsed times and driver availability tied to server data. Distinguish a verified empty queue from loading or interrupted updates. Keep retry controls available where requests can fail.

## Content voice

Use short operational verbs and the terminology staff encounter during service. Only describe a connection as live after the subscription succeeds.

## Implementation constraints

Keep authentication, permissions, dispatch and payment operations on their existing paths. Treat role-sensitive screens as working surfaces during review. Use local fixtures for visual checks and review both desktop and phone layouts.

## Open questions

- [ ] What ticket density works best on the tablets used during service? Kitchen operators can confirm during field review.
