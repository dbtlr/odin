# Odin chat UI design

> **Draft.** This contract is still being designed and does not bind any work yet. Do not build against it.

This is the design contract for the Odin web app. Read it before you design, build, or review any part of the UI. It uses the terms in [the glossary](../../docs/glossary.md).

The contract covers the inside of one Thread (its header, its transcript, and its composer) and home on a phone. Parts of the app that this document does not describe have no settled design yet. Design them before you build them, and add them here.

## The Agent's identity

The Agent's name, its avatar, and its identity color are configuration, not design. A fork of Odin changes them without touching a component. The UI never hard-codes them:

- Copy uses the Agent's configured name. In this document, `{name}` stands for it.
- The avatar is a slot that shows the configured image.
- The `agent` color token takes the configured identity color.

The examples in this document show an Agent named Odin.

## Character

The Agent writes, and the owner speaks briefly. The Agent's replies are unboxed serif prose at reading size, like a note from a chief of staff. The owner's messages are short pills on the right. Anything that asks the owner for something sits in a tinted slip inset into the column, led by a glyph that names its kind, and folds to a quiet line once answered. One identity hue marks everything that is the Agent's.

Keep these properties when you change the design:

- **No bordered panels.** Surfaces are set apart by tint, corner radius, and soft depth, never by hairline borders. Controls are the exception: an outlined control has a visible edge.
- **Messaging-sized type.** Body text is 15px or larger, and the Agent's prose is 18px or larger.
- **Color means identity, not status.** The `agent` color marks the Agent. State reads through a glyph's shape and a plain sentence, never through color alone. The halo is the one exception in form, not in rule: its presence marks a live Run, and its hue only names the Agent.
- **Buttons name the action.** A slip's buttons say what happens, such as "Restart it" and "Not now", not "OK" and "Cancel".

## Tokens

The app styles everything through the tokens below. They are Tailwind v4 theme variables, declared in the global stylesheet's `@theme` block, so each one is both a CSS custom property and a utility class (`--color-slip` gives `bg-slip`). Components use tokens only, never raw values. A theme changes token values, never component styles.

### Color

Color tokens name a role, not a hue. The current values are a provisional light theme: replace them freely, but keep the contrast each role requires.

