# SkillPass Space — Design Kit v4

Canonical Minimalist White UI component and layout standard across **macOS, Windows, Linux, Tablet, Android, and iOS** (Light & Dark themes).

- **Stylesheet:** [`src/styles/design-kit.css`](../apps/commander-ui/src/styles/design-kit.css) (imported last in `src/main.tsx`)
- **React Primitives:** [`src/components/DesignKit.tsx`](../apps/commander-ui/src/components/DesignKit.tsx)
- **Icons & Disclosure:** `src/utils/appIcons.tsx`, `src/components/AdvancedDisclosure.tsx`

---

## 1. Design Tokens

| Category | Token | Value | Usage |
|---|---|---|---|
| Spacing | `--sp-space-1..6` | `4px, 8px, 12px, 16px, 20px, 24px` | Consistent paddings, margins, flex/grid gaps |
| Control Heights | `--sp-ctrl-h-xs` | `26px` | Compact card/row actions (`.btn-xs`) |
| | `--sp-ctrl-h-sm` | `32px` | Toolbar buttons & segmented tabs (`.btn-sm`, `.seg-group`) |
| | `--sp-ctrl-h` | `34px` | Default `input`, `select`, `.btn-primary` |
| | `--sp-ctrl-h-lg` | `38px` | Prominent hero inputs / wizard CTAs |
| Radii | `--sp-radius-sm / md / lg / pill` | `6px / 8px / 12px / 999px` | Never mix pill buttons next to square buttons in one toolbar |
| Accents | `--sp-accent-{blue,emerald,amber,violet,rose,sky,slate}` | `#2563eb`, `#10b981`, `#f59e0b`, `#7c3aed`, `#ef4444`, `#0ea5e9`, `#64748b` | Used in `3px` left accent stripes & Lucide icon badges |

---

## 2. The Universal `3px` Left Accent Card Rule

Every colored card in **ProjectPass**, **NotesPass**, **ClipPass**, **AgentPass**, **ModelPass**, **OrganigramPass**, **ContactsPass**, **QueuePass**, **AnonimPass**, and **SharePass** uses the exact same surface:

- Background: pure white `var(--panel)` (`#FFFFFF` light / `#141923` dark)
- Border: `1px solid var(--border)` hairline
- Accent stripe: **`border-left: 3px solid <accentColor>`**
- Never use full 4-sided colored borders, thick top borders, or heavy tinted gradients on standard cards.

---

## 3. Control Height, Font & Toolbar Wrapping Parity

- All `input`, `select`, and primary/secondary `button` elements inside forms and toolbars share `font-family: inherit`, `font-size: 13px`, `border-radius: 8px`, and exact height tokens (`34px` default, `32px` toolbar `.btn-sm` & `.seg-group`, `26px` compact `.btn-xs`).
- Never use monospace fonts on `<select>` dropdowns.
- Wrapped toolbars use `display: flex; flex-wrap: wrap; row-gap: 8px; column-gap: 8px;` (`.sp-toolbar-wrap`).
- Composers / quick-add bars maintain `margin-bottom: 14px` before boards or lists below them.

### Button State Matrix (`design-kit.css`)

| Variant | Default (Light / Dark) | Hover (`:hover:not(:disabled)`) | Active | Text |
|---|---|---|---|---|
| **Primary** (`.btn-primary`, `.btn-sm.primary`, `.btn-xs.primary`) | `#2563eb` / `#3b82f6` | `#1d4ed8` / `#2563eb` | `#1e40af` / `#1d4ed8` | `#ffffff` |
| **Secondary** (`.btn-secondary`, `.btn-sm`, `.btn-xs`, `.btn-inline`) | `var(--panel)` | `var(--panel-alt)` + tinted border | `#e2e8f0` / `#243044` | `var(--text)` |
| **Danger Solid** (`.btn-danger`) | `#dc2626` | `#b91c1c` | `#b91c1c` | `#ffffff` |
| **Danger Outline** (`.btn-sm.danger`, `.btn-xs.danger`) | `#fef2f2` / `rgba(239,68,68,.14)` | `#fee2e2` / `rgba(239,68,68,.24)` | — | `#b91c1c` / `#fca5a5` |
| **Warn Outline** (`.btn-sm.warn`, `.btn-xs.warn`) | `#fffbeb` / `rgba(245,158,11,.14)` | `#fef3c7` / `rgba(245,158,11,.24)` | — | `#b45309` / `#fcd34d` |

> Bare `.btn-sm:hover` and `.btn-xs:hover` rules MUST always exclude `:not(.primary):not(.danger):not(.warn)` so variant backgrounds are never overridden to white. All buttons share `:focus-visible` (`2px solid var(--brand)` offset `2px`) and `:disabled` (`opacity: 0.48`).

---

## 4. Overflow Containment & Graceful Truncation

- Every card container enforces `min-width: 0; max-width: 100%; overflow: hidden; box-sizing: border-box;` so no button, badge, or title can ever escape its box on narrow desktop (`960px`) or mobile (`360px`/`390px`) widths.
- Dynamic names, hostnames, paths, and emails use `<KitTruncate text={value} />` (`.sp-ellipsis`) which truncates cleanly with `...`, adds `title={value}` for full hover reveal, and highlights subtly on hover.
- Horizontally scrollable strips (such as FilePass's drives bar) use `.sp-scroll-fade-x` so overflowing items fade smoothly instead of looking hard-clipped.
- Automated Playwright check `scripts/verify-layout-geometry.py` asserts zero card-child right-edge overflow and zero wrapped-toolbar vertical collisions.

---

## 5. Icons, Toggles & Progressive Disclosure

- **Zero raw OS emojis** in production navigation, recipe cards, trigger badges, or primary buttons — use crisp Lucide icon badges (`.sp-kit-icon-badge` or `<AppIconBadge />`).
- **No floating bare checkboxes** in forms — wrap boolean options in `<KitOptionToggleCard />` (icon badge + title + concise description + `<MinimalToggleSwitch />`).
- **Beginner-first wizards:** Use `<KitWizardStepper />` for multi-step workflows (SignPass, AnonimPass, SharePass) and tuck technical parameters inside `<AdvancedDisclosure />` (`"Bővebben"`).

---

## 6. React Primitives (`src/components/DesignKit.tsx`)

```tsx
import {
  KitCard,
  KitTruncate,
  KitOptionToggleCard,
  KitCategoryFilterBar,
  KitWizardStepper,
  KitEmptyState,
} from "./DesignKit";

<KitCard accentColor="#10b981">
  <KitTruncate text={device.custom_name} as="strong" />
</KitCard>
```
