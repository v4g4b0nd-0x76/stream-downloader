# Design System: Stream Save

## Register

Product. Stream Save is a compact operator surface: detect media, inspect a source,
pick quality, start a download, monitor the queue. The redesign direction is
**Signal desk**: graphite instrument panels, hairline structure, one amber signal
accent, and monospace data. It replaces the earlier teal/cyan gradient look.

## Color System

Dark-only surfaces. Neutrals are tinted toward the cool graphite hue; the signal
accent is warm amber so it reads as an active channel, not a brand wash. Hex values
are the shipped source of truth in `popup/popup.css`; OKLCH equivalents are listed
for design work.

| Token | Hex | OKLCH | Role |
|---|---|---|---|
| `--bg` | `#0d1116` | `oklch(17.6% 0.012 254.1)` | App canvas |
| `--surface` | `#121920` | `oklch(21.0% 0.017 248.7)` | Top bar, panels |
| `--surface-2` | `#18222b` | `oklch(24.7% 0.022 246.0)` | Inputs, raised rows |
| `--surface-3` | `#202c37` | `oklch(28.7% 0.026 246.5)` | Tracks, chips, toast |
| `--line` | `#25313c` | `oklch(30.7% 0.026 246.4)` | Hairline borders |
| `--line-strong` | `#344453` | `oklch(37.9% 0.033 247.0)` | Focused/raised borders |
| `--ink` | `#e9eff5` | `oklch(94.9% 0.010 247.9)` | Primary text |
| `--ink-2` | `#b7c5d2` | `oklch(81.7% 0.024 246.1)` | Secondary text |
| `--ink-3` | `#a6b8c8` | `oklch(77.4% 0.030 245.0)` | Meta, labels, quiet actions |
| `--signal` | `#f6b73c` | `oklch(81.8% 0.150 79.9)` | Primary action, active channel |
| `--signal-strong` | `#ffca63` | `oklch(86.7% 0.134 81.9)` | Primary hover |
| `--signal-ink` | `#191203` | `oklch(18.7% 0.031 86.9)` | Text on amber |
| `--ok` | `#4ade80` | `oklch(80.0% 0.182 151.7)` | Listening, done |
| `--warn` | `#f6b73c` | `oklch(81.8% 0.150 79.9)` | Missing tools, config warnings |
| `--danger` | `#ff9b9b` | `oklch(79.2% 0.120 20.1)` | Errors |
| `--focus` | `#ffd166` | `oklch(88.0% 0.135 86.1)` | Focus ring |

The accent appears on the primary scan action, active tab underline, active
download, progress fill, and status signal. Everything else stays graphite.

## Typography

- **UI family:** `--sans` = Avenir Next, Segoe UI, ui-sans-serif, system-ui, -apple-system.
- **Data family:** `--mono` = SF Mono, Cascadia Mono, Roboto Mono, ui-monospace.
- Monospace is reserved for endpoints, timestamps, job titles, numeric readouts,
  trace logs, and the footer note.
- Hierarchy is carried by weight and color more than size. The stream title is the
  largest element in the main view; field labels are micro-caps; job status is a
  tracked micro-label.

Type sizes are currently component-level literals, not tokens. Current values:
brand 13.5, brand subtitle 9, stream title 16, body 13, secondary 12, meta 11,
data 10–11, micro-label 9–10.

## Spacing

Base unit 4px. Used steps: 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 40. Spacing is
currently written per component rather than exposed as named tokens. The primary
rhythm is: 16px page gutters, 8px control gaps, 12px panel padding, 10px between
stream cards.

## Radius

| Token | Value | Use |
|---|---|---|
| `--radius-lg` | 10px | Stream cards |
| `--radius` | 7px | Buttons, icon buttons, inputs |
| `--radius-sm` | 4px | Selects, badges, tab count |
| — | 6px | Spotify cover art |
| — | 1–3px | Signal LEDs and the technical switch track |

No pill-shaped controls. Rounding is deliberately restrained.

## Depth and Edges

No elevation system. Depth comes from surface tints and 1px hairline borders.
There are no drop shadows, glows, or glass effects. The only motion shadow-like
effect is the animated signal pulse.

## Focus

`:focus-visible` is a 2px `--focus` outline with 2px offset. It is never removed
without replacement. Inputs, selects, buttons, and tabs all inherit it.

## Button System

- **Primary:** amber fill, dark text. Used for Scan page and Download.
- **Secondary:** transparent with `--line-strong` border. Used for Reload, Check
  connection, Test proxy IP, and empty-state Scan.
- **Quiet:** transparent, no border, `--ink-3` text. Used for Copy command,
  Reload once, and Copy install command.
- **Small:** 30px height for settings actions.
- **Download:** full-width amber action inside a stream card.
- **Tiny:** 24px outline button for Cancel in the queue.
- **Icon:** 30px square with hairline border for settings and close.
- **Listen toggle:** 34px outlined toggle with a square signal LED.

## Source Cards

- One card per detected source. HLS duplicates are consolidated before render, and a
  master playlist replaces earlier media-playlist cards.
- A source card may carry a 64px square cover image (Spotify). The cover uses a 6px
  radius, a 1px `--line` border, `object-fit: cover`, and no decorative overlay.
- Spotify cards relabel the Quality field to **Bitrate** and offer MP3, M4A, Opus, and
  FLAC. The primary action becomes **Download playlist / album / artist / track**.
- A **Size** row shows the exact `Content-Length` for direct files, or a labeled
  estimate from HLS bandwidth × duration / Spotify bitrate × duration. The row is
  hidden for non-downloadable sources.
- YouTube chapter rows use a 46px mono timestamp, a truncated title, and a 22px
  download icon. The list scrolls at 168px. Chapter actions are a quiet 24px
  **Download all** button plus one icon per row.
- The cover art is metadata artwork, not UI chrome. Do not apply the signal accent or
  gradient overlays to it.

## Motion

- Micro transitions: 140ms ease for color, border, and background.
- Panel entrance: 220ms, 4px rise and fade.
- Toast entrance: 180ms, 4px rise and fade.
- Listening pulse: 2.2s opacity loop.
- Scanning blink: 900ms opacity loop.
- Empty-state signal bars: 2.4s scaleY loop with staggered delays.
- `prefers-reduced-motion: reduce` collapses animation and transition durations.

## Anti-references

- No purple, indigo, blue-violet, or cyan gradients.
- No glassmorphism, backdrop blur, or neon glows.
- No pill-shaped buttons, badges, or inputs as a house style.
- No nested cards or uniform icon-heading-sentence feature tiles.
- No oversized soft drop shadows.
- No Inter/Roboto reflex typeface pairing.
- No emoji in interface copy.
- No decorative uppercase eyebrow above every heading; settings group headings are
  functional navigation labels only.

## Not Yet Tokenized

Type sizes, spacing steps, the 6px cover radius, and the 1–3px indicator/switch radii
are still component literals. They are documented here so a later pass can promote them
if the system grows. Colors, font stacks, the three primary radii, and focus are real
CSS custom properties consumed by the UI.