| Token                   | Role                                                                                                                                                                                | Contrast it must keep                                          | Current value  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------- |
| `--color-ground`        | The backdrop around the reading column on wide screens.                                                                                                                             | None                                                           | `#ECE5E9`      |
| `--color-column`        | The reading column, and the whole screen on a phone.                                                                                                                                | `ink` 4.5:1 or more, and `ink-muted` 4.5:1 or more             | `#FDFAF9`      |
| `--color-slip`          | A slip that waits for the owner, and home's \"Needs you\" group. It is the strongest tint in the column.                                                                            | `ink`, `ink-muted` 4.5:1; `edge-control`, `focus` 3:1          | `#EFE5EC`      |
| `--color-media`         | Media panels: a chart or a file row. Quieter than `slip`.                                                                                                                           | `ink`, `ink-muted` 4.5:1; `edge-control`, `chart` 3:1          | `#F5EEF2`      |
| `--color-fold`          | A folded slip. Quieter than `slip`.                                                                                                                                                 | `ink`, `ink-muted` 4.5:1; `edge-control` 3:1                   | `#F3ECF0`      |
| `--color-composer`      | The composer capsule.                                                                                                                                                               | `ink`, `ink-muted` 4.5:1; `edge-control`, `action` 3:1         | `#F3ECF0`      |
| `--color-raised`        | Outlined buttons, text fields, a file's icon tile, and an identifier chip on a slip.                                                                                                | `ink`, `ink-muted` 4.5:1; `edge-control` 3:1                   | `#FFFFFF`      |
| `--color-code`          | An identifier chip in prose.                                                                                                                                                        | `ink` 4.5:1                                                    | `#EFE7EC`      |
| `--color-ink`           | Text, and the outcome glyph in an idle status line.                                                                                                                                 | See each surface                                               | `#1D1A26`      |
| `--color-ink-muted`     | Secondary text and icons: meta, captions, notes, and placeholders.                                                                                                                  | See each surface                                               | `#5E5766`      |
| `--color-agent`         | The Agent's identity: list bullets, the quote mark, the streaming caret, the thinking and replying glyphs in the status line, and the avatar's backing when no image is configured. | 3:1 on `column`                                                | `#3B32C4`      |
| `--color-on-agent`      | A glyph or initial drawn on `agent`.                                                                                                                                                | 4.5:1 on `agent`                                               | `#FFFFFF`      |
| `--color-action`        | Primary buttons, the send and Stop buttons, links, and text actions.                                                                                                                | 4.5:1 on every surface it sits on                              | `#3B32C4`      |
| `--color-on-action`     | Text and icons on `action`.                                                                                                                                                         | 4.5:1 on `action`                                              | `#FFFFFF`      |
| `--color-focus`         | The keyboard focus ring.                                                                                                                                                            | 3:1 on every surface                                           | `#3B32C4`      |
| `--color-chart`         | A chart's data line and its fill.                                                                                                                                                   | 3:1 on `media`                                                 | `#3B32C4`      |
| `--color-owner-pill`    | The owner's messages.                                                                                                                                                               | None                                                           | `#E8E5FA`      |
| `--color-on-owner-pill` | Text in the owner's messages.                                                                                                                                                       | 4.5:1 on `owner-pill`                                          | `#2A2380`      |
| `--color-lamp`          | The disc behind a slip kind's glyph: on a waiting slip, and in the status line and byline while the Agent waits.                                                                    | 3:1 on `slip` and on `column`                                  | `#1D1A26`      |
| `--color-on-lamp`       | The glyph on the lamp.                                                                                                                                                              | 3:1 on `lamp`                                                  | `#FFFFFF`      |
| `--color-count`         | The disc behind a count of Threads that need the owner.                                                                                                                             | 3:1 on `fold`                                                  | `#1D1A26`      |
| `--color-on-count`      | The number on the count disc.                                                                                                                                                       | 4.5:1 on `count`                                               | `#FFFFFF`      |
| `--color-edge-control`  | The edge of an outlined button, a text field, and the attach button.                                                                                                                | 3:1 on every surface it sits on                                | `#776F7F`      |
| `--color-control-off`   | A disabled button's fill.                                                                                                                                                           | `ink-muted` 4.5:1                                              | `#E6DEE3`      |
| `--color-shadow`        | The base color that shadows mix from.                                                                                                                                               | None                                                           | `#1D1A26`      |
| `--color-halo`          | The soft glow behind the header avatar while a Run is live. It is derived from `agent`, so a theme sets it through `agent`.                                                         | None: it is decorative and always comes with a glyph and words | `agent` at 42% |
| `--color-sheet-glow`    | The tint of the reading sheet's large shadow at desktop width.                                                                                                                      | None                                                           | `#3B32C4`      |

Some roles share a value today: `agent`, `action`, `focus`, `chart`, and `sheet-glow`, and also `fold` and `composer`. They are separate roles so that a theme can change one without the others.

The step in tint from `column` to `slip` must be clearly larger than the step from `column` to `media` or `fold`, so that a slip waiting for the owner is the most prominent surface in the column.

An image the owner attaches, such as a screenshot of another tool, keeps its own colors. Tokens never restyle it.

### Type

| Token               | Size   | Use                                                                                    |
| ------------------- | ------ | -------------------------------------------------------------------------------------- |
| `--text-xs`         | 12px   | Chart labels and axes.                                                                 |
| `--text-sm`         | 13.5px | Meta text, captions, notes, a slip's heading line, field labels, and identifier chips. |
| `--text-base`       | 15px   | UI text: the owner's messages, buttons, a slip's detail, folds, and the composer.      |
| `--text-lg`         | 17px   | A slip's question or request, and a Thread's label in a home row (weight 500).         |
| `--text-xl`         | 18px   | The Agent's prose on a phone, and home's group headings in `--font-prose`.             |
| `--text-prose-wide` | 18.5px | The Agent's prose and quotations at desktop width.                                     |
| `--text-title`      | 20px   | The Thread title on a phone.                                                           |
| `--text-title-wide` | 24px   | The Thread title at desktop width.                                                     |

