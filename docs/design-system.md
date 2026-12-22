# Design system: "Studio"

The spool is the interface. Real 3D spools stand on neutral grey, like objects in a light booth,
wound with the color you own and as full as the spool really is. Everything around them is grey,
ink and white, so filament is the only color on the screen.

This page is for anyone who changes a screen: what there is, when to use it, and the rules that keep
every screen looking like one app. The code is in `src/app/globals.css` (tokens and classes),
`src/components/ui`, `src/components/spools`, `src/components/motion` and `src/components/studio`.

## 1. Rules

1. **Filament is the only color.** No accent color, no green ticks, no blue links, no tinted boxes.
   The one other color is `--hot` (orange-red): heat, or something that is about to go wrong. Never
   a button, a link, an active tab or a decoration.
2. **Content stands on the ground.** Sections are set apart by space, rows by hairlines. A panel
   (`Card`) is for a form that is one of several on a page, or something that has to stand apart. If
   nothing is lost without the panel, leave it out. Never a panel in a panel.
3. **One huge thing per screen**: one number, or one spool. Everything else is quiet.
4. **A color never comes alone.** Every swatch and every 3D spool has its color name and its hex
   next to it. A screen can't be trusted with a color, a hex can.
5. **Flat.** No gradients, glass, glow, colored edges, or shadows on the page. The only shadow is
   the soft one under a sheet, a popover or a bar that floats.
6. **Never invent a figure.** What isn't known is a "—" or a plain sentence ("Not reported yet"),
   never a guess. An estimate says so.
7. **Third-party filament is first-class**: no hex, no line, three colors, a 40-character name, no
   RFID tag. Every layout has to hold with those.

## 2. Grounds and colors

| Token (Tailwind name) | What it is |
| --- | --- |
| `--canvas` (`canvas`) | the page |
| `--surface` (`surface`) | a quiet panel, the top of a shelf board |
| `--raised` (`raised`) | white: controls, sheets, the tab bar, a board's front edge |
| `--ink` / `--on-ink` | primary buttons, the chosen filter, toasts |
| `--fg`, `--fg-2`, `--fg-muted` | text: titles and figures, body, the least important line |
| `--line`, `--line-strong` | hairlines; edges that carry meaning (fields, check boxes) |
| `--hot`, `--hot-soft`, `--hot-line` | trouble: text, its tint, its edge |

Light and dark follow the system. Every pair above meets WCAG AA on every ground it is used on, so use
the tokens and never a color of your own.

Three variables follow the ground an element stands on, so nothing has to know its parent: `--here`
(the color underneath), `--control` (the fill of a secondary button or chip) and `--well` (an inset
block). `.surface`, `.surface-raised`, sheets and popovers set them.

## 3. Type

Mona Sans, one variable font. Numbers and hexes are in the normal face; `.code` is only for text to be
typed or copied exactly (a command, a token, YAML).

| Class | Use |
| --- | --- |
| `.figure` / `<Figure>` | the one huge number, wide and tight |
| `.page-title` | the page's `h1`, exactly one visible per page (`PageHeader` draws it) |
| `.headline` | a big line that isn't the title: a print's name, an empty state |
| `.section-title` | a section's `h2` (`Section` draws it) |
| `.row-title`, `.row-sub` | a row's two lines |
| `.caption`, `.muted` | a note; the quietest text |
| `.label` | a form label |

Nothing under 12 px (the tab bar, its badge, the keyboard hints and the numbers on a label sheet are
11). No capitals for effect, no `tabular-nums` (its zero is slashed and reads like a code). Long names
wrap; they are only cut where the full name is one tap away, and a hex never is.

## 4. A page

The shell draws the top bar, the back link, the tab bar and the sidebar. A page draws none of them.

```tsx
export default function ThingsPage() {
  return (
    <>
      <PageHeader title="Things" description="One sentence, if it helps." actions={<Button>Add</Button>} />
      <Suspense fallback={<PageSkeleton />}><Things /></Suspense>
    </>
  );
}
```

`Things` checks the session, reads the data and returns its sections in a `flex flex-col gap-9`.

