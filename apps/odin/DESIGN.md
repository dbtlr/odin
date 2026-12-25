# Odin chat UI design

This is the design contract for the Odin web app. Read it before you design, build, or review any part of the UI. It uses the terms in [the glossary](../../docs/glossary.md).

The contract covers the window's layout, the inside of one Thread (its header, its transcript, and its composer), the list of Threads on desktop and on a phone, Schedules and their reports, Settings for the Agent and browser, the installed app, its offline page and the login page. Parts of the app that this document does not describe have no settled design yet. Design them before you build them, and add them here.

Controls appear with their features. The gear opens settings.

## Installed app and offline page

The home-screen name **Odin** and the hat and reply mark identify the app. They stay fixed when the Agent's name or avatar changes. The mark is an image with its own colors in every theme: a hat above a reply bubble in indigo `#34369C` on a cream `#FAF7E9` tile, with a red `#D94129` dot on the hat and a cream dot in the reply.

The mark has two drawings. The full drawing sits on a 160-unit tile with 36-unit corners and serves 48px and larger: the offline page, the 192px and 512px home-screen icons, whose corners are transparent, the 180px Apple touch icon, a full square that the device rounds, and the 512px maskable icon. The tab drawing is redrawn on a 16-unit grid with 3-unit corners, plainer shapes and larger dots, so it reads at 16px. The browser tab uses it at every size.

The maskable icon fills its 512px square with cream and keeps the full drawing within 37% of the icon's width from its center, inside the 40% safe zone that every launcher mask shows.

When chat cannot open, center one stack on a full window of `list` with 22px side padding. The 48px mark is the full drawing with `--radius-sm` corners, carried inside the page so it shows without a request. Leave 18px before “Can’t reach Odin” in `--font-prose` at weight 600, line height 1.25 and `--text-title` on a phone or `--text-title-wide` on desktop. Here Odin names the app even when the Agent has another name.

Below the title leave 7px, then “Check your connection to the tailnet, then try again.” in `--font-ui`, `--text-base`, line height 1.5 and `ink-muted`. Balance it within 246px, keeping “to the” together. Leave 22px before the sole action, **Retry**, a solid Button in `action` with `on-action` text at weight 600, 44px high with 26px side padding and `--radius-pill` corners. It reloads the requested page and works without loading chat.

## Login page

The page shown before the owner logs in. It extends the offline page: one centered stack on a full window of `list` with 22px side padding, the 48px mark with `--radius-sm` corners, 18px, then “Log in to Odin” in the offline page's title style. Odin names the app, because nothing of the owner's shows before the login, the Agent's name and avatar included. It takes the theme saved in the browser, or Fjord.

Leave 22px, then a form 300px wide, or the window's width when that is narrower. It holds one Settings field, labelled “Password”, with a 44px reveal toggle inset 3px at its right edge, then 20px, then **Log in**, a solid Button across the form's full width, 44px tall. The field has focus on arrival. The toggle shows an eye in `ink-muted`, and while the password is readable, a struck eye without its pupil in `ink`. It has `--radius-xs` corners and its focus ring lies inside it.

The mark, the title and the field keep their place when a note appears: only Log in moves. A note is the Settings alert note, 8px under the field, its text balanced, with 20px between it and Log in.

| State              | Note                                                      | Field          | Log in                                                                                     |
| ------------------ | --------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| At rest            | None                                                      | At rest        | Live                                                                                       |
| Checking           | None                                                      | At rest        | “Logging in…” on `control-off`, led by the progress glyph in its 18px slot with a 10px gap |
| Wrong password     | “Wrong password. Try again.”                              | 2px `ink` edge | Live                                                                                       |
| Nothing typed      | “Enter your password.”                                    | 2px `ink` edge | Live                                                                                       |
| Too many tries     | “Too many tries. Try again in 12 minutes.”, counting down | At rest        | On `control-off` until the time is up                                                      |
| Odin can't check   | “Odin can’t log you in now. The server’s log says why.”   | At rest        | Live                                                                                       |
| Server unreachable | “Could not reach the server. Try again.”                  | At rest        | Live                                                                                       |

Only a refusal of the password marks the field. After a refusal the field takes the focus, and a wrong password is selected, so typing replaces it. A marked field with focus keeps its `ink` edge inside the focus ring. With a phone's keyboard open, the page scrolls to Log in, and the keyboard's Go key logs in.

When a login ends while the app is open, the same page covers the window, with everything behind it kept and out of reach. Logging in uncovers it as it was.

## The Agent's identity

The Agent's name and avatar are configurable. A fork of Odin changes them without touching a component. The UI never hard-codes them:

- Copy uses the Agent's configured name. In this document, `{name}` stands for it.
- The avatar is a slot that shows the configured image.
- The theme supplies the colors for initials. Avatar images keep their own colors.

The examples in this document show an Agent named Odin.

## Character

The Agent writes, and the owner speaks briefly. The Agent's replies are unboxed serif prose at reading size, like a note from a chief of staff. The owner's messages are short pills on the right. Anything that asks the owner for something sits in a tinted slip inset into the column, led by a glyph that names its kind, and folds to a quiet line once answered. An Input from a Schedule, a Caller or a Trigger is the same quiet line, never a voice in the conversation. The theme highlight ties actions and details in the reply together. Around the Thread, the window is flat: a list of Threads as plain rows beside the Thread as a plain page.

Keep these properties when you change the design:

- **One flat window.** The list and the Thread page are two flat tones side by side, and the change of tone is the only edge between them. No backdrop, sheet, card, or panel frames a region.
- **No bordered panels.** Surfaces are set apart by tint and corner radius, never by hairline borders. Two things have a visible edge: an outlined control, and a popover that floats over the page.
- **No shadows.** Nothing casts a drop shadow. A popover has one crisp edge. A slip popover also has a distinct tint. A bottom sheet dims the page behind it. The header halo is a glow that marks the Agent at work, not depth.
- **Messaging-sized type.** Body text is 15px or larger, and the Agent's prose is 18px or larger.
- **State has a shape and a sentence.** A glyph and words identify each state. The halo reinforces the live status without assigning a meaning to its hue.
- **Buttons name the action.** A slip's buttons say what happens, such as "Restart it" and "Not now", not "OK" and "Cancel".

## Choosing a theme

On first use in each browser, show “Choose a theme” and “You can change it later in Settings.” Start the preview on Fjord. Selecting a row previews its colors throughout the view. “Use {theme}” confirms the choice and continues to the requested chat URL. Keep the choice across reloads and device appearance changes. Clearing the preference brings back the chooser.

| Theme  | Mode  | Column    | List      | Ink       | Muted ink | Owner pill | Pill text | Highlight | On highlight |
| ------ | ----- | --------- | --------- | --------- | --------- | ---------- | --------- | --------- | ------------ |
| Fjord  | Light | `#FBFCFF` | `#EDF2F8` | `#162638` | `#4A6073` | `#DCECFE`  | `#103B73` | `#1558AD` | `#FFFFFF`    |
| Linden | Light | `#FAFBF2` | `#EDF0DF` | `#202B23` | `#526049` | `#DEEAC6`  | `#244425` | `#28603C` | `#FFFFFF`    |
| Iris   | Dark  | `#211F31` | `#181726` | `#F1EEFB` | `#C0BCD3` | `#41375F`  | `#E9E0FF` | `#C0AEFF` | `#221935`    |
| Ember  | Dark  | `#282320` | `#1E1917` | `#F9F1E8` | `#CBC0B9` | `#503629`  | `#FFDABD` | `#FFB780` | `#362012`    |

On desktop the title, list and controls occupy the 340px list region beside a centered reading sample. On a phone the list sits above the sample, with the controls 30px below it and 22px side margins throughout. Use the section title style. Give each theme a row 60px high on desktop or 52px on a phone. A three-stripe swatch shows the column, owner pill and highlight, in that order. Follow it with the name in the row label style over Light or Dark in muted ink. The selected name weighs 600 and ends its row with a check disc in the highlight. The others weigh 500.

Use the same short exchange in every sample, with the actual Agent's byline when available. Show a right-aligned owner pill, serif reply and a highlighted list bullet with the Thread's typography and spacing. This is a reading sample. It sends no Input.

### Theme settings

The Settings index adds **Theme** after the six Agent sections. Its summary names the saved theme. This browser preference opens the chooser across the window with “‹ Settings” above “Theme” and “Changes apply in this browser.” The way back returns to the index. Preserve the selected Thread and unsent message and Agent drafts. Leaving the chooser restores the saved theme.

Only this editor adds **Highlight**. On desktop leave 24px after the rows. Reserve 44px for the label and “Reset to default”, then 8px before the field. Pair a 44px color picker with a hex Input in the existing 50px field on `raised`. Give the swatch a 1.5px `edge-control` edge. End the field with the minimum ratio and “contrast” in muted small text. Below it name the theme and browser scope.

- Preview each theme's draft independently. A highlight is `#` and six hex digits. Require at least 4.5:1 against the highlight foreground and every surface carrying highlight text. Require 3:1 for glyphs and solid button fills against their surfaces. Check the fixed focus ring separately against its surrounding surface. Show the ratio without rounding it up.
- For a bad draft keep the last readable preview, outline the field in 2px ink and show the usual alert note with the correction. Keep the typed value, and for a valid hex swatch show the proposed color even when contrast fails. Disable the primary action on `control-off` and leave Discard active.
- “Use {theme}” switches themes and saves the selected highlight. “Save” applies a change to the current theme. “Reset to default” previews the original highlight only when a saved override exists and the draft differs from the default. Discard restores the saved choice and highlight. Hide Save and Discard at rest. Changes to one theme leave the others' saved values alone. Keep drafts while comparing themes in the editor. Leaving it ends the preview and drops uncommitted theme edits.
- Apply the saved theme to chat, Settings and offline Retry. Use Fjord for Retry if no preference is available. Ignore an unreadable stored override and use the theme default. If a write fails, warn visibly and keep the choice usable on the page.

## Tokens

Use semantic CSS variables with surface and foreground pairs. Map them to Tailwind v4 utilities with `@theme inline`. A theme changes only token values. Components use the same roles in all four themes.

### Color

The table defines the contract for each role. The palettes above set its main colors.

| Token                     | Role                                                                                                                                                                                                                                                                                                                                                                               | Contrast it must keep                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `--color-column`          | The Thread page, its open row and Topic popovers and drawers.                                                                                                                                                                                                                                                                                                                      | `ink` 4.5:1 or more, and `ink-muted` 4.5:1 or more             |
| `--color-list`            | The list: its region at desktop width, home on a phone, and the entire offline page. One flat step deeper than `column`.                                                                                                                                                                                                                                                           | `ink`, `ink-muted`, `action` 4.5:1; `lamp`, `highlight` 3:1    |
| `--color-slip`            | A slip that waits for the owner, the "Needs you" band, and the popover or bottom sheet that holds a slip opened from a row. It is the strongest tint in the window.                                                                                                                                                                                                                | `ink`, `ink-muted` 4.5:1; `edge-control`, `focus` 3:1          |
| `--color-media`           | Media panels: an image, a chart, or a file row. Quieter than `slip`.                                                                                                                                                                                                                                                                                                               | `ink`, `ink-muted` 4.5:1; `edge-control`, `chart` 3:1          |
| `--color-fold`            | A folded slip, the fold of an Input from a Schedule, a Caller or a Trigger, an opened fold's body, and a reply's details. Quieter than `slip`.                                                                                                                                                                                                                                     | `ink`, `ink-muted` 4.5:1; `edge-control` 3:1                   |
| `--color-composer`        | The composer capsule, and the ring around a tray tile's remove disc.                                                                                                                                                                                                                                                                                                               | `ink`, `ink-muted` 4.5:1; `edge-control`, `action` 3:1         |
| `--color-raised`          | Outlined buttons, row actions, text fields, a file's icon tile, a file tile in the composer's tray, and an identifier chip or a block of JSON on a slip or in an opened fold.                                                                                                                                                                                                      | `ink`, `ink-muted` 4.5:1; `edge-control` 3:1                   |
| `--color-code`            | An identifier chip in prose or on a page, such as a Connection tool's full name on Access.                                                                                                                                                                                                                                                                                         | `ink` 4.5:1                                                    |
| `--color-ink`             | Text, the outcome glyph in an idle status line and in a row, a pressed row action's edge, the edge of a field whose save was refused, a tray tile's remove disc, whose × is drawn in `column`, and the mark for a character the owner could not see, whose code point is drawn in `column`.                                                                                        | See each surface                                               |
| `--color-ink-muted`       | Secondary text and icons: meta, captions, notes, and placeholders.                                                                                                                                                                                                                                                                                                                 | See each surface                                               |
| `--color-highlight`       | List bullets, the quote mark, the streaming caret, the thinking and replying glyphs in the status line, and the avatar's backing when no image is configured.                                                                                                                                                                                                                      | 3:1 on `column` and `list`                                     |
| `--color-on-highlight`    | A glyph or initial drawn on `highlight`.                                                                                                                                                                                                                                                                                                                                           | 4.5:1 on `highlight`                                           |
| `--color-action`          | Primary buttons, the send and Stop buttons, links, and text actions such as New Thread and Undo.                                                                                                                                                                                                                                                                                   | 4.5:1 for text, 3:1 for solid fills                            |
| `--color-on-action`       | Text and icons on `action`.                                                                                                                                                                                                                                                                                                                                                        | 4.5:1 on `action`                                              |
| `--color-focus`           | The keyboard focus ring.                                                                                                                                                                                                                                                                                                                                                           | 3:1 on every surface                                           |
| `--color-chart`           | A chart's data line and its fill.                                                                                                                                                                                                                                                                                                                                                  | 3:1 on `media`                                                 |
| `--color-owner-pill`      | The owner's messages.                                                                                                                                                                                                                                                                                                                                                              | None                                                           |
| `--color-on-owner-pill`   | Text in the owner's messages.                                                                                                                                                                                                                                                                                                                                                      | 4.5:1 on `owner-pill`                                          |
| `--color-lamp`            | The disc behind a slip kind's glyph: on a waiting slip, in a waiting row, and in the status line and byline while the Agent waits.                                                                                                                                                                                                                                                 | 3:1 on `slip`, `list` and `column`                             |
| `--color-on-lamp`         | The glyph on the lamp.                                                                                                                                                                                                                                                                                                                                                             | 3:1 on `lamp`                                                  |
| `--color-count`           | The disc behind a count of Threads that need the owner: beside the way back in a Thread on a phone, where it counts the other Threads in Needs you, and in the Settled and settings top bars, where it counts every Thread in Needs you. A filtered list counts only hidden Needs you Threads. Beside Schedules in the list's foot it counts the executions waiting for the owner. | 3:1 on `column` and `list`                                     |
| `--color-on-count`        | The number on the count disc.                                                                                                                                                                                                                                                                                                                                                      | 4.5:1 on `count`                                               |
| `--color-edge-control`    | The edge of an outlined button, a row action, a text field, and the attach button; the 1px edge and pointer of a popover; and a bottom sheet's grabber.                                                                                                                                                                                                                            | 3:1 on every surface it sits on                                |
| `--color-control-off`     | A disabled button's fill.                                                                                                                                                                                                                                                                                                                                                          | `ink-muted` 4.5:1                                              |
| `--color-control-pressed` | A pressed row action's fill, while the slip it opened is showing.                                                                                                                                                                                                                                                                                                                  | `ink` 4.5:1                                                    |
| `--color-scrim`           | The dim laid over the page on a phone while a bottom sheet is open.                                                                                                                                                                                                                                                                                                                | None                                                           |
| `--color-halo`            | The soft glow behind the header avatar and the pinned avatar while the Agent is thinking or replying. Use the highlight at 42%.                                                                                                                                                                                                                                                    | None: it is decorative and always comes with a glyph and words |
| `--color-focus-halo`      | The soft halo around the keyboard focus ring. Use focus at 22%.                                                                                                                                                                                                                                                                                                                    | None: it always comes with the 2px `focus` ring                |