| Token          | Family                                   | Use                                                   |
| -------------- | ---------------------------------------- | ----------------------------------------------------- |
| `--font-prose` | Newsreader, a variable serif with italic | The Agent's prose, quotations, and the Thread title.  |
| `--font-ui`    | Geist                                    | Everything else that is text.                         |
| `--font-mono`  | Geist Mono                               | Identifiers, code, and file names only. Never labels. |

The Agent's prose sets at a line height of 1.62. UI text sets at 1.45 to 1.5. Headings in slips weigh 600. The app ships its fonts; it never falls back to system fonts by design.

### Radius

| Token           | Value  | Use                                                            |
| --------------- | ------ | -------------------------------------------------------------- |
| `--radius-sm`   | 12px   | Text fields, a file's icon tile, and identifier chips.         |
| `--radius-md`   | 20px   | Media panels, the owner's messages, and attached images.       |
| `--radius-lg`   | 24px   | Slips.                                                         |
| `--radius-xl`   | 30px   | The composer, and the reading column's sheet at desktop width. |
| `--radius-pill` | 9999px | Buttons, folds, the lamp, and other round controls.            |

## Layout

On a phone, the Thread fills the screen with 22px side margins. At desktop width, the Thread sits in a centered sheet 740px wide on the `ground` backdrop, with a 600px reading column, about 72 characters of prose a line. Every block inset in the transcript (a slip, a media panel, a link preview) spans the full reading column, so the column has one right edge.

The transcript stacks its entries with a 30px gap on a phone and 34px at desktop width. Within an entry, parts stack 18px apart.

Every control has a hit area of at least 44px by 44px. A quiet control, such as a fold, keeps its look and grows its hit area through padding.

## The Thread

### Header