- `gap-9` between sections, `gap-6` inside one that has parts.
- `-mx-gutter px-gutter`: from edge to edge of the page, for something that scrolls sideways or is a shelf.
- `wide`: on desktop, breaks out of the reading width up to 100rem. For a rack or a table, not for text.
- Text, forms and settings stay readable: `max-w-2xl` or a two-column grid on desktop.
- Phone first. Test at 390 px, 1280 px, with 200 % text and with the long sample names.

## 5. Building blocks

| You need | Use |
| --- | --- |
| A part of a page | `<Section title count action description>` in `ui/section`, with `<MoreLink>` for "All spools ›" |
| A list | `<Rows>` and `<Row leading title sub hot value valueSub href action>` in `ui/rows`; for a custom row the classes `.row`, `.row-main`, `.row-title`, `.row-sub`, `.row-value`, `.row-chevron` |
| A list that changes while it is looked at | `<Rows glide>`, or `GlideList` (section 8) |
| Spools as objects | `<Rack>` (rows of them) or `<Shelf>` (one board, scrolls sideways) with `<SpoolStand>` in `spools/stand` |
| A color | `Swatch` (disc, name and hex), `SwatchDisc` (disc alone, when the name and hex stand right next to it), `SwatchHex` (dot and hex under a name) |
| How much is left | `RemainingGauge` with `tint={hexes}`: the bar is the filament, only the number turns hot |
| How far a print is | `PrintBar percent hex warnAt` in `spools/print-bar` |
| Two to four equal choices | `<Tiles>` with `<Tile icon>` or `<TileLink icon>` |
| Two to five modes of one thing | `SegmentedControl` |
| On or off, at once | `Switch`; a check box when it is saved with a form |
| Filters | `.chip-row` with `.chip` (`FilterChips`) |
| A table on desktop | `Table`, `THead`, `TRow`, `TH`, `TCell` in `ui/data-table` (`.data-table`), straight on the page |
| Facts about one thing | `KeyValueList` in `ui/key-value` (`.kv-*`) |
| A state | `StatusPill` for a spool's status (a small mark and the word), `Pill tone` for anything else (a word on grey), `hot` only for trouble |
| A form | `Field`, `Input`, `Select`, `QuantityStepper`, `Combobox`, `ProductPicker`, `FormMessage` |
| A decision or a form over the page | `Sheet` (pull down to close; a dialog on desktop) |
| It worked | `useToast()`; it didn't: `FormMessage` or `.notice-error` where it went wrong |
| Something that can't be undone | `ConfirmButton` (tap again) |
| Nothing there | `EmptyState`: what belongs here and the one button that starts it |

**Buttons.** One primary (ink) per screen or sheet; the rest are secondary (white pills on the grey
ground, grey on white) or ghost. In a row of buttons the labels never wrap: shorten them, or stack.
A link in text is underlined. A row that leads somewhere is a link with a chevron.

**Rows.** The link is one element (`.row-main`); an action of its own stands beside it, never inside.

**Swatch.** Solid fill on a neutral ring, never blurred, tinted, cut or covered. Several colors are
hard-edged parts in the product's order. No hex: the hatched disc and "No hex".

Styles only one part of the app needs go in `src/app/styles/<area>.css`, inside `@layer components`,
with class names that start with the area's name.

## 6. Spools in 3D

`<StudioView scene={…} />` shows a scene in 3D: a spool, a print, an AMS unit or a carton. It is
server-safe, needs no hooks, and always works: the server sends a drawing with the same camera, and the
3D picture fades in over it where there is WebGL. Off the screen it costs nothing.

```tsx
<StudioView scene={spoolScene(spool)} className="h-32" />                              // stands still
<StudioView scene={spoolScene(spool, { zoom: 3.6 })} turn="drag" className="h-72" />    // a finger turns it
<StudioView
  scene={{ kind: "print", hexes, fill: 0.41, pct: 0.62, run: 1, send: 1 }}
  opening={{ kind: "print", hexes, fill: 0.41, pct: 0.02, run: 0, send: 0 }}
  openingMs={1700}
  className="h-[22rem]"
/>
```

- `spoolScene(p, pose)` in `components/pictures/specs` turns a product or spool into a scene, with the
  right colors, finish and fill. The scene types and their poses are in `components/studio/scene.ts`.
- The size comes from the box (`className`), the scale from its height. The box may be wider.
- A new scene glides there from what is shown (700 ms for a spool, or `ms`). So pass new
  figures and nothing else; key it by the thing it shows (a serial, a slot), never by its figures.