The highlight supplies the action color and its matching foreground supplies on-action. Keep focus and chart roles separate so that a highlight override cannot hide the focus ring or a chart.

The step in tint from `column` or `list` to `slip` must be clearly larger than the step from `column` to `media` or `fold`, so that whatever waits for the owner is the most prominent surface in the window. The step from `list` to `column` stays slight: it marks the two regions and the open row, and nothing more.

An image the owner attaches, such as a screenshot of another tool, keeps its own colors. Tokens never restyle it.

### Type

| Token               | Size   | Use                                                                                                                                                                                                                                               |
| ------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--text-xs`         | 12px   | Chart labels and axes, and the number on the count disc, with tabular figures.                                                                                                                                                                    |
| `--text-sm`         | 13.5px | Meta text, captions, notes, a slip's heading line, field labels, identifier chips, the status line, the byline's fold, file names, and in the list: group headings, a row's state and time, row actions, the settled note, and the Settled entry. |
| `--text-base`       | 15px   | UI text: the owner's messages, buttons, a slip's detail, the working brief in reply details, a slip fold's line and body, the composer, the byline's name, the Agent's name in the list's top bar, and a row's label at desktop width.            |
| `--text-lg`         | 17px   | A slip's question or request, and on a phone: a row's label, the Settled and Settings titles, and the text in a settings field.                                                                                                                   |
| `--text-xl`         | 18px   | The Agent's prose and quotations on a phone.                                                                                                                                                                                                      |
| `--text-prose-wide` | 18.5px | The Agent's prose and quotations at desktop width.                                                                                                                                                                                                |
| `--text-title-bar`  | 16px   | The Thread title in the pinned bar on a phone and in the pinned area at desktop width.                                                                                                                                                            |
| `--text-title`      | 20px   | Thread, settings and offline page titles on a phone.                                                                                                                                                                                              |
| `--text-title-wide` | 24px   | Thread, settings and offline page titles at desktop width.                                                                                                                                                                                        |
| `--text-code-phone` | 34px   | The code of a pairing request on its page, on a phone.                                                                                                                                                                                            |
| `--text-code`       | 38px   | The code of a pairing request on its page, at desktop width.                                                                                                                                                                                      |

| Token          | Family                                   | Use                                                                                                               |
| -------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `--font-prose` | Newsreader, a variable serif with italic | The Agent's prose, quotations, and Thread, settings and offline page titles.                                      |
| `--font-ui`    | Geist                                    | Everything else that is text.                                                                                     |
| `--font-mono`  | Geist Mono                               | Identifiers, code, file names, and a pairing request's code only. Never labels, except an identifier used as one. |

The Agent's prose sets at a line height of 1.62. UI text sets at 1.45 to 1.5. Headings in slips weigh 600. The app ships its fonts; it never falls back to system fonts by design.

### Radius

| Token            | Value  | Use                                                                                                  |
| ---------------- | ------ | ---------------------------------------------------------------------------------------------------- |
| `--radius-check` | 5px    | A checkbox's 20px box, in Access, and the mark for a character the owner could not see.              |
| `--radius-xs`    | 8px    | Theme swatches and the color picker swatch.                                                          |
| `--radius-sm`    | 12px   | Text fields, file icon tiles, tray tiles, the offline app mark, identifier chips and blocks of JSON. |
| `--radius-md`    | 20px   | Media panels, the owner's messages, attached images, and slip and Topic popovers.                    |
| `--radius-lg`    | 24px   | Slips, an opened fold's body, and a reply's details.                                                 |
| `--radius-xl`    | 30px   | The composer, and a bottom sheet's top corners.                                                      |
| `--radius-pill`  | 9999px | Buttons, row actions, folds, the lamp, and other round controls.                                     |

The Needs you band and the open row have square corners: they span the list's full width.

## Layout

At desktop width (1024px and wider), the window is one flat surface in two regions. The list is 340px wide at the left, on `list`, and starts 10px below the window's top, so its top bar's avatar centers 38px down. The Thread fills the rest as a plain page on `column`, with a 600px reading column centered in it, about 72 characters of prose a line. The change of tone is the only edge between the regions: no divider, backdrop, or sheet. The list is always there, so the Thread page has no back control.

A Thread opens scrolled to its newest message, on desktop as on a phone. The Thread page pins a 102px area at its top on `column`, with no edge. It holds the middle of the phone's pinned bar as is (see [Inside a Thread on a phone](#inside-a-thread-on-a-phone)), centered on the reading column, with no side columns: the 22px avatar, the title, and the status line, stacked from 27px below the top so the avatar's center lines up with the avatar in the list's top bar. A 24px fade from `column` to transparent runs under it across the page's full width. Until the header's title at the start of the transcript has passed under it, the area is empty and the fade is off.

On a phone, home is the list and fills the screen on `list`. Opening a Thread replaces home, and the Thread fills the screen on `column` with 22px side margins.

Every block inset in the transcript (a slip, a media panel, a link preview) spans the full reading column, so the column has one right edge. The owner's messages are not inset blocks: a pill and its attachments align to the column's right edge at their own widths.

The transcript stacks its entries with a 30px gap on a phone and 34px at desktop width. Within an entry, parts stack 18px apart, except in an owner message, whose attachments and pill stack 8px apart so they read as one message.

Every control has a hit area of at least 44px by 44px. A quiet control, such as a fold, keeps its look and grows its hit area through padding.

## The Thread

An Input is the owner's chat message, a Schedule firing, a Caller's Request, or a Trigger event, and a Thread can hold any of them at any position. The owner's pill and Send again belong to chat Inputs. [Inputs from a Schedule, a Caller or a Trigger](#inputs-from-a-schedule-a-caller-or-a-trigger) covers how the other three kinds show in the transcript. [Header](#header) says what their Thread is called, and [Reply outcomes](#reply-outcomes) how their Run is retried.

### Header

The Agent's avatar sits centered at the top, 36px across. Under it, the Thread's title is centered in `--font-prose` at weight 600. The title is the first message's text, or, when the first message has only attachments, its first attachment's name. A Thread whose first Input is a Schedule firing takes the Schedule's name. A Thread whose first Input is a Request or a Trigger event takes that Input's text, or its source's name when the Input has no text. A title the Thread was given shows in place of any of these. The title wraps when long and is clamped to three lines with an ellipsis; the full first message stays visible as the first message below, and a Request's or a Trigger event's full text stays in its fold. Under the title, the status line shows the Agent's state on one line of fixed height, so the header never shifts when the state changes. See [The Agent's avatar and status](#the-agents-avatar-and-status). The header opens the transcript and scrolls with it; on both layouts, a pinned bar repeats it in compact form once its title scrolls away (see [Layout](#layout) and [Inside a Thread on a phone](#inside-a-thread-on-a-phone)).

### The owner's messages

An owner message is a pill on the right, at most 84% of the column's width on a phone and 70% at desktop width. Its text is `--text-base` Geist on `owner-pill`. A message that has only attachments has no pill.

The message's attachments stack above the pill, right-aligned and 8px apart, in the order the owner added them, images first and then files:

- **One image** is 232px wide on a phone and 300px at desktop width. It keeps its aspect ratio up to a height of 1.5 times its width, and a taller image is cropped from the center to that height.
- **Two or more images** form a grid of squares in the same width, two to a row with an 8px gap: 112px squares on a phone and 146px at desktop width, each cropped from the center. An odd last image sits at the right of its row.
- **A text file** is the [file row](#media) with its Open button, 84% of the column's width on a phone and 300px at desktop width, so a usual name fits beside Open. A long name wraps. Several files stack 8px apart.

Images have `--radius-md` corners, no frame, and no shadow, and keep their own colors. Tapping an image opens it at full size in a new tab, and Open opens a file's text in a new tab. An image that cannot be shown takes a file row instead, so the transcript never shows a broken image.

### Inputs from a Schedule, a Caller or a Trigger

An Input that no chat message carried is a Schedule firing, a Caller's Request, or a Trigger event. It shows as a slip fold (see [Folds](#folds)) at the left of the reading column, at any position in the transcript, one entry gap from what surrounds it. It never takes the owner's pill: the right side of the transcript belongs to the owner.

The fold's sentence names the source and when the Input arrived. Its glyph names the kind, outlined in `ink-muted` at the kind glyphs' stroke weight.

| Kind              | Glyph                                   | Sentence                         | Source line                                            |
| ----------------- | --------------------------------------- | -------------------------------- | ------------------------------------------------------ |
| A Schedule firing | A calendar                              | "Morning brief ran at 07:00"     | "Morning brief, a Schedule for every weekday at 07:00" |
| A Request         | An incoming arrow                       | "Mimir session asked at 14:12"   | "Mimir session, a Caller"                              |
| A Trigger event   | A bolt, drawn as one open zigzag stroke | "Heimdall alerts fired at 03:41" | "Heimdall alerts, a Trigger"                           |

The source is the Schedule's name, the Caller's name, or the Trigger's name. The pill is never wider than the column. A long source name is cut at its end with an ellipsis, and the verb, the time, and the chevron are never cut.

The opened body is an opened slip fold's body. It holds the Input's text in `--text-base` `ink`, then, 10px below, the source line in `--text-sm` `ink-muted`. The source line gives the source's name in full and its kind, and a Schedule's line adds its rule. A rule's "at" stays on the line with its time. The Input's text is set as plain text with its line breaks: a Request's or an event's text comes from outside Odin, so no markup in it is rendered and nothing in it is a link. An Input with no text has a body that holds the source line alone. The body stays when its text repeats the Thread's title, because it carries the source line.

A Request's or a Trigger event's fold renders opened while it is the Thread's newest Input, so the owner reads what the reply answers, and closed once a newer Input follows. A Schedule firing's fold renders closed, because its text is the same at every firing. The owner can open or close any of them.

The Thread's header and the pinned bar carry no glyph for an Input's kind. [Reply outcomes](#reply-outcomes) covers how a Run of such an Input is retried.

### The Agent's avatar and status

The avatar is a slot for the configured image. It is round, 36px in the Thread header and 22px in each reply's byline. When no image is configured, it shows the Agent's initial in `on-highlight` on `highlight`.

The image and its edge never change with state: nothing is drawn on or around the image. The Agent's state lives in the status line under the title, as a small leading glyph and a phrase, and in the byline as the same glyph and a fixed word while the Agent thinks or waits.

| State    | When                                               | Header status line                                                                                                                                                                                                                                       | Byline                                                                                                                                                     | Halo     |
| -------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Idle     | No Run is running and nothing waits for the owner. | After a finished reply: "Last reply at 07:14" at weight 400, with no glyph. After a Run that did not finish: its outcome glyph and "Last reply failed at 11:31", "Last reply cut off at 11:39" or "Last reply stopped at 11:42", in `ink` at weight 500. | The "Replied in" fold after a finished reply, or the "Stopped by you" fold after a stopped one. A failed or cut-off Run shows a slip fold, with no byline. | None     |
| Thinking | A Run has started and no text has streamed yet.    | A rising trail of three `highlight` dots, small to large (4, 5 and 6.5px), and a `thinking` phrase.                                                                                                                                                      | The trail and "Thinking".                                                                                                                                  | Breathes |
| Replying | Text is streaming.                                 | Three equal `highlight` dots on a baseline, and a `replying` phrase.                                                                                                                                                                                     | The name only: the caret marks the live reply.                                                                                                             | Breathes |
| Waiting  | A slip waits for the owner.                        | An 18px `lamp` disc with the slip kind's 12px glyph, and a phrase for that kind, in `ink`.                                                                                                                                                               | The lamp and "Waiting for you".                                                                                                                            | None     |

The halo shows only behind the 36px header avatar and the 22px avatar in the pinned bar or area, while the Agent is thinking or replying, never in the byline or the list. The thinking and replying glyphs differ in shape, so the two states stay distinct with motion stopped.

#### Status phrases

The header's phrase is picked at random from a configured list for the current state: `thinking`, `replying`, and `waiting.approval`, `waiting.question` or `waiting.secret`. Each waiting list falls back to a general `waiting` list, so the phrase can name what the Agent needs and match the lamp's glyph. A phrase is picked once when the Agent enters a state, and the header and the pinned bar show the same one until the state changes. When the `thinking`, `replying`, or general `waiting` list has no usable phrase, the app uses a built-in one ("Thinking…", "Replying…", "Waiting for you"), and settings warns about the empty list. The UI never truncates a phrase: a phrase is at most 30 characters, so it fits the pinned bar on a 360px phone with its glyph, and a longer configured phrase is dropped with a warning when the configuration loads. The byline's words are fixed.

### The Agent's replies

A reply starts with a byline: the Agent's avatar at 22px and its name. For a finished reply, the byline continues with a "Replied in 14s" fold, which opens the reply's details. The reply's text follows, unboxed, in `--font-prose`.

- **Lists** use a 6px `highlight` dot as the bullet.
- **Identifiers** sit in a chip: `--font-mono` at `--text-sm` on `code`, or on `raised` inside a slip or an opened fold. A chip wraps at any character, so a long identifier never overflows.
- **Emphasis** uses weight 600.

A reply that is still streaming ends with a block caret in `highlight`. The caret blinks, and it stops blinking when the user prefers reduced motion.

### Media

Media is set as in an article, within the Agent's reply.

- **An image or chart** sits on a `media` panel with `--radius-md` corners, with its caption under it in `--text-sm` `ink-muted`.
- **A file** is a `media` row: a 42px icon tile on `raised` with an `ink-muted` glyph, the file name in `--font-mono` (it wraps when long), its kind and size in `ink-muted`, and an outlined "Open" button.
- **A link** is a pull quote: a large `highlight` quote mark, the excerpt in italic `--font-prose`, then the linked title in `action` with an underline, then its source in `ink-muted`.

### Slips

A slip asks the owner for something and waits for the answer. Every slip has the same anatomy, on a `slip` surface with `--radius-lg` corners and 18px padding (22px by 24px at desktop width):

1. A heading line: a 24px `lamp` disc holding the kind's glyph, and a sentence that names what the Agent needs, in `--text-sm` at weight 600.
2. The question or request, in `--text-lg` at weight 600.
3. Detail, in `--text-base` `ink-muted`.
4. The controls, 16px below.

| Kind     | Glyph           | Heading line          | Controls                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------- | --------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval | A diamond       | "Needs your approval" | One solid primary button and one outlined button, each named for its action.                                                                                                                                                                                                                                                                                                                                                |
| Question | A speech bubble | "Needs your answer"   | One outlined button per choice. A choice submits when tapped. A last "Something else…" button, in `action` with a pen glyph, opens a text field for a free answer, with an outlined "Send" button after it; a free answer that fails to send stays in its field. On a phone, the choices stack one per row at full width. At desktop width, they wrap in a row, and "Something else…" always starts its own row below them. |
| Secret   | A key           | "Needs a secret"      | A labelled password field with a reveal toggle, a note on where the secret goes, and a solid "Send securely" button with a lock icon.                                                                                                                                                                                                                                                                                       |

A slip has at most one solid button.

An Approval's detail says why it asked: "Your Policy asks you before this tool runs.", or "A Policy rule the server can't read asks you before this tool runs." when an unreadable rule raised the ask, or a Judge's reason as the Judge wrote it, set as plain text like the request. When the owner's own choice raised the ask, it reads "You titled it yourself, so {name} asks before renaming it." or "You filed it yourself, so {name} asks before moving it." When a Caller's Request led to the call, the detail starts with who asked: "norn on asgard asked for this. Your Policy asks you before this tool runs." The name is set in full and wraps. The slip in a row's popover or sheet says the same.

#### Complete arguments

When an Approval's request would leave something out ([the Thread store](../../docs/thread-store.md#waiting-for-the-owner) says when), the slip asks a short question and lays out every argument under its detail: "Let mail run send_message?", why it asked, then the grid. A request that shows everything stays one sentence with no grid. The buttons work at once.

The grid is the proposal's, with argument names as its labels. A name is the identifier the call gives the argument, so it is set in `--font-mono` at `--text-sm` in `ink-muted`; the typeface also keeps a line of a value from reading as another argument's name. The name column is as wide as its longest name, up to 150px, and a longer name breaks after `_`, `-` or `.` before anywhere else. An empty name is `""` in an identifier chip. Rows sit 10px apart, 20px between the columns. On a phone, and in the popover at any width, the names stack over their values, 2px apart, with 14px between arguments and 18px above the first.

- **Text** is plain, in `--text-base` `ink`, with its line breaks. Empty text is `""` in an identifier chip.
- **Any other value** is JSON in `--font-mono` on `raised` with `--radius-sm` corners: a chip on one line when it fits 32 characters, otherwise a block with 6px by 10px padding that breaks one level at a time, down to 8 levels. What nests deeper stays on one line. A line that wraps continues 2 characters past its own indent.
- **A character the owner could not see**, in a name or a value, shows as its code point, such as `U+202E`, in `column` on `ink` with `--radius-check` corners, `--font-mono` at `--text-sm`. It is the loudest mark in the grid.
- **A long value is cut.** Text over 180 characters shows its first 140, run together as one paragraph with an ellipsis, then "Show all 221 characters". Shorter text of more than 6 lines shows run together, then "Show all 9 lines". JSON over 8 lines or 400 characters shows its first 8 lines, at most 400 characters, then "Show all 24 lines", or its characters when it has 8 lines or fewer. The control is a text action at weight 500 with a chevron and a 44px target. When the part it hides holds a marked character other than a space or a line break, it says so: "Show all 221 characters, 1 invisible". Opened, it reads "Show less", and closing it returns the argument's name to view.

In the popover and the sheet, the heading, the question, the detail and the arguments scroll, and the buttons stay pinned under them with the server's sentence when it refuses an answer. While arguments are out of view or partly out of view below, a text action above the buttons counts them, "2 more arguments below", at weight 600 with a down arrow and a 44px target, 8px clear of the buttons. It scrolls down to the next argument that starts below, at most one view at a time, and goes at the end. Here a chevron opens or closes a value, and the down arrow scrolls. A 24px fade from `slip` marks an edge that content has scrolled past. Any other slip taller than its popover or sheet scrolls the same way, and the action reads "More below".

In a very short window, such as 320 by 256, the arguments keep a view of at least 72px, the two fades and one line of text, so the action always scrolls on. The whole slip then scrolls, buttons included, and the server's sentence scrolls into view when it refuses an answer.

Approvals asked in one reply stack in call order where the Run waited, after what the Agent said before asking. An answered one folds in place while the rest stay open; one retired by Stop folds above the stopped reply, as [Composer](#composer) says. A row's Answer opens the oldest one still waiting.

The secret slip promises that the value never appears in the Thread. Its note says so: "The token goes straight to the server's secret store. It never appears in this Thread, and {name} can't read it back to you." Its folded line never shows the value.

### Folds

A fold is a Collapsible trigger that shows one line in place of something longer. It comes in two variants, and no third one exists:

- **The slip fold.** Once the owner answers, the slip folds to a `fold` pill: the kind's glyph, outlined and in `ink-muted`, a sentence that states the outcome ("You approved the restart at 07:03", "You chose Saturday at 09:00", "Token stored at 07:12"), and a chevron that reopens it. A sentence that wraps has 6px above and below it, and its time stays with its "at". An [Input from a Schedule, a Caller or a Trigger](#inputs-from-a-schedule-a-caller-or-a-trigger) uses this variant from the start, with a sentence that states its arrival. A fold sentence has no trailing period. The kind glyphs share one stroke weight.
- **The byline fold.** "Replied in 14s", or "Stopped by you after 14s" for a reply the owner stopped, sits in a reply's byline as quiet `ink-muted` text with a chevron, with no pill. It opens the reply's details on a `fold` panel with `--radius-lg` corners: a timed list in `--text-sm` `ink-muted` with 12px by 18px padding, quieter than an opened slip fold on purpose, because it is metadata about a reply that has ended. Each tool the Agent called has one line in the list, between the start and the end, in the order the Agent called them, with the tool's name in an identifier chip: "Ran `search_history` at 10:02 in 3s", "`search_history` failed at 10:02", "`search_history` was cut off at 10:02; its outcome is unknown", or "`search_history` did not run". A returned filing tool's line adds what changed, after a colon: "Ran `rename_thread` at 10:02 in 1s: Renamed this Thread to “Fleet restart plan”", "Ran `move_thread` at 10:02 in 1s: Moved this Thread to Infrastructure", "…: Moved “Disk alerts” to Infrastructure", "…: Moved this Thread to Unfiled", or "Ran `create_topic` at 10:02 in 1s: Created the Topic “Fleet”". The server builds the sentence from the call's arguments and its result, so a later rename leaves the line as it was. Text the model chose is cleaned and cut as an Approval's is, and a quoted title is isolated for bidirectional text and wraps. A call that did not return, or that changed nothing, has no suffix.

When a Run compacts history, the existing byline fold stays closed by default. Add “Summarized earlier messages at 07:14” at the corresponding point in its timed list. Directly under that line place the working brief, with 12px above and below it. Use `ink` for this passage. Set “Working brief” in `--text-sm` at weight 600 and leave 4px before its body in `--font-ui` at `--text-base` with 1.5 line height. Preserve plain-text line breaks and wrap long words. Keep the end of the Run last. No extra entry appears in the conversation.

A failed or cut-off Run shows the same entry, with the same type and spacing, in its slip fold's body, except that the last brief has no space of its own below it. It sits 12px under the reason, or under the two sentences of a cut-off reply, and above the note and “Send again” or “Run again”. Several entries follow in the order they were written. The body lists nothing else of the Run's timeline. A Compaction that was interrupted wrote no working brief, so no outcome shows an entry for it.

An Approval's fold reads "You approved `move_thread` at 07:03" or "You declined `move_thread` at 07:03", with the tool's name in an identifier chip, or, for one nobody answered, what ended its Run: "You stopped before answering" once Stop retired it, "Not answered before the reply failed" or "Not answered before the reply was cut off" when the Run failed or was cut off, and its opened body holds the request, then the detail 10px below in `--text-sm` `ink-muted`. When the slip laid out [complete arguments](#complete-arguments), the body holds its question, the detail and the same grid, and the link below sits 12px under the grid. When the Policy or the Judge raised the ask, the body ends with "Make a rule for this tool" and a forward chevron, a link in `action` at `--text-sm` weight 500 with a 44px hit area, 6px under the detail. It opens the [Policy](#policy) page with a new rule for the tool and the Run's Principal: the owner for a chat Input's Run, the Caller for a Request's, the Schedule for an execution's. The rule opens with no outcome, and nothing is saved until Save. An ask that a tool's check of the owner's choice raised has no link, because no rule changes it. The link sits in the body, so the fold keeps its two variants.

An opened slip fold is the same fold, not a third variant: the trigger line stays, and its body opens below it on `fold` with `--radius-lg` corners and 18px padding (22px by 24px at desktop width). The body is set in `--text-base` `ink`, because it is the content the owner opened it to read.

### Reply outcomes

A Run ends in one of four ways: finished, failed, cut off, or stopped; a finished reply can also show that it followed a restart. Recovery at boot continues the same Run from its last recorded step, and Send again sends a new Input. A finished reply is stored, and so is the text of a stopped reply up to the stop. A failed or cut-off Run keeps no reply text after a reload.

| Outcome                  | Shown as                                                                                                              | Glyph                         | Opened                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Finished                 | The reply, with a "Replied in 14s" byline fold.                                                                       | A ringed check                | The reply's details.                                                                                                                                         |
| Finished after a restart | The reply, with its byline fold reading "Replied in 14s, after a restart".                                            | A ringed check                | A timed list: the restart, when the Run continued, and when it finished.                                                                                     |
| Failed                   | A slip fold: "Reply failed at 11:31".                                                                                 | A ringed exclamation mark     | The reason, any [working brief](#folds), then "Send again".                                                                                                  |
| Cut off twice            | A slip fold: "Reply cut off by two restarts at 11:39".                                                                | A restart arc, struck through | Both restart times, the sentence "{name} won't try a third time. Send your message again to get the reply.", any [working brief](#folds), then "Send again". |
| Stopped                  | The reply's text up to the stop, with its byline fold reading "Stopped by you after 14s", then "Send again" under it. | A ringed square               | The reply's details, ending with when the owner stopped it.                                                                                                  |

A failed or cut-off Run sits where its reply would have been, under the owner's message or the Input's fold. Its fold renders opened while it is the Thread's latest Run, so "Send again" is in view, and closed once anything newer follows it. A stopped reply keeps its text where it stopped, with no caret; a Run stopped before any text arrived shows its byline and "Stopped by you" fold alone. "Send again" shows only while its Run is the Thread's latest, and goes once anything newer follows it, so a reopened older fold has none. It is one outlined button with the send arrow, 14px below the fold's body, the stopped text, or the byline. It sends a new copy of the owner's message, which starts a new Run.

Send again belongs to a chat Input. Under a failed, cut-off, or stopped Run of an Input from a Schedule, a Caller or a Trigger, the button reads "Run again" and carries the kind's glyph in place of the send arrow. It sends a new copy of that Input under its original Principal (the Schedule, the Caller, or the Trigger), never under the owner's, so the Policy judges the new Run as that Principal's Run. Nothing the first Run was allowed carries over: where the Policy asks, it asks again. A note in `--text-sm` `ink-muted` says so: "Run again starts it as {source}, not as you." The note is the last line of a failed or cut-off fold's body, which is open while the button shows. Under a stopped reply, which has no such body, the note sits 14px below the stopped text or the byline, and the button 8px below the note. Once anything newer follows, neither the button nor the note shows, in a reopened fold or under a stopped reply. For such an Input, the cut-off sentence reads "{name} won't try a third time. Run it again to get the reply."

A Run cut off by one restart continues once, as the same Run, from its last recorded step. An Input shows one outcome, that of its Run: the cut-off attempt shows no fold of its own. While the Run continues, the Thread shows it thinking or replying. When it finishes, only the finished reply shows, with "after a restart" in its byline fold. A continued Run that fails or cannot continue shows as failed, with its reason; a stopped one shows as stopped; and one cut off again at the same step shows as cut off twice.

### Composer

The composer is a `composer` capsule with `--radius-xl` corners at the bottom of the Thread. As a message grows onto more lines, the attach and send buttons stay pinned to the capsule's bottom edge, 8px in, so send stays under the thumb. It holds a round attach button (on `raised`, with an `edge-control` ring), the message field, and a round send button in `action`. At rest, its field reads "Message {name}". At desktop width, an 18px fade from transparent to `column` sits above it, so the transcript reads as passing under it.

Send is disabled until the page can handle a submission and the draft contains more than whitespace or holds an attachment. Disabled Send keeps its 44px circle, with an `ink-muted` arrow on `control-off`. Enter sends and Shift+Enter inserts a line break. Choosing a sample fills and focuses the field without sending. Switching Threads keeps each draft on the page until sent. A draft belongs only to this tab and can be lost on reload.

While a Run is running, the composer is locked, and the sentence in the field carries the locked state:

- **Thinking:** "{name} is thinking. You can send when the reply finishes."
- **Streaming:** "{name} is replying. You can send when the reply finishes."
- **A slip waits:** "{name} is waiting for your answer above. You can send when the reply finishes."

When the server does not accept a message, for example because the model key is not set or another device already started a Run, no Run starts: the message stays in the field, unsent, with the server's sentence under the composer, led by the ringed exclamation mark, and no owner pill or fold appears.

In each, the attach button is disabled with the field, on `control-off` with an `ink-muted` glyph and no ring, and the send button becomes a Stop button: a 44px-high pill in `action` with a 16px square glyph and the label "Stop" in `on-action`. Stop ends the Run, which then shows as a stopped reply; a Run that ends before the stop takes hold keeps its own outcome, and one whose stop cannot be recorded shows as failed. A slip still waiting when the owner stops the Run is retired unanswered: it folds to "You stopped before answering" with its kind's glyph, above the stopped reply.

The owner may have the app open on more than one device. When a slip is answered on one, it folds on every other, and a popover or bottom sheet holding it closes.

#### Attachments

The attach button opens the file picker for images and text files, several at a time; on a phone, the picker also offers the camera. Pasting a file into the field or dropping one on the composer attaches it too. A message carries up to four attachments: images up to 5 MB and text files up to 200 KB (see [the Thread store](../../docs/thread-store.md#attachment-content)).

While the draft holds attachments, the capsule grows a tray above its field row. The tray's tiles start 14px inside the capsule's edge, sit 10px apart, are 64px tall with `--radius-sm` corners, and keep 6px above the field row. When they overflow, the tray scrolls sideways and the capsule's padding cuts the last tile, so a hidden tile still shows.

- **An image tile** is a 64px square of the image, cropped from the center.
- **A file tile** is on `raised`, at most 196px wide, with 11px padding before an 18px `ink-muted` file glyph and 36px after the text, clear of the remove disc. Its name is in `--font-mono` at `--text-sm`. A long name is cut in the middle so its extension stays ("docker-co….yml"). Under it, its kind and size read "Text, 38 KB" in `ink-muted`, as on the sent file row.
- **The remove disc** sits 4px in from a tile's top right corner: a 22px `ink` disc with a 12px × in `column`, ringed 2px in `composer` so it shows on any image. It is a Button labelled "Remove {file name}" with a 44px hit area. The tile itself is not a control.

Removing a tile moves focus to the next tile's remove disc, then the previous one's, then the field. While a Run runs, the tray keeps its tiles and hides their remove discs. The draft's attachments belong to the tab, like its text. When the server refuses a message, the tray keeps its tiles as the field keeps its text. The composer on phone home has the same tray.

A refused file never joins the tray. Its sentence sits under the composer, led by the ringed exclamation mark, where a refused send shows, one line per refused file, with the file's name in `--font-mono`:

- "report.pdf can't be attached. {name} takes images and text files."
- "clip.png is 48 MB. Images can be up to 5 MB."
- "notes.txt is 1.2 MB. Text files can be up to 200 KB."
- "data.txt can't be attached. Text files must be UTF-8 text."
- "A file's name can't be used. Rename it and attach it again."
- "gone.txt couldn't be read. Attach it again." for a file that moved or vanished after it was picked.
- "A message can carry 4 attachments." for the files beyond the fourth.

The sentence clears on the next pick, a removal, or a send.

## The list

The list shows the Agent's Threads, grouped by what each needs from the owner. At desktop width it is the window's left region, always beside the open Thread. On a phone it is home, the first screen, above a composer that starts a new Thread. Both are one list, with the same top bar, groups, rows, and row actions. Only the surface that opens from a row action differs: a popover at desktop width, a bottom sheet on a phone.

### Top bar

The top bar is 56px tall. It holds the Agent's avatar at 24px, with no halo, and its name in `--text-base` at weight 600. At desktop width, a "New Thread" text action in `action` at weight 500 follows. A gear button in `ink-muted` ends the bar and opens Settings for the Agent and browser. A phone's top bar has no New Thread action, because the composer on home starts a Thread.

### Groups

| Group     | Holds                                                                                                                                                     | Surface                                                                                                                          | Heading     |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Needs you | Threads that have not settled and either have a waiting slip or whose last Run failed, was cut off, or was stopped. [Pairing requests](#callers) lead it. | One band on `slip` across the list's full width: flat, with no radius, shadow, or edge. It is the only tinted block in the list. | "Needs you" |
| Working   | Threads that are thinking or replying.                                                                                                                    | `list`                                                                                                                           | "Working"   |
| Pinned    | Pinned Threads outside Needs you and Working that have not settled.                                                                                       | `list`                                                                                                                           | "Pinned"    |
| Earlier   | Every other Thread that has not settled.                                                                                                                  | `list`                                                                                                                           | "Earlier"   |

Group headings are quiet: `--text-sm` at weight 500 in `ink-muted`, with no count, 26px below the group above (24px on a phone). A group with no Threads is not shown, so the Needs you band disappears with its last Thread. Within a group, Threads sort by latest activity, newest first.

### Topics and pins

The inbox opens on **All Threads**. Below the top bar use a 46px row with a down chevron on All Threads and a trailing “+ New Topic” action. The filter opens **Show Threads**. Start with All Threads, then Unfiled, then named Topics alphabetically. Each filing destination shows its Thread count in small muted tabular figures. The count leaves out settled Threads, as the list does; the count in a Remove Topic confirmation includes them, because they move to Unfiled too. A named Topic has separate “New Thread” and more actions beside it. The former starts a draft there. The latter offers Rename Topic and Remove Topic. New Topic ends the picker.

Choosing a filter limits the list, preserving an open Thread on desktop even if it leaves the filter. Reuse “‹ Threads” to return to All Threads. Its disc counts only hidden Threads in Needs you and disappears at zero. Pairing requests belong to no Topic, so a filter hides them and the disc counts them. Keep Settings and the desktop New Thread action. The filtered title replaces the filter row and has a more button for a named Topic. An empty filter reads “No Threads here yet.” Keep the welcome and Settings reachable when the Agent has no Threads. If the selected Topic disappears, return to All Threads.

Each Thread appears once. Needs you and Working take precedence over Pinned. Show a muted pin beside the time for pinned rows in these first two groups. In Pinned, the heading carries the state and all titles retain the same left edge. In All Threads append a named Topic to the row state after a middle dot. Truncate the Topic first, protecting the state and the row action. Omit the suffix in filtered views and when showing an error.

Under the full Thread header's status, center a 44px row with a folder or inbox glyph, the Topic name or “Unfiled” and a down chevron in `action`, then a pin glyph and “Pin” or “Unpin” in `ink`. Both controls use small text at weight 500. The Topic control opens Move to Topic. Keep a Thread menu at the upper right for access when the header scrolls away, centered 38px from the top on desktop. It stays visible even before the title scrolls away, an exception to the empty area in Layout. Its actions are listed in [The Thread menu](#the-thread-menu). On phones the approved Thread menu occupies the right 56px slot of the pinned bar, including before the title scrolls away. This is an exception to the empty slot rule below.

#### The Thread menu

The Thread menu's title is the Thread's label, clamped to two lines. Its items, in order:

| Thread      | Items                                                                   |
| ----------- | ----------------------------------------------------------------------- |
| In the list | Pin Thread or Unpin Thread, Rename Thread, Move to Topic, Settle Thread |
| Settled     | Rename Thread, Move to Topic, Return to Threads                         |

Rename Thread leads with the pen, Settle Thread with a tray holding a check, and Return to Threads with the same tray holding an up arrow; the three glyphs use the menu's 18px size and stroke. A settled Thread has no Pin item, and the row under its header shows the Topic control alone, because the Pinned group holds only Threads that have not settled. The Thread keeps the pin it had and returns pinned.

While the Thread has a running Run, Settle Thread is off: its label is `ink-muted` at weight 400, its glyph is `ink-muted` and sits on the label's line, and the sentence "You can settle it when the reply finishes" follows under the label in `--text-sm` `ink-muted`. The item has 10px above its label and 8px below its reason. It does nothing when pressed.

A refused Settle Thread or Return to Threads keeps the menu open and shows the server's sentence in the alert note, as a refused Topic edit does.

Rename Thread swaps the menu for an editor in the same Popover or Drawer, as Rename Topic does. The editor has the bold title "Rename Thread", the Settings Field label "Thread title", and a Textarea in the Settings Field style that grows with the title: 50px at least, 13px by 14px padding, line height 1.5 and no resize handle. It wraps up to three lines, then scrolls. It opens with the current title shown and selected. Enter saves, and a pasted line break becomes a space. A full-width solid "Save title" sits 20px below the field, and a full-width text "Discard" 6px under it. Save title is off while the title is blank. An unchanged title closes the editor and records nothing. A refusal keeps the edit and shows the alert note, as Rename Topic does. Save title and Discard return to the menu, whose title then shows the saved title; outside press and Escape close it without saving. Rename Thread stays available while a Run is running. A title the owner gives is the owner's choice: {name} asks before renaming the Thread again.

Above the new Thread composer, including on welcome, align the same Topic picker trigger with the left edge of the capsule. Leave 14px of list background above it on phone home. Keep the pen hint while typing. A fresh general draft starts Unfiled. Starting from a Topic preselects it. The owner can change the destination before sending. Preserve unsent text when switching filters or Threads. If another device removes the draft destination, keep the text and require a fresh choice before sending. “Topic for new Thread” and “Move to Topic” list Unfiled and the named Topics, mark the current choice, and end with New Topic. Creating here chooses the new Topic for that operation.

Use one ui-sdk Popover on desktop or bottom Drawer on a phone per flow. Ordinary Topic overlays use `column` so the strong `slip` tint stays with requests for attention. Desktop uses a 310px popover with a crisp 1px `edge-control` edge and pointer, 20px corners, 18px top, 20px sides and 10px bottom padding. The phone uses the usual scrim, grabber, safe area and 22px margins. Use a bold title, then 44px desktop or 50px phone rows, 18px glyphs and a 10px gap. Selected choices weigh 600 and show a check. Others weigh 500. Keep counts and controls clear of long names, ellipsizing compact labels and wrapping full names in editors and confirmations.

Use the Settings Field and Input for “Topic name”. Disable Create Topic or Save name on blank input. Keep Discard available. A refusal keeps the edit and shows the alert note with the correction. Confirm removal by name with the affected count, which includes a Thread the list does not show yet, and explain that Threads move to Unfiled with history and pins intact. “Remove Topic” commits and “Keep {name}” dismisses without writing. Use one solid action and a text escape. A stale confirmation requires reopening with fresh details. Outside press and Escape dismiss without submitting.

### Rows

A row links to its Thread, in two lines, with 10px by 24px padding (10px by 22px on a phone). A row in Needs you whose latest Input came from a Caller has a third, the source line. A row action is a separate button beside the link, never inside it. It has no card, tint, or divider of its own.

1. The Thread's label, its first message, on one line with an ellipsis; when the first message has only attachments, its first attachment's name (the list row's `titleFromAttachment`), cut in the middle so its extension stays: `--text-base` at weight 500 at desktop width, `--text-lg` on a phone. The time of its latest activity sits at the right in `--text-sm` `ink-muted` with tabular figures: a clock time today, then "Yesterday", then a weekday within the past week, then a day and short month. A Thread whose first Input is not a chat message takes its label from its title (see [Header](#header)). When the Thread's latest Input came from a Schedule, a Caller or a Trigger, that kind's glyph sits before the time in `ink-muted`, at the pin's size, at least 12px clear of the label. A pinned row in Needs you or Working shows the kind's glyph, then the pin, then the time, with one even gap. A row with a source line shows the Caller's arrow there and not before the time.
2. The source line, only in Needs you and only for a Caller: the incoming arrow in the state's 18px slot, then the Caller's name in `--text-sm` `ink-muted`, 3px under the label. The owner sees who asked before Answer or Run again. A long name is cut in its middle and keeps its last 10 characters, because its end can tell two machines apart.
3. The state: the contract's glyph in a fixed 18px slot, and a short fixed phrase in `--text-sm` `ink-muted`. Waiting rows use the slip's heading for the kind ("Needs your approval", "Needs your answer", "Needs a secret") with the `lamp` disc. Outcome rows say "Reply failed", "Reply cut off", or "Reply stopped" with the outcome glyph in `ink`. Live rows say what the Agent is doing and for how long ("Thinking, 40s", "Replying, 2m") with the status line's dots. Finished rows say "Replied" with the ringed check. A Thread with a waiting slip shows the waiting phrase, even if an earlier Run in it failed.

Rows never use the random status phrases, and their glyphs never move: only the open Thread's status line is animated. A row that needs the owner stands out by its band and its glyph, never by color.

At desktop width, the open Thread's row takes the `column` tone across the list's full width, so it reads as part of the page, and its label weighs 600, because the tone alone is a slight step.

### Row actions

A row in Needs you carries one action, named for what it does: "Answer" for a waiting slip, and "Send again" for a failed, cut-off, or stopped reply, or "Run again" when that reply's Input came from a Schedule, a Caller or a Trigger. Later kinds of action follow the same pattern: one verb per row.

The action is a small outlined pill: 30px tall, on `raised`, with a 1.5px `edge-control` edge and its label in `--text-sm` at weight 600 in `ink`. It sits at the end of the row's state line, inset as far as the row's padding, and has a hit area of its own there, 44px tall and at least 44px wide. The state phrase stops short of it. On every row with an action, the state line is at least 30px tall and 7px under the line above it, the label or the source line. The pill is centered on a state of one line, and on the last 30px of a server's sentence that wraps. The hit area starts where the line above ends, and that line takes a press on the pixel they share, so the action never catches a tap meant for the row.

- **Send again** sends a new copy of the owner's message at once, as "Send again" under a failed, cut-off, or stopped reply does. Once the server accepts it, the row moves to Working. When the server refuses it and no Run starts, the row stays in Needs you, and its state line shows the server's sentence, led by the ringed exclamation mark, in place of its state.
- **Run again** takes Send again's place when the Thread's latest Input came from a Schedule, a Caller or a Trigger. It sends a new copy of that Input at once under its original Principal, as "Run again" in the transcript does, and the row moves or stays as it does for Send again. The pill carries the label alone, with no glyph.
- **Answer** opens the waiting slip without leaving the open Thread: in a popover at desktop width, in a bottom sheet on a phone. While the slip is showing, the pill stays pressed: `control-pressed` fill, a 1.5px `ink` edge, and the same label. Clicking or tapping outside the slip, or pressing Escape, closes it and releases the pill. Focus moves into the slip when it opens and returns to the pill when it closes.

The slip inside the popover or sheet is the same slip as in the Thread, with the same anatomy, controls, and copy. Answering it closes the popover or sheet, and the Thread's transcript shows the answer as a fold.

#### The popover

At desktop width, the slip opens as a popover 344px wide, to the right of its row, over the Thread page's left edge. It sits on `slip` with `--radius-md` corners and 18px by 20px padding. It is at most the window's height less 48px. It has one 1px `edge-control` edge and a pointer at its left that points at the pressed pill, drawn with the same edge. It casts no shadow. The open Thread stays open behind it and keeps running.

#### The bottom sheet

On a phone, the slip rises from the bottom of home in a bottom sheet on `slip`, with `--radius-xl` top corners and 22px side padding. Home stays in place behind it, dimmed by `scrim`. A grabber leads the sheet: a 40px by 5px pill in `edge-control`, centered in a 30px strip. The sheet's buttons stack at full width, 50px tall and 10px apart. Dragging the sheet down, or tapping the scrim, closes it.

### Settling

A settled Thread has left the list and stays reachable under Settled. It keeps its Topic and its pin. A Thread settles in two ways:

- **The owner settles it** with Settle Thread in the Thread menu. Settle actions live only in that menu: a row, a reply, and the header carry none. A Thread with a running Run cannot be settled: the item stays in the menu, off, with its reason under it (see [The Thread menu](#the-thread-menu)).
- **A Thread settles itself** when the Run that waited for the owner’s answer to an Approval completes successfully. Any answer counts, a denial included. A Thread also settles itself when the reply to a Caller’s Request completes, with or without an answered slip, unless the owner has written in the Thread. A pinned Thread never settles itself, and neither does a chat with no answered slip, so a long-running Thread stays in the list. A failed, cut-off or stopped Run stays in Needs you. Undo keeps the Thread in the list until the owner settles it or a later Run qualifies on its own.

A settled Thread returns to its group in three ways: Undo on the settled note, Return to Threads in its Thread menu, and any new Input in it, Send again and Run again included.

When a Thread settles, a note at the foot of the list says "{label} settled." in `--text-sm` `ink`, followed by an "Undo" text action in `action` at weight 600 with a 44px hit area. A long label is cut with an ellipsis, and " settled." and Undo stay whole. Undo puts the Thread back in its group. A newer note replaces an older one. The note goes when the owner undoes it, when the Thread returns another way, and on reload. When a Thread settles itself, Undo applies only to that settling.

For Settle Thread, only the tab that settled the Thread shows the note. When a Thread settles itself, every open client shows the note at the foot of its list. Each client starts with its first list as a baseline and shows the newest automatic settling it sees after that, in event order. A background change leaves the current view open and keeps focus in place unless the focused control disappears. Then focus moves to the nearest survivor as described under [Accessibility](#accessibility). If the list is hidden, the note waits there until the owner comes back or the note goes away.

Below the note, the Settled entry ends the list: "Settled" in `--text-sm` at weight 500 in `ink-muted`, then the number of settled Threads at weight 400 with tabular figures, and a chevron. The entry is 44px tall and opens the Settled view. With no settled Threads, the entry is not shown. The note and the entry stay at the foot of the list's region while the rows scroll, so Undo is in view after settling from a long list. A Topic filter does not change the entry or its count.

At desktop width, settling the open Thread leaves it open beside the list, with no open row. When the owner uses Settle Thread while the Settled view is showing, the region returns to the list, so the note is in view. On a phone, Settle Thread returns the owner home, where the note is.

#### The Settled view

The Settled view replaces the list's content in the same place: the list's region at desktop width, home's screen on a phone. It adds no surface, tint, or edge. The open Thread stays open beside it on desktop, and on a phone home's composer stays and still starts a new Thread.

- **The top bar** begins with "‹ Threads", a text action in `action` at weight 500 whose chevron lines up with the rows' text, back to the list. When Threads need the owner, a `count` disc follows the label 7px after it, counting the Threads in Needs you, because the view hides the Needs you band. At desktop width, New Thread follows; the gear ends the bar.
- **The title** "Settled" sits under the bar in the filter row's 46px slot, at weight 600, `--text-base` at desktop width and `--text-lg` on a phone, with the number of settled Threads after it in `--text-sm` `ink-muted` at weight 400 with tabular figures.
- **Groups** sort settled Threads by when they settled, newest first, under the list's quiet headings: "Today", "Yesterday", "Earlier this week", and "Older". A group with no Threads is not shown.
- **Rows** are the list's rows. The second line is the Thread's last state, with the list's glyph and phrase: "Replied", "Reply failed", "Reply cut off", or "Reply stopped". It names no Topic. The time at the right is when the Thread settled: a clock time in Today and Yesterday, a weekday in Earlier this week, and a day and short month in Older. Settled rows carry no row action and no glyph for an Input's kind, because the time beside it would be when the Thread settled.

The view lists every settled Thread, whatever Topic filter the list had, and "‹ Threads" returns to the list as the owner left it. With no settled Threads, the view says "No settled Threads." in `ink-muted` under the title.

A settled Thread opens like any Thread, at its newest message, and its row in the Settled view becomes the open row. Its status line reads "Settled at 07:04" in the idle style, whatever its last Run's outcome; a failed, cut-off, or stopped reply keeps its fold and Send again or Run again in the transcript. On a phone, its way back returns to the Settled view and keeps the `count` disc for the Threads in Needs you.

The composer of a settled Thread is the ordinary composer. While its draft holds text or an attachment, a hint above it reads "Sending returns this Thread to Threads", led by the Return to Threads glyph at 18px in `ink-muted`, in the style of the hint on phone home. When a settled Thread returns while it is open, it stays open, and the list's region shows the list with its row open. A Topic filter stays as the owner left it: a returned Thread outside the filter stays open with no open row.

### Schedules

A Schedule's work happens out of sight, in its private execution history; only its reports reach a Thread. Schedules gives the owner the list of Schedules, each Schedule's page, its runs and its access. It follows the Settled view: it replaces the list's content in the list's region at desktop width and home's screen on a phone, with no new surface, tint or edge.

#### The way in

The list's foot holds two peer entries on one 44px row: **Schedules** at the left, led by the 16px calendar glyph with a 6px gap, and the Settled entry at the right. Both read in `--text-sm` at weight 500 in `ink-muted` and end in a chevron, so neither outranks the other. Schedules shows while the Agent has a Schedule, and also while it has none, so the owner can create one. When executions wait for the owner's answer to an Approval, a `count` disc follows "Schedules" 7px after it, counting them; it is the only count on the entry, and it goes at zero. The Settled entry keeps its count of settled Threads at weight 400 with tabular figures.

#### The list of Schedules

- **The top bar** is the Settled view's: "‹ Threads" with its `count` disc of the Threads in Needs you, which the view hides, New Thread at desktop width, and the gear.
- **The title row** has "Schedules" in the Settled title's style in the 46px filter slot, and a "+ New" text action in `action` at weight 500 at its right, which opens New Schedule.
- **Groups** use the list's quiet headings: "Needs you" first, on the `slip` band, for Schedules with an execution waiting for the owner; then "Up next" for active Schedules, soonest next firing first; then "Paused". A group with no Schedules is not shown. With no Schedules at all, the view says "No Schedules yet." in `ink-muted` under the title, and "+ New" stays.
- **Rows** are the list's rows and links. The first line is the Schedule's name, ellipsized, with the next firing at the right in `--text-sm` `ink-muted` tabular figures: a clock time today, then the weekday within a week, then a day and short month. A paused Schedule shows no time. The second line is the rule in words in `ink-muted`, led in the 18px slot by a clock for a fixed interval, a calendar for a calendar or cron rule, and a ringed pause for a paused Schedule. A row in Needs you says "Needs your approval" with the lamp instead. Paused rows carry no "Paused" suffix: the group and the glyph say it.
- At desktop width the chosen Schedule's row is the open row, and its page fills the Thread's region; opening Schedules opens the first Schedule. On a phone the list is its own screen with the new-Thread composer kept at its foot, and each page is a screen on `column` led by "‹ Schedules" or the page it came from.

#### A Schedule's page

The page sits in the reading column. Its title is the name in `--font-prose` at weight 600, at the settings title sizes, with the 44px menu button, a muted ellipsis, at the right on the title's line. Under the title one `--text-sm` `ink-muted` line, led by the rule's glyph, says the rule and the next firing: "Every hour. Next run at 11:00." or "Paused. Resume it from the menu.".

A two-column grid follows, labels in `--text-sm` `ink-muted` in a 150px column and values in `--text-base` `ink`, 14px between rows: **Action** with the approved action's display name (fixed actions only), **Destination** as a link in `action` that opens the Thread, and **Post** ("Every result" or "Findings and failures only"). Below it, 18px down, two text actions in `action` with their glyphs: **Edit Schedule** with the pen, and **Access** with the lock.

**Recent runs** follows 34px down: a heading in `--text-sm` at weight 600 and "Full history ›" in `action` at its right. Each run is one inspectable row, 2 lines tall with at least 44px of target, on a shared grid: the due time in tabular `ink-muted` figures in a 56px column, the outcome glyph in an 18px slot, then the outcome over its posting line, and a muted forward chevron at the end. Every row has the chevron, whether or not it posted. The grid is the same for every date, so times line up across days; Run history groups the rows under "Today", "Yesterday" and dates, with the list's quiet headings. It lists the newest 40 runs. While earlier runs remain, "Load earlier runs", a quiet `text-action` in `--text-sm`, closes the list 18px below the last row; it reads "Loading earlier runs…" and is disabled until the next 40 arrive, and it is gone once the first run is shown. Loading widens the list the page keeps up to date, so a refresh never repeats a run.

| Outcome                                 | Glyph                                 | First line            | Second line                                                             |
| --------------------------------------- | ------------------------------------- | --------------------- | ----------------------------------------------------------------------- |
| A result, in findings and failures mode | A flag                                | "Reported"            | "Reported at 10:04", or "Waiting to post" while its destination is busy |
| A result, in every result mode          | The ringed check                      | "Reported"            | As above                                                                |
| A quiet success                         | The ringed check                      | "Nothing to report"   | "No post"                                                               |
| A failure                               | The ringed exclamation mark, in `ink` | "Failed"              | As above                                                                |
| A cut-off write                         | The ringed exclamation mark, in `ink` | "Outcome unknown"     | As above                                                                |
| Waiting for the owner                   | The lamp with the diamond             | "Needs your approval" | "Waiting since 10:00"                                                   |
| Running                                 | The thinking dots, still              | "Running"             | "Started at 10:00"                                                      |

A run's page, "‹ Run history" above "Disk check at 10:00", leads with the outcome line and its glyph, then the grid: **Action** (display name and version), **Started**, **Finished** next to it, **Delivery** ("Waited 4 minutes for the Thread", "Posted at once", "Not posted" or "Waiting for the Thread"), and **Posted to**, the Thread the report went to when the run started, even after a move. Sections under it use `--text-sm` weight 600 headings 18px apart, with their text 4px under: **Tool result** as plain text with its line breaks, exactly as the tool returned it (only an approved call whose result the Agent read loses the line Odin added for the model about the answer), **Odin's report** as prose for Agent work, **Execution** with one sentence of what ran ("Odin ran the approved action directly. No model was called."), each tool call as a reply detail's line, and **Why it failed** for a failure. A waiting execution shows the same Approval slip as a Thread. When the Agent asks about a follow-up to a fixed action, the Execution section makes clear that the fixed action already ran. “Waiting since” gives the time of the oldest unanswered request. The owner answers here or uses Stop under the slip to end the execution. A refused Stop shows the server's sentence in the alert note under the button, flush with the column, until Stop is pressed again; the note stays when the run has ended and the button is gone. This page is where a notification for a scheduled Approval opens. The private history never opens as a Thread.

#### The menu

The menu is the Topic popover at desktop width and the bottom drawer on a phone, titled with the Schedule's name. It holds **Pause Schedule** with the ringed pause, or **Resume Schedule** with the ringed play, and **Delete Schedule** with the trash glyph, in 44px desktop or 50px phone rows. Pause and Delete each swap the menu for their confirmation in the same overlay, with one solid action and a text escape: "Pause {name}?", "You can resume it from Schedules.", **Pause Schedule** and "Keep running"; "Delete {name}?", "Future runs will stop. Past reports stay in {destination}.", **Delete Schedule** and "Keep {name}". Resume needs no confirmation. Delete keeps the private execution history in the store and every delivered report in its Thread; the Schedule and its run pages leave Schedules, and its id is never reused. Nothing is erased. Delete is refused while one of the Schedule's runs is running or waiting for the owner, so no run loses its Schedule midway. The server's sentence then shows in the confirmation's Notice. The confirmation stays open with **Delete Schedule** and the escape, and the page stays with its runs, so the owner can open the waiting run, answer or stop it, and delete again. A refused Pause or Resume shows its sentence the same way.

#### Editing

New Schedule and Edit Schedule are pages in the Settings field language: labels in `--text-sm` weight 600, 50px fields at most 408px wide, hints in `--text-sm` `ink-muted` under them, and 26px between fields. Instructions use the column's full width and grow with their text. A field that opens a page is a navigation control: the field's look with the value, a leading glyph where the value has one, and a muted forward chevron at the right.

- **Name**, then **Work**: "Ask {name}" or "Run an approved action". Agent work shows **Instructions**. An action shows **Approved action**, a navigation field reading "◇ Check disk usage, version 3" with the outlined Approval diamond, and **Report by**: "Posting the tool result" or "{name} reading the result".
- **When** opens When to run. **Destination** chooses "New dedicated Thread" (for a new Schedule) or one of the Agent's Threads. **Post** chooses "Every result" or "Findings and failures only"; only the second has the hint "Unclear results are always posted." **Access** opens Access and sums it up: "One approved action", "One tool and previous runs", "No access".
- Edit Schedule hides Save and Discard while nothing changed, as Settings does. New Schedule ends with **Create Schedule** and Discard. A refused save keeps the draft, takes the 2px `ink` edge on the field it names where it names one, and shows the alert note with the server's sentence. A Schedule changed elsewhere refuses the save and says to reopen it.

**When to run**, "‹ Edit Schedule" or "‹ New Schedule" above "When to run" and the next firing, has **Repeat** (Fixed interval, Calendar, Cron expression) with the hint "Choose a fixed interval, calendar rule or cron expression.", then the rule's fields: **Every** for an interval; **Days**, **Times** and **Time zone** for a calendar rule; **Cron expression** in mono with **Time zone** for cron, whose hint says the five fields. Every rule the store supports reads back as itself, its time zone included, so opening a saved Schedule never shows another rule.

- **Every** offers 15 minutes to 1 week and **Custom**, which adds **Minutes**, a 160px entry for any whole number of minutes, such as 90. A saved interval that is no preset opens as Custom.
- **Days** offers "Every day", "Weekdays", "Weekends", "Chosen weekdays", "Days of the month" and "A weekday of the month". Chosen weekdays shows the seven weekdays as the form's checks in two columns, 10px under Days, with at least one checked. Days of the month adds an entry for days from 1 to 31, separated by commas; a month without the day skips it. A weekday of the month adds **Which** (First to Fifth, or Last), a 160px select, and **Weekday** on one line, starting at the first Monday.
- **Times** takes 24-hour times separated by commas, such as "07:00, 12:30", and keeps the text as typed, commas and spaces included, while it is written.

An entry that cannot be saved keeps its text, marks its field invalid and says how to write it in the field's alert, such as "“7am” is not a time. Write times as HH:MM on a 24-hour clock, such as 07:00, 12:30." The draft keeps the last rule that read, Apply timing is shown but disabled until every entry reads, and Discard stays available.

After the rule's fields come **Maximum active runs**, a 160px select from 1 to 20, hinted "Runs waiting for Approval still count."; and **Missed runs**: "Run the latest only", "Skip them" or "Run each in order", hinted "Applies after downtime or at the active run limit.". The page ends with **Apply timing** and Discard.

**Access**, "‹ {Schedule}" above "Access" and a note, "Choose what {name} can use for {Schedule}." when the Agent works or "These permissions belong only to {Schedule}." for a direct report, groups independent choices. A direct report shows only **Approved action**: the action's navigation row with "◇ Once per firing, version 3" under its name, and "This Schedule posts the tool result directly. No Agent runs." When the Agent works, **Tools for {name}** lists each Connection tool by its display name, with its full name in an identifier chip on `code` 4px under the label, where a hint would sit, so two tools with one display name, or a display name that misleads, still read apart; a tool its server gives no display name shows the chip alone. The display name is isolated for bidirectional text, as in a proposal's slip. The full name is part of the checkbox's accessible name, and a disabled row keeps its chip at full contrast. Then **Context for {name}** lists **Destination Thread history**, with "Moving to another Thread turns off this access." stacked 4px under its label, **Shared memory**, and **Previous {Schedule} runs**. Each choice is a checkbox row with a 44px target: a 20px box with 5px corners and a 1.5px `edge-control` edge, checked in `action` with an `on-action` tick, its label in `--text-sm` at weight 600 in `ink`, aligned to the label's first line. Group headings are `--text-sm` weight 600. It ends with **Apply access** and Discard. The approved action's page chooses the tool from a menu that names each one as **Tools for {name}** does, sets its complete arguments in mono, and has the checkbox "Approve this exact call in advance" with the version it approves; a tool that enforces no version shows the box off with "This tool enforces no version, so it runs under your ordinary Policy."

#### Reports

A delivered report sits in its Thread at the left of the reading column, one entry gap from what surrounds it, as an Input from a Schedule does: a slip fold with the calendar glyph, "Disk check ran at 10:00", that says when the work ran. Its opened body holds the source line, "Disk check, a Schedule for every hour" with a calendar or cron rule's time zone, and then "Reported at 10:04", so the owner can tell when the work ran from when its report arrived. A direct report follows as the tool's own words in `--text-base` `ink`, plain, with its line breaks and no emphasis, and with no byline, because no model wrote it. A report the Agent wrote keeps its byline, the avatar and name, and its prose. The fold renders closed.

A Thread whose newest entry is a report says "Last report at 10:04" in the idle status line. Its row in the list shows the calendar glyph before the time and "Reported" with the ringed check, and a report ends what an earlier Run asked of the owner, so the row leaves Needs you as anything newer does. A dedicated Thread is titled with its Schedule's name.

#### A proposal in the Thread

When the Agent proposes a Schedule that needs permissions, the Thread shows one Approval slip for all of them. Its request names the Schedule and, for a fixed action, the action by its display name: "Start Disk check and run “Check disk usage” every hour?" Its detail says what will happen and where reports go. Then a small grid of what is granted, labels in `--text-sm` `ink-muted` over values in `--text-base` `ink`, 10px before the request and 4px before its explanation: **Tool** with the display name and the tool's full name in an identifier chip, **Version**, and **Arguments** as a chip with the complete arguments, in which characters are marked as in [Complete arguments](#complete-arguments); **Tools** with each granted tool on its own line, its display name then its full name in an identifier chip, as **Tool** shows the action, or the chip alone for a tool its server gives no display name, because a server chooses its display names and two Connections can give tools the same one; **History** naming the destination's history or "Previous {Schedule} runs only"; **Memory**. A last muted line says what stays off, such as "No access to other tools, earlier messages, shared memory or past runs." A display name a server chose is isolated for bidirectional text, so it cannot reorder the chip beside it. A chip in the grid is one unit on the text baseline: a name that fits moves whole to the next line, and a longer one wraps inside the chip, which keeps its padding and corners. The buttons are "Approve and start" and "Decline", 16px below. The same display name follows the action through the Schedule's page, its runs and their details.

### Starting a Thread

At desktop width with no Threads, the list says "Your Threads will appear here." under the top bar. Center a welcome in the space above the bottom composer. Stack the 36px avatar, "Start your first Thread" in the Thread title style, the muted note "Write a message below, or choose a sample to draft it.", then three outlined buttons on separate lines with 10px gaps. The samples on both layouts are "Help me plan my week", "Draft a project update", and "Talk through a decision".

With existing Threads, the empty desktop page shows the usual header with the avatar and "New Thread", an empty status line, the Topic picker and the bottom composer. The list stays visible, with no open row. No sample appears here.

At desktop width, New Thread opens an empty Thread page with its composer focused. When already there, it just focuses the field. Sending opens the new Thread, titled by the message, with the Agent thinking, and its row joins Working.

On a phone, the composer pinned at the bottom of home starts a new Thread: its placeholder reads "Message {name} to start a Thread", and while the draft holds text or an attachment, a hint above it reads "Sending starts a new Thread", led by a pen-on-square glyph. Sending opens the new Thread. The list scrolls under the composer, which sits on `list` with no fade, shadow, or hairline. The composer's focus ring is the same on home and in a Thread.

With no Threads yet, home shows "Start your first Thread" at `--text-title` in `--font-prose`, the note "Write a message below, or tap a sample to draft it.", and a few outlined sample messages. A sample fills and focuses the composer; it does not send.

### Inside a Thread on a phone

A Thread opens scrolled to its newest message, so the owner reads its bottom, and the header at the start of the transcript is seen only by scrolling all the way up. A bar pinned at the top keeps the Thread and the Agent's state in view. It is a compact echo of the header, on `column`, 84px tall, below the phone's top safe area, with `column` filling the status bar's area above it. It has no edge or shadow: an 18px fade from `column` to transparent lies under it, so the transcript reads as passing beneath the bar.

The bar has three columns: 56px, the middle, and 56px, inside 6px of padding on each side, so the middle is centered on the screen. The right column stays empty.

- **The middle** stacks, centered: the Agent's avatar at 22px, with the halo while the Agent is thinking or replying; the title on one line in `--font-prose` at `--text-title-bar` and weight 600, ending in an ellipsis, with 12px kept clear on each side; and the status line, which uses the middle's full width so the longest phrase never truncates. The status line is the header's own, with the same glyphs, phrases, and weights.
- **The way back** is a bare chevron in `ink` at the start of the left column, 7px in, in one button at least 44px by 44px. When other Threads need the owner, a `count` disc sits 1px after the chevron inside the same button: 18px tall, widening into a pill for more digits, with the number in `on-count` at `--text-xs` weight 600 and tabular figures. It counts the other Threads in Needs you, never the open one, and above nine it reads "9+". With none, the chevron stands alone, in the same place. The button's label names the count ("Threads, 2 need you").

Until the header's title at the start of the transcript has passed under the bar, the bar's middle is empty and the fade is off: only the way back shows, at the same place and height. The middle appears once the title has passed under the bar, and nothing in the bar changes size when it does.

A phone's Thread has no New Thread control: the composer on home starts a Thread.

## Agent settings

The gear opens Settings for the Agent and the browser. It follows the Settled view: it replaces the list's content with a settings index, and each section of the configuration opens alone as a plain page.

### The index

**Log out** is the index's last row, after Theme, in the row style with no second line and no forward cue, because it opens nothing. It is absent when no password is set. It acts at once: logging in again undoes it. If it fails, the Settings alert note under the row says “Could not log out. Try again.”

The index has the Settled view's top bar ("‹ Threads" with its `count` disc, New Thread at desktop width, and the gear) and its title style, reading "Settings". While settings is open, the gear is in `ink` with nothing behind it. Six Agent rows follow, in the list's row style: Identity, Instructions, Model, Status phrases, Policy, and Callers. Each row's second line sums up its section's current value in `ink-muted` ("Odin", "claude-sonnet-5-5 on Fleet gateway", "8 phrases for thinking, replying and waiting", "3 rules · the rest by the defaults", "2 paired"), or the opening of the instructions, cut with an ellipsis.

When an Agent section has an unsaved edit, its row's second line becomes a marker in `ink` at weight 500, led by a glyph: a pen and "Edited, not saved", or the ringed exclamation mark and a refusal that names the problem, such as "Not saved, model unavailable" or "Not saved, changed elsewhere" when another device saved the section first. The marker is `ink`, not a row state's `ink-muted`, because it is work the owner has left undone. Its words are cut at their end with an ellipsis when the list is narrow, and its glyph is never cut.

At desktop width, the chosen Agent section opens as a page in the Thread's region, and its row becomes the open row; opening settings opens Identity. On a phone, the index is its own screen on `list`, with no composer, and each Agent section is a screen on `column` led by "‹ Settings".

### A section page

A section page sits in the reading column. Its title is the section's name in `--font-prose` at weight 600, at `--text-title-wide` on desktop and `--text-title` on a phone, followed by one line in `--text-sm` `ink-muted` that says what the section is for. Each field has a label in `--text-sm` at weight 600 above it and, where it helps, a hint in `--text-sm` `ink-muted` below it.

Fields use the contract's field language: `raised`, a 1.5px `edge-control` edge, `--radius-sm` corners, 50px tall, with text at `--text-base` on desktop and `--text-lg` on a phone. A value that is an identifier, such as a URL, a model name, or a variable name, is set in `--font-mono` at the same size. A field is as wide as what it holds; the instructions use the column's full width and grow with their text.

| Section        | Holds                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity       | The avatar at 56px with an outlined "Change image" button and one preview until saved, and the name with the hint "Renaming {name} keeps all your Threads."                                                                                                                                                                                                      |
| Instructions   | The instructions, as one field that grows with its text. The section's line says the Agent reads them at the start of every Run.                                                                                                                                                                                                                                 |
| Model          | Two menus, Provider in the UI font and Model in mono at the same size. Show the live model and the last successful check time when known. Keep the live model visible while checking.                                                                                                                                                                            |
| Policy         | The rules as sentences, the default rows and the Judge's recent verdicts. See [Policy](#policy).                                                                                                                                                                                                                                                                 |
| Callers        | The pairing requests that wait and the Callers, with a page for each. See [Callers](#callers).                                                                                                                                                                                                                                                                   |
| Status phrases | One row per list: `thinking`, `replying`, `waiting.approval`, `waiting.question`, `waiting.secret`, and the general `waiting` list, each labelled in words ("Thinking", "Waiting for a secret", "Waiting, in general"). At rest, a list shows its phrases drawn as the status line draws them, with its glyph, and a pen button that opens the list for editing. |

### Saving

Each Agent section saves on its own, and the Policy saves its whole table at once. Leaving an Agent section with unsaved changes keeps them as a draft, with no prompt: its row in the index keeps its marker ("Edited, not saved", or the refused marker after a refused save) until the owner saves or discards them. A section with unsaved changes shows, at its foot, a solid "Save" button and a "Discard" text action in `action`; with no changes, neither shows. A section has one solid button at most. The bar wraps with 8px between its lines, so a disabled Save's reason beside it takes the next line on a phone.

When a save is refused, the edit stays in its field, the field's edge becomes 2px `ink`, and a sentence led by the ringed exclamation mark under it says what is wrong, what to do, and what stays live: "The gateway doesn't serve claude-sonnet-9. Choose a model this key can use at this endpoint. Odin keeps using claude-sonnet-5-5." Saving Model checks the provider’s list with its configured key. The last good model stays live until the check passes and the save commits.

No save uses a toast. A check replaces Save and Discard with a disabled pill in `control-off` at the Save position, with a progress glyph and “Checking model…” for Model or “Saving…” otherwise. The index uses a still glyph in the same 18px slot as the pen. After success the actions disappear and a ringed check confirms the save under the field (“Saved at 11:42. {name} will use claude-sonnet-5-5.”). Use an 8px gap above notes and an 18px glyph slot. Keep a model id together when it fits on a line. Let longer ids wrap inside the column.

If the provider stops listing a selected model, keep its name visible as unavailable and let the owner select a replacement. A refusal marker names the problem. Re-editing the draft restores “Edited, not saved”. A local validation error before Save also keeps the edited marker. On a phone, section pages keep 22px side margins and 17px field values, identifiers included.

### Status phrases

A list open for editing shows one field per phrase, 44px tall to keep a long list compact, each with a 44px remove button, then an "Add a phrase" text action, then a preview line: "Preview" in `ink-muted`, then the focused phrase drawn as the status line draws it. A phrase longer than 30 characters cannot be saved: its field takes the 2px `ink` edge, and a sentence under it gives its length and the limit ("32 characters. Shorten it to 30 or fewer."). While any phrase is too long, Save is disabled on `control-off`, with a note beside it ("Shorten the long phrase to save."), and Discard stays live.

The three waiting lists show the slip kind's lamp. A waiting list with no phrases reads "None, so it uses the general waiting phrases". The general waiting list serves every kind, so its phrases show as plain text, with no kind's glyph. A `thinking`, `replying`, or general `waiting` list with no phrases reads "None, so it uses the built-in phrase" with the ringed exclamation mark, as a warning; it can still be saved.

### Policy

The Policy page edits the table that decides each tool call. Its line reads "What {name} may do without asking you. Where rules overlap, the most specific one decides." Under it, 30px down, come the rules, then the defaults, then Recent verdicts, each block 34px apart with a `--text-sm` weight 600 heading: "Rules", "When no rule matches" and "Recent verdicts".

**Sentences.** Each rule reads as one sentence in `--text-base` (`--text-lg` on a phone) `ink`, line height 1.5: "For {who}, {tools} {what happens}." Who is "you in chat", "any Schedule", "Disk check, a Schedule", "any Caller", "ci, a Caller", "any Trigger", or "anyone". The tools are a tool's name in `--font-mono` with no chip, or "reads", "reversible and scoped tools", "consequential tools", or "every tool". What happens is "runs without asking", "goes to the Judge", "asks you first" or "never runs", plural after a Tool class. A rule with no outcome yet reads "For you in chat, `mimir_create_task`: choose what happens." The sentence is a Collapsible trigger, at least 48px tall with 12px above and below, with a muted chevron at its right that turns when open. An open rule's sentence weighs 600. With no rules, the block says "No rules yet, so the defaults below decide every call." in `ink-muted`.

**The editor.** A rule opens in place, under its sentence, indented 20px (16px on a phone) so its fields belong to it, with 20px between them. **Who** is a Select listing "You, in chat", "Any Schedule", each Schedule by name, "Any Caller", each Caller by name, "Any Trigger" and "Anyone"; a named Principal that only the table holds joins the list. **Tool** is a combobox in the field's box with a 44px menu button inside its end. Its menu groups "Tool classes" (Any tool, Read tools, Reversible and scoped tools, Consequential tools), "Odin’s own tools", and one group per Connection, "The mimir Connection", each tool's name in mono with its Tool class at the right in `--text-sm` `ink-muted`. Typing a name the menu lacks and pressing Enter names that tool. The input is in mono while it names a tool. Its hint gives the Tool class with the glossary's term and where the tool comes from: "Reversible and scoped tool from the mimir Connection.", "Consequential tool from Odin’s own tools.", "Every read tool, from Odin or a Connection.", or "No tool by this name is offered now. The rule applies once one is." A new rule's hint adds "Choose a tool, a Tool class, or type any tool’s name." **What happens** is a radio group: Allow, "Runs without asking you."; Review, "The Judge reads each call, then lets it run or asks you."; Ask, "Each call waits for your Approval."; Deny, "Never runs. {name} is told the Policy denies it." Each label is `--text-base` weight 600 over its line in `--text-sm` `ink-muted`; the radio is a 20px circle with a 1.5px `edge-control` edge, filled in `action` with an `on-action` dot when checked, and the whole row is its 44px target. "Remove rule", a text action, ends the editor. One rule is open at a time.

**Rule markers.** A changed rule shows "Edited, not saved", and a new one "New, not saved", under its sentence: the pen in `ink`, centered on the words, in `--text-sm` weight 500 `ink`. A rule the server refused shows the ringed exclamation mark and "Not saved, rule refused", opens, and holds the server's sentence as an alert note above Remove rule.

**Workspace rules.** Odin can't check a call's Workspace yet, so a rule that names one can only restrict, everywhere. The page never suggests that such a rule grants anything, now or once its tool is offered again.

- Its sentence says what the rule can do: "For any Schedule, this rule can’t authorize `mimir_create_task`.", "For any Schedule, `mimir_create_task` goes to the Judge unless it needs your Approval or is denied.", "… asks you first unless denied." or "… never runs."
- Under the sentence, open or closed, the ringed exclamation mark leads a line in the rule marker's type that names the Workspace: "Odin can’t apply Allow to “cabin” until it can check the Workspace." or "This denial applies everywhere until Odin can check the Workspace “cabin”.", with "review requirement" or "Approval requirement" for the other two.
- In its editor, each outcome's line gives the restriction instead: Allow, "Grants no extra access. Other rules and defaults still decide."; Review, "Requires Judge review everywhere unless the call already needs your Approval or is denied."; Ask, "Requires your Approval everywhere unless the call is denied."; Deny, "Blocks the call everywhere." The hint for a tool not offered now is only "No tool by this name is offered now."
- While the table holds such a rule, the page's line drops its sentence about the most specific rule, "When no rule matches" becomes "Defaults", and its hint reads "When no rule without a Workspace matches, Odin starts with these defaults. Workspace rules can only make them stricter."

These exceptions go when Odin can tell which Workspace a call belongs to.

**The unreadable-rule block.** A rule the setup file brought in that the server can't read sits above the rules on the column, with no surface of its own: a heading with the ringed exclamation mark, "Rule 4 from the setup file can’t be read" in `--text-base` weight 600; what is wrong in the glossary's terms, "It names the Tool class “destructive”, which is not read, reversible and scoped, or consequential."; the rule as written in a `code` chip in mono; and "Until you fix it, calls that would run or go to the Judge ask you first, except reads in your chats and Schedules. Direct calls are refused. Denied calls stay denied." in `--text-sm`. Then an outlined "Remove it" and a "Replace it with a rule" text action, 12px down. Removing it leaves one line in its place until Save: the pen, "Rule 4 from the setup file goes when you save." in `--text-sm` weight 500 `ink`, and "Undo" at the right. Replace also opens a new rule. While the block stays, Save is off with "Remove or replace rule 4 to save." beside it.

**The defaults.** "When no rule matches" has the hint "Odin’s defaults decide. Any rule above outranks them, and they can’t be edited." and one sentence per Principal in `--text-base` `ink-muted`, 8px apart: "For you in chat, reads and reversible and scoped tools run; consequential tools go to the Judge." They are not controls.

**Saving.** The page follows [Saving](#saving) with one Save and Discard for the whole table, under "+ Add a rule". Save is off on `control-off` while a rule has no outcome, with "Choose what happens for `mimir_create_task` to save." beside it. A save another device made first refuses this one: the draft stays, an alert note above the bar says "Not saved. Another device saved the Policy after you opened it, and its rules are in force. Note your changes, choose Discard to load its rules, then make them again.", and Save stays off while Discard stays live. "Saving…" and then "Saved at 11:42. The next tool call follows these rules." follow the usual pattern.

**The index row.** The Policy row's summary reads "3 rules · the rest by the defaults", or "No rules · the defaults decide". Its markers, strongest first: "Saving…" with the still glyph; a refusal with the ringed exclamation mark, "Not saved, changed elsewhere", "Not saved, rule refused" or "Not saved, server unreachable"; "Edited, not saved" with the pen; and, while the table holds a rule the server can't read, "1 rule can’t be read" with the ringed exclamation mark. Work the owner left undone outranks the lasting warning, because the warning stays on the page while the draft is the owner's to finish.

**Recent verdicts.** The hint reads "The last 20 calls the Judge read, newest first." Each verdict is a row on a `18px minmax(0, 1fr) auto` grid, 12px above and below: the ringed check for "Let it run" or the Approval diamond for "Asked you"; the tool's name in mono at `--text-sm` with the verdict in weight 600; the Judge's reason in `--text-base`; and one `--text-sm` `ink-muted` line, "In {Thread}" or "In Disk check, run at 10:00", whose source is a link in `action`, then a middle dot and "Make a rule". The line never wraps: the source is cut with an ellipsis first, and the dot and Make a rule are never cut. Both links have 44px targets that do not overlap. The time sits at the right in tabular `ink-muted`. "Make a rule" opens a new rule for the tool and the verdict's Principal, with no outcome, and moves focus to its sentence; a second press opens the same rule. With no verdicts it reads "No verdicts yet. When the Judge reads a call, its verdict shows here."

### Callers

Callers holds the projects outside Odin that can call its tools, and the requests to become one. Its line reads "Projects outside Odin that may read what Odin keeps or ask it for work. Each has its own key." Here "Odin" is the server, not the Agent. The section is a short list, and each decision has a page of its own.

**The glyph.** A pairing request shows the Caller's incoming arrow on the `lamp`, at 18px in a row and 24px on a slip, with the words "Wants to pair". It never shows a key, which means "Needs a secret".

**The list.** Each waiting request is a slip, 26px under the line: the lamp and "Wants to pair"; the proposed name as the request; "Code `K7QM-4XTD`, expires at 16:20" as the detail, with the code in a chip on `raised` and the time never split from its words; and an outlined **Review**, because it only opens the page. Then **Paired** and **Revoked**, each only when it has a Caller, as plain two-line rows with a chevron: the name at weight 500 over "3 tools, paired 12 Dec", "Requests and 3 tools, paired 12 Dec", "Requests, paired 12 Dec" or "Revoked 20 Dec" in `--text-sm` `ink-muted`. A long name wraps on a slip and is cut with an ellipsis in a row. The list ends with "To pair a project, start from a session in it. Its request shows here with a code.", or says that Odin serves no tools and how to serve one.

**The approval page.** "‹ Callers" above "Pair a Caller", then "Check that your session shows this code." in `--text-base` `ink`, the code at `--text-code` in mono at weight 600 (`--text-code-phone` on a phone), and "Asked at 16:10. Expires at 16:20." It is the largest text in the window, because matching it is what the page is for. **Name** follows 30px down, hinted "Policy rules use this name. It can’t change after you approve.", **Requests** 26px after it, and **Tools it may use** 26px after that. Requests is absent when Odin does not serve them and the Caller was not granted them, and Tools it may use when Odin serves no other tool and the Caller was granted none.

- When a Caller has the name in the field, an alert note above the field says "mimir on asgard is already paired. Approving replaces its key, so the key it uses now stops working. What it may do now is ticked.", with the first sentence at weight 600, and the button reads "Approve and replace key". A revoked Caller has no key to replace, so the note says "is already revoked. Approving gives it a new key." and the button stays "Approve". The note, the button and the starting ticks follow the name as it is typed. Once the owner changes a tick, the ticks never change by themselves. If the Caller changes after that, the first Approve is refused with "mimir on asgard changed after you chose these tools. Check the ticks, then approve again.", and the second one approves.
- The buttons are a solid **Approve** and an outlined **Decline**, which wraps under it on a narrow phone. Approve is off on `control-off` with nothing ticked, with "To approve, let it send Requests or choose a tool." beside it ("Choose at least one tool to approve." when Odin does not serve Requests), and with a name that cannot be used, which its field explains.
- After Approve the owner lands on the Caller's page, which says "Paired at 16:12. Its session has 10 minutes to collect the key." After Decline they land on the list. A refusal keeps the page with the server's sentence in an alert note. A request that expired or was answered elsewhere says so and to start again.

**Requests.** Its own section, apart from the tools, because it opens up more than any one of them. Under the heading, in `--text-sm` `ink-muted`: "A Request asks {name} to do some work and send back a reply.", its lines balanced. Then one checkbox row, "Let it send Requests", hinted "{name} answers with everything it can read: every Thread, memory, the briefs and your Connections. It asks you before it changes anything, unless a Policy rule says otherwise." The section is at most 408px wide. It starts unticked for a new Caller. A Caller that was granted Requests when Odin no longer serves them keeps the row, ticked and hinted "Odin doesn’t serve this now." Pairing again starts from what the Caller has, and the note then says "What it may do now is ticked." On a revoked Caller's page the row stays, disabled.

**The tools.** The heading's line is as tall as its text, and "Select all" keeps its 44px hit area around it. 4px under it, "What the project can read directly, without asking {name}.", and the first group 18px below. "Select all" and "Clear all" never change Requests. Checkbox rows as on [Access](#editing), at most 408px wide, in groups by what they read: **Threads**, **Memory and briefs** and **Schedules**, each headed in `--text-sm` weight 500 `ink-muted` and 18px apart. A row's label is what the tool does in words, over the tool's name in a chip. `schedule_history` is hinted "Includes what Connections were sent and what they answered.", and a granted tool Odin no longer serves "Odin doesn’t serve this now." "Select all" in `action` at `--text-sm` ends the heading's line, and reads "Clear all" once every tool is ticked.

**A Caller's page.** "‹ Callers" above the name, then "Paired 12 Dec at 09:40. Last called today at 15:52.", or "Not called yet.". Its tools follow [Saving](#saving), and Save is off with nothing ticked, with "To save, let it send Requests or choose a tool." beside it. A Caller changed elsewhere, or paired again, keeps the draft and says to choose Discard. **Key**, 36px down, says "Odin can’t show the key again. If it’s lost, pair again under the same name." over an outlined **Revoke key**, which asks "Revoke mimir on asgard’s key?" in the popover or sheet of [a Schedule's menu](#the-menu), with a solid "Revoke key" and "Keep key". A revoked Caller's page is read only: its tools stay, disabled, with no Select all and no Revoke key.

**The index row.** The Callers row's summary reads "2 paired" or "None paired". Its markers, strongest first: "Saving…"; "Not saved, change refused"; the lamp and "1 project wants to pair"; and "Edited, not saved" with the pen. A request outranks an edit because it expires. A refusal goes with its request, and an edit goes with the key of a Caller revoked elsewhere, because nothing is left to save or discard.

**On home.** A waiting request leads Needs you, before any Thread, with the proposed name, the time it was made, "Wants to pair" and the row action **Review**. The row and Review both open the approval page. The code shows only there and on the Callers list. The counts beside "‹ Threads" include it. It sends no notification, because the owner is at the session that shows the code.

## Components

The app builds these parts from ui-sdk components.

| Part                                                                                         | ui-sdk component                                                                                      |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Slip buttons, choices, Open, Send again, Run again, attach, send, Stop, and remove           | Button                                                                                                |
| "Something else…" and its free-answer field                                                  | Collapsible, with a Field and an Input                                                                |
| The secret field                                                                             | Field, with a Password Input; its note is the Field's description                                     |
| The reveal toggle                                                                            | Toggle, with a visible pressed state                                                                  |
| The slip fold and the byline fold                                                            | Collapsible trigger, in two variants                                                                  |
| Show all and Show less on a cut argument, and the count of arguments below                   | Button styled as a text action, with `aria-expanded` on the first two                                 |
| The fold of an Input from a Schedule, a Caller or a Trigger                                  | The slip fold's Collapsible trigger; its source name truncates, and its verb, time and chevron do not |
| The way back in a Thread on a phone, and settings                                            | Button                                                                                                |
| Row actions, New Thread in the top bar, and Undo                                             | Button; a row action shows its pressed state through `aria-expanded`                                  |
| Rename Thread, Settle Thread and Return to Threads in the Thread menu                        | Button; Settle Thread is `aria-disabled` while a Run is running, so its reason stays readable         |
| Rename Thread's title field                                                                  | Field, with a Textarea that grows to three lines                                                      |
| Save title and Discard in Rename Thread                                                      | Button                                                                                                |
| Slip and Topic popovers on desktop                                                           | Popover with its trigger                                                                              |
| Slip and Topic sheets on a phone                                                             | Drawer from the bottom edge                                                                           |
| A row in the list, the Settled entry, and the Settled view's way back                        | A plain link; no ui-sdk component                                                                     |
| The composer's message field                                                                 | Field, with a Textarea                                                                                |
| Settings fields: the name, the highlight, the instructions, and each phrase                  | Field, with an Input, or a Textarea for the instructions; a hint is the Field's description           |
| Provider and Model menus                                                                     | Field with a Select                                                                                   |
| Save, Discard, Change image, a phrase list's pen, remove, and Add a phrase                   | Button                                                                                                |
| Theme choices, Use, Reset to default                                                         | Button                                                                                                |
| A row in the settings index                                                                  | A plain link; no ui-sdk component                                                                     |
| A Policy rule's sentence and its editor                                                      | Collapsible, its trigger the sentence                                                                 |
| Who in a Policy rule                                                                         | Field with a Select                                                                                   |
| Tool in a Policy rule                                                                        | Field with a Combobox that takes a typed name (`allowCustomValue`), grouped, with a menu Trigger      |
| What happens in a Policy rule                                                                | Field with a Radio Group; each choice a Field with its label and description                          |
| Add a rule, Remove rule, Remove it, Replace it with a rule, Undo and Make a rule             | Button                                                                                                |
| A verdict's source and an Approval fold's "Make a rule for this tool"                        | A plain link; no ui-sdk component                                                                     |
| Review on a pairing request, Approve, Decline, Select all, Clear all and Revoke key          | Button                                                                                                |
| A Caller's name while it pairs                                                               | Field, with an Input                                                                                  |
| A Caller's tools                                                                             | The checkbox row Access uses, its label the tool's words over its name in a chip                      |
| Revoke key's confirmation                                                                    | Popover on desktop, Drawer on a phone, with Buttons, as the Schedule menu's                           |
| A Caller's row on the Callers page                                                           | A plain link; no ui-sdk component                                                                     |
| The Schedules entry and a row in the list of Schedules or in Recent runs and Run history     | A plain link; no ui-sdk component                                                                     |
| New, Full history, Edit Schedule and Access text actions                                     | Plain links styled as text actions                                                                    |
| Load earlier runs                                                                            | Button styled as a text action                                                                        |
| Schedule fields: Name, Instructions, Arguments, Cron expression                              | Field, with an Input, or a Textarea that grows for Instructions and Arguments                         |
| Tool, Which and Weekday                                                                      | Field with a Select                                                                                   |
| Minutes, Days of the month, Times and Time zone                                              | Field with an Input                                                                                   |
| Work, Report by, Destination, Post, Repeat, Every, Days, Maximum active runs and Missed runs | Field with a Select                                                                                   |
| When, Access and Approved action navigation fields                                           | A plain link styled as a field, with a forward chevron                                                |
| Chosen weekdays, Access choices and "Approve this exact call in advance"                     | Checkbox in a Field, with a 20px box and 5px corners (`--radius-check`). The whole row is its target. |
| The Schedule menu, Pause Schedule, Resume Schedule, Delete Schedule and their confirmations  | Popover on desktop, Drawer on a phone, with Buttons                                                   |
| Create Schedule, Save, Apply timing, Apply access and Discard                                | Button                                                                                                |
| A report's fold                                                                              | The slip fold's Collapsible trigger                                                                   |

The app does not use toasts. An outcome shows in the transcript, as a fold or a reply, and settling shows as the note at the foot of the list.

## Accessibility

- A list drawn without markers carries `role="list"`, because WebKit stops announcing it as a list otherwise. Tailwind's base styles remove the markers from every list, so this covers each `ul` and `ol` the app writes, and the bulleted lists in a reply, whose dots are drawn.
- Text meets 4.5:1 against its surface. Whatever carries a control's meaning or state meets 3:1: control edges, glyphs, focus rings, and a state's edge or fill when the state rests on it alone. A quiet tone may add to a state that another cue carries: the pressed row action's fill adds to its `ink` edge, and the open row's `column` tone adds to its label's weight 600.
- Keyboard focus shows a 2px `focus` ring with a soft `focus-halo` around it.
- Motion (the status glyphs, the halo, and the caret) stops when the user prefers reduced motion. Each state still reads in a still frame.
- A popover or bottom sheet takes focus when it opens, closes on Escape, and returns focus to the control that opened it.
- When a control the owner used disappears, focus moves to the nearest survivor: after answering from a row, to that Thread's row if it stays in the list, otherwise to the next row, otherwise to the list's top bar, because a group's heading goes with its last Thread. After Settle Thread, focus returns to the Thread menu's button at desktop width, and on a phone to Undo in the settled note. After Return to Threads, focus returns to the Thread menu's button on both layouts. Rename Thread moves focus to the title field with the title selected; Save title and Discard return it to Rename Thread in the menu, and outside press or Escape to the Thread menu's button. After Undo, focus moves to the returned Thread's row when the list shows it, otherwise to the list's top bar.
- Meaning never rests on color alone: a slip's kind is its glyph and heading, and its state is its shape (open slip or fold) and its sentence. An Input's kind is its glyph, its fold's sentence, and its source line; a row's kind glyph has a text alternative that names the kind ("from a Schedule", "from a Caller", "from a Trigger").