The Agent's avatar sits centered at the top, 36px across. Under it, the Thread's title is centered in `--font-prose` at weight 600. It wraps when long and is clamped to three lines with an ellipsis; the full first message stays visible as the first message below. Under the title, the status line shows the Agent's state on one line of fixed height, so the header never shifts when the state changes. See [The Agent's avatar and status](#the-agents-avatar-and-status).

### The owner's messages

An owner message is a pill on the right, at most 84% of the column's width on a phone and 70% at desktop width. Its text is `--text-base` Geist on `owner-pill`. An attached image sits above the pill, right-aligned, 232px wide on a phone and 300px at desktop width, with `--radius-md` corners and a soft shadow.

### The Agent's avatar and status

The avatar is a slot for the configured image. It is round, 36px in the Thread header and 22px in each reply's byline. When no image is configured, it shows the Agent's initial in `on-agent` on `agent`.

The image and its edge never change with state: nothing is drawn on or around the image. The Agent's state lives in the status line under the title, as a small leading glyph and a phrase, and in the byline as the same glyph and a fixed word while the Agent thinks or waits.

| State    | When                                               | Header status line                                                                                                                                                                                                                                              | Byline                                         | Halo     |
| -------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------- |
| Idle     | No Run is running and nothing waits for the owner. | After a finished reply: "Last reply at 07:14" at weight 400, with no glyph. After a Run that ended without a reply: its outcome glyph and "Last reply failed at 11:31", "Last reply cut off at 11:39" or "Last reply stopped at 11:42", in `ink` at weight 500. | The "Replied in" fold.                         | None     |
| Thinking | A Run has started and no text has streamed yet.    | A rising trail of three `agent` dots, small to large (4, 5 and 6.5px), and a `thinking` phrase.                                                                                                                                                                 | The trail and "Thinking".                      | Breathes |
| Replying | Text is streaming.                                 | Three equal `agent` dots on a baseline, and a `replying` phrase.                                                                                                                                                                                                | The name only: the caret marks the live reply. | Breathes |
| Waiting  | A slip waits for the owner.                        | An 18px `lamp` disc with the slip kind's 12px glyph, and a phrase for that kind, in `ink`.                                                                                                                                                                      | The lamp and "Waiting for you".                | None     |

The halo shows only behind the 36px header avatar, never in the byline. The thinking and replying glyphs differ in shape, so the two states stay distinct with motion stopped.

#### Status phrases

The header's phrase is picked at random from a configured list for the current state: `thinking`, `replying`, and `waiting.approval`, `waiting.question` or `waiting.secret`. Each waiting list falls back to a general `waiting` list, so the phrase can name what the Agent needs and match the lamp's glyph. The UI never truncates a phrase: a phrase is at most 34 characters, and a longer configured phrase is dropped with a warning when the configuration loads. The byline's words are fixed.

### The Agent's replies

A reply starts with a byline: the Agent's avatar at 22px and its name. For a finished reply, the byline continues with a "Replied in 14s" fold, which opens the reply's details. The reply's text follows, unboxed, in `--font-prose`.

- **Lists** use a 6px `agent` dot as the bullet.
- **Identifiers** sit in a chip: `--font-mono` at `--text-sm` on `code`, or on `raised` inside a slip or an opened fold. A chip wraps at any character, so a long identifier never overflows.
- **Emphasis** uses weight 600.

A reply that is still streaming ends with a block caret in `agent`. The caret blinks, and it stops blinking when the user prefers reduced motion.

### Media

Media is set as in an article, within the Agent's reply.

- **An image or chart** sits on a `media` panel with `--radius-md` corners, with its caption under it in `--text-sm` `ink-muted`.
- **A file** is a `media` row: a 42px icon tile on `raised` with an `ink-muted` glyph, the file name in `--font-mono` (it wraps when long), its kind and size in `ink-muted`, and an outlined "Open" button.
- **A link** is a pull quote: a large `agent` quote mark, the excerpt in italic `--font-prose`, then the linked title in `action` with an underline, then its source in `ink-muted`.

### Slips

A slip asks the owner for something and waits for the answer. Every slip has the same anatomy, on a `slip` surface with `--radius-lg` corners and 18px padding (22px by 24px at desktop width):

1. A heading line: a 24px `lamp` disc holding the kind's glyph, and a sentence that names what the Agent needs, in `--text-sm` at weight 600.
2. The question or request, in `--text-lg` at weight 600.
3. Detail, in `--text-base` `ink-muted`.
4. The controls, 16px below.

| Kind     | Glyph           | Heading line          | Controls                                                                                                                                                                                                                                                                                                                      |
| -------- | --------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval | A diamond       | "Needs your approval" | One solid primary button and one outlined button, each named for its action.                                                                                                                                                                                                                                                  |
| Question | A speech bubble | "Needs your answer"   | One outlined button per choice. A choice submits when tapped. A last "Something else…" button, in `action` with a pen glyph, opens a text field for a free answer. On a phone, the choices stack one per row at full width. At desktop width, they wrap in a row, and "Something else…" always starts its own row below them. |
| Secret   | A key           | "Needs a secret"      | A labelled password field with a reveal toggle, a note on where the secret goes, and a solid "Send securely" button with a lock icon.                                                                                                                                                                                         |

A slip has exactly one solid button at most.

The secret slip promises that the value never appears in the Thread. Its note says so: "The token goes straight to the server's secret store. It never appears in this Thread, and {name} can't read it back to you." Its folded line never shows the value.

### Folds

A fold is a Collapsible trigger that shows one line in place of something longer. It comes in two variants, and no third one exists:

- **The slip fold.** Once the owner answers, the slip folds to a `fold` pill: the kind's glyph, outlined and in `ink-muted`, a sentence that states the outcome ("You approved the restart at 07:03", "You chose Saturday at 09:00", "Token stored at 07:12"), and a chevron that reopens it. A fold sentence has no trailing period. The kind glyphs share one stroke weight.
- **The byline fold.** "Replied in 14s" sits in a reply's byline as quiet `ink-muted` text with a chevron, with no pill. It opens the reply's details on a `fold` panel with `--radius-lg` corners: a timed list in `--text-sm` `ink-muted` with 12px by 18px padding, quieter than an opened slip fold on purpose, because it is metadata about a reply that finished.

An opened slip fold is the same fold, not a third variant: the trigger line stays, and its body opens below it on `fold` with `--radius-lg` corners and 18px padding (22px by 24px at desktop width). The body is set in `--text-base` `ink`, because it is the content the owner opened it to read.

### Reply outcomes

A Run ends in one of four ways. Only a finished reply is stored, so a Run that ends any other way keeps no reply text after a reload.

| Outcome                  | Shown as                                                                   | Glyph                         | Opened                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Finished                 | The reply, with a "Replied in 14s" byline fold.                            | A ringed check                | The reply's details.                                                                                                            |
| Finished after a restart | The reply, with its byline fold reading "Replied in 14s, after a restart". | A ringed check                | A timed list: the restart, the retry, and when the retry finished.                                                              |
| Failed                   | A slip fold: "Reply failed at 11:31".                                      | A ringed exclamation mark     | The reason, then "Send again".                                                                                                  |
| Cut off twice            | A slip fold: "Reply cut off by two restarts at 11:39".                     | A restart arc, struck through | Both restart times, the sentence "{name} won't try a third time. Send your message again to get the reply.", then "Send again". |
| Stopped                  | A slip fold: "You stopped the reply at 11:42".                             | A ringed square               | "A stopped reply isn't kept, so the text {name} had written is gone.", then "Send again".                                       |

A failed, cut-off or stopped Run sits where its reply would have been, under the owner's message. Its fold renders opened while it is the Thread's latest Run, so "Send again" is in view, and closed once anything newer follows it. "Send again" is one outlined button with the send arrow, 14px below the body. It sends a new copy of the owner's message, which starts a new Run.

A Run cut off by one restart is retried once with the same message. When the retry finishes, only the finished reply shows, with "after a restart" in its byline fold.

### Composer

The composer is a `composer` capsule with `--radius-xl` corners at the bottom of the Thread. As a message grows onto more lines, the attach and send buttons stay pinned to the capsule's bottom edge, 8px in, so send stays under the thumb. It holds a round attach button (on `raised`, with an `edge-control` ring), the message field, and a round send button in `action`.

While a Run is running, the composer is locked, and the sentence in the field carries the locked state:

- **Streaming:** "{name} is replying. You can send when the reply finishes."
- **A slip waits:** "{name} is waiting for your answer above. You can send when the reply finishes."

In both, the attach button is disabled with the field, and the send button becomes a Stop button: a 44px-high pill in `action` with a 16px square glyph and the label "Stop" in `on-action`. Stop ends the Run, which then shows as a stopped reply.

## Home on a phone

Home is the first screen. It lists the Agent's Threads, grouped by what each needs from the owner, above a composer that starts a new Thread.

### Top bar

The Agent's avatar at 36px, with no halo, and its name in `--font-prose` at `--text-title` and weight 600 sit at the top left. A gear button in `ink-muted` at the top right opens the Agent's settings.

### Groups

| Group     | Holds                                                                                        | Surface                                                                                | Heading                  |
| --------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------ |
| Needs you | Threads with a waiting slip, and Threads whose last Run failed, was cut off, or was stopped. | `slip`, with `--radius-lg` corners and no shadow. It is the only tinted block on home. | "Needs you" and a count  |
| Working   | Threads that are thinking or replying.                                                       | `column`                                                                               | "Working" and a count    |
| Earlier   | Every other Thread.                                                                          | `column`                                                                               | "Earlier", with no count |

Group headings are `--text-xl` in `--font-prose` at weight 600, with the count after them in `--text-sm` `--font-ui` `ink-muted` at weight 400, on the heading's baseline. A group with no Threads is not shown. Within a group, Threads sort by latest activity, newest first. The list scrolls as one surface above the pinned composer, which is lifted by a soft fade mixed from `shadow`, never a hairline.

### Rows

A row is one link to its Thread, at least 64px tall. A pressed row shows a tint with `--radius-md` corners.

1. The Thread's label, its first message, in `--text-lg` at weight 500, clamped to two lines, with the time of its latest activity at the right in `--text-sm` `ink-muted`.
2. The state: the contract's glyph in a fixed 18px slot, and a short fixed phrase in `--text-sm`. Waiting rows use the slip's heading for the kind ("Needs your approval", "Needs your answer", "Needs a secret"). Outcome rows use the idle line's words ("Last reply failed at 11:31"). Live rows say "Thinking" or "Replying", and finished rows say "Replied" with the ringed check. Rows never use the random status phrases. A Thread with a waiting slip shows the waiting phrase, even if an earlier Run in it failed. Waiting and outcome phrases are `ink` at weight 500, live phrases `ink-muted` at 500, and "Replied" `ink-muted` at 400, so rows that need the owner rank above the rest without color.
3. For a Thread that started from a Schedule or a Request, a quiet origin line in `--text-sm` `ink-muted`: a dashed clock with the Schedule's name and rule, or an inbound tray with "From" and the Caller.

### Starting a Thread

The composer on home starts a new Thread: its placeholder reads "Message {name} to start a Thread", and while the owner writes, a hint above it reads "Sending starts a new Thread", led by the same pen-on-square glyph as the New Thread pill. Sending opens the new Thread, titled by the message, with the Agent thinking. The composer's focus ring is the same on home and in a Thread.

With no Threads yet, home shows "Start your first Thread" at `--text-title` in `--font-prose`, the note "Write a message below, or tap a sample to draft it.", and a few outlined sample messages. A sample fills and focuses the composer; it does not send.

### Inside a Thread

Above a Thread's header, on their own 44px row, sit two pills on `fold` in `ink`, with labels at weight 600: Back at the start and New Thread at the end. The settled header (avatar, title and status line, centered) follows below that row.

- **Back:** a chevron, "Threads" at `--text-base`, and a `count` disc, 22px tall and widening for more digits, with the number of Threads that need the owner. With none, it reads "Threads" alone.
- **New Thread:** a pen-on-square glyph and "New Thread". It goes home with the composer focused and its hint showing, so starting a Thread has one path.

## Components

The app builds these parts from ui-sdk components.

| Part                                                            | ui-sdk component                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------- |
| Slip buttons, choices, Open, Send again, attach, send, and Stop | Button                                                            |
| "Something else…" and its free-answer field                     | Collapsible, with a Field and an Input                            |
| The secret field                                                | Field, with a Password Input; its note is the Field's description |
| The reveal toggle                                               | Toggle, with a visible pressed state                              |
| The slip fold and the byline fold                               | Collapsible trigger, in two variants                              |
| The back and New Thread pills, and settings                     | Button                                                            |
| A home row                                                      | A plain link; no ui-sdk component                                 |
| The composer's message field                                    | Field, with a Textarea                                            |

A Thread does not use toasts. An outcome shows in the transcript, as a fold or a reply.

## Accessibility

- Text meets 4.5:1 against its surface. Control edges, focus rings, and state fills meet 3:1.
- Keyboard focus shows a 2px `focus` ring with a soft halo of the same color.
- Motion (the status glyphs, the halo, and the caret) stops when the user prefers reduced motion. Each state still reads in a still frame.
- Meaning never rests on color alone: a slip's kind is its glyph and heading, and its state is its shape (open slip or fold) and its sentence.