- `opening` is where it comes from when it is first seen: at most one per screen.
- `turn`: `"rack"` and `"row"` turn with the scroll, `"drag"` with a finger.
- It is `aria-hidden`. What it shows has to be there in words too.
- At most one scene that moves by itself (a running print) at a time on a phone, two on desktop.

Settings › General has a switch for each device, "3D spools on this device"
(`localStorage["spoolroom.3d"]` = `"off"`). `"force"` shows 3D in an automated browser, where it is off.

## 7. Pictures

A photo someone took of their own spool comes first, everywhere (on Printers it is in the slot's
sheet, because an AMS unit is one drawing). An official store picture of a
filament shows only large, on the spool's and the product's page; in lists the 3D spool says more: it has
the real hex and the real fill. Hotends, plates and the like keep their official pictures.
`ItemPicture` and `ProductThumb` decide this.

## 8. Motion

Motion says where something came from and where it went. One curve, four lengths, the same in CSS
(`--ease-out`, `--dur-*`) and in JS (`motion/easing`):

| | |
| --- | --- |
| 120 ms | a press |
| 240 ms | something small: a color, a note, a row that arrives |
| 420 ms | a layout, a sheet, a list that rearranges itself |
| 700 ms | the huge number, a spool that winds |

- **Numbers roll**: `<Figure>` and `<RollingNumber>` roll their digits when the value changes.
- **Lists glide**: `GlideList`, `<Rows glide>`, `Rack` and `Shelf` move an item to its new place. Give
  every child a stable key. With `lift` only the parts marked `data-glide="move"` travel.
- **Things arrive**: `.rise` with `style={{ "--i": 0 }}` … 5, 35 ms apart, six steps at most.
- **Things fold away**: `.fold` with `data-open="false"`.
- One opening per screen, under 1.8 s, and everything can be read and tapped from the first moment.
- Live screens refresh every few seconds. A refresh with the same figures moves nothing: no entrance
  plays twice, no scene starts over.
- Everything can be interrupted: a second tap carries on from where things are.
- `prefers-reduced-motion` ends all of it at once. The shared pieces do that by themselves; check it in
  whatever you write in JS (`prefersReducedMotion()`).
- Move `transform`, `translate`, `scale` and `opacity`; never width, height, top or a filter in a loop.

## 9. Words

Plain, short, sentence case, the words a person would use at the printer. A button says what happens
("Weigh", "Save weigh-in"), a title what it is. No exclamation marks, slogans or emoji. Units with a
space ("412 g", "1 h 24 min", "29 °C"), percent as in "62 %" next to a big figure and "62%" in a line
(`formatPercent`). Times as "Ready 6:40 PM" (`formatReady`), dates as "Dec 12, 2026" (`formatDate`),
weights, money and dates always through `src/lib/format.ts`.

## 10. States

Every screen needs all of these, and they get the same care as the full one: loading (a skeleton in the
shape of what comes), empty, one item, hundreds, an error where it happened, no signal (what is known
and what waits to sync), a household member instead of the owner, no hex, very long names, more than two
colors, reduced motion, no 3D.

## 11. Accessibility

- Targets are 44 px on phones; from 64rem up they can be smaller. Fields have 16 px text on phones, so
  an iPhone doesn't zoom in.
- Text 4.5:1, meaningful edges 3:1, in light and dark. Nothing is said by color alone.
- One `h1`, sections named by their heading, lists are lists, tables are tables.
- Focus is always visible, goes into a sheet and back to what opened it.
- What moves or changes by itself doesn't talk: no live region for a percent.
- 200 % text on a phone never scrolls the page sideways.
- `e2e/a11y.spec.ts` runs axe on every screen, phone and desktop, light and dark.

## 12. Look at it

`pnpm preview` starts the app on port 3160 with a furnished sample household: 38 spools, two printers in
the middle of a print, orders, drying, a queue, a year of prints. It has its own temporary database and
a stand-in for Bambu Cloud, so nothing real is touched. How to sign in is in
[Development](development.md#the-preview-household). `node test/preview/printer.mjs p1s pause` (or
`run 80`, `idle`, `finish`, `fail`, `reset`) changes what a printer reports.

Look at every change on a phone and on desktop, in light and dark, and once with reduced motion.
