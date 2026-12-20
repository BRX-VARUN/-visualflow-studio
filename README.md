# VisualFlow Studio — Code ⇄ Flowchart ⇄ Algorithm

Three editable views of one program. Type in any of them and the other two
follow. Then run it: the Code tab is a real editor with syntax colour, an input
queue, errors on the line that caused them, and a step-through that lights up
the flowchart as it goes (§7).

```bash
start.bat
```

That's the whole install. `start.bat` serves the folder on `http://localhost:8765`
and opens it in Chrome. No npm, no build step, no internet.

---

## 1. What "bidirectional" actually means here

Most converters are pipelines: code goes in, a picture comes out, and if you want
to change the picture you go back and edit the code. VisualFlow Studio isn't a pipeline.

There is **one** data structure — a tree of statements (the IR) — and the three
tabs are three *projections* of it:

```
              ┌──────────── IR ────────────┐
              │  [{type:'if', text:'n>10', │
              │    then:[…], else:[…]}, …] │
              └────┬──────────┬────────┬───┘
                   │          │        │
                Code      Flowchart  Algorithm
```

Edit the Code tab → it is parsed into the IR → the flowchart and the algorithm
are redrawn from the IR. Edit the Algorithm tab → same thing, other direction.
Drag/retype/insert/delete in the flowchart → the IR is mutated in place → both
text views are regenerated. Six directions, one round trip each, no pairwise
converters.

### The one rule that makes it usable

Whichever view you are typing in is the **origin**, and the origin is never
rewritten from the IR while you're in it.

Without this rule the app would reformat your half-typed line on every keystroke
and stamp your caret to position 0. With it, you can type `1. 7. 99.` as your
step numbers in the Algorithm tab, get a perfectly correct flowchart, and still
see `7.` where you typed it. The generator only touches the *other* two views.

A corollary: if you write non-canonical text (`IF x > 0 THEN`), it stays as you
wrote it until you leave and come back. Switch tabs and return and you'll see the
canonical form (`If x > 0:`). Both parse to the same IR, so nothing is lost.

### Parse errors don't blink the diagram out

While a line is mid-edit it is usually invalid. On a parse failure VisualFlow Studio keeps
the **last good IR**, marks the offending line number red in the gutter, and puts
`Line 4: …` in the status bar. The flowchart stays on screen showing the last
thing that made sense.

---

## 2. The text language

It's deliberately close to pseudocode you'd write by hand — English keywords,
Python-style indentation, colons optional.

**Indentation carries nesting. Nothing else does.** Tabs count as 4 spaces.
`end if` / `fi` / `done` / `}` are swallowed as noise if you're used to typing
them, so pasting from another dialect mostly just works.

```
Start
Input n
Set total = 0
Set i = 1
While i <= n:
    Set total = total + i
    Set i = i + 1
Display total
End
```

You can drop the `Set` — a bare `total = 0` parses to exactly the same thing.
The generator puts it back, because that's the canonical form.

### Statements

| You write | Meaning | Also accepted |
|---|---|---|
| `Start` | start | `Begin` |
| `End` | end | `Stop`, `Halt`, `Terminate` |
| `Input n` | input | `Read`, `Get`, `Accept`, `Prompt`, `Prompt for` |
| `Manual input name` | input, drawn as manual-input | |
| `Output x` | output | `Print`, `Write`, `Puts`, `Echo` |
| `Display x` | output, drawn as a display screen | `Show` |
| `If x > 0:` | if | `if x > 0 then`, bare `if x > 0` |
| `Else if x < 0:` | else-if chain | `elif`, `elsif`, `elseif` |
| `Else:` | else | `Otherwise` |
| `While i < n:` | while | `while i < n do`, `repeat while …` |
| `For i = 1 to n:` | for | `for each …`, `for … do`, `loop …`, `foreach …` |
| `Do:` … `Until i > n` | do-until | `Repeat:` … `While i <= n` |
| `Call process(x)` | subroutine | `Invoke`, `Perform`, `Execute` |
| `Return x` | return | `Give back x` |
| `Break` | break | `Exit loop` |
| `Continue` | continue | `Next` |
| `# note` | comment | `// note`, `-- note` |
| `total = 0` | process / assignment | `Set`, `Let`, `Assign`, `Compute` — generated back as `Set total = 0` |
| anything else | process | |

Rules are tried in order and a plain process is the last resort, so an
unrecognised line becomes a rectangle rather than an error. The only way to get a
parse error is structural — an `Else` with no `If`, a `Do` with no closer, an
indent that jumps two levels at once.

### `Do` / `Until` vs `Do` / `While`

Both are the same node type; the closer's keyword is remembered so it
regenerates as you wrote it.

```
Do:
    Input choice
    Call handle(choice)
Until choice == 0
```

### The Algorithm view is the same grammar

`parseAlgorithm` is exactly `stripNumbering` + `parseCode`. Step numbers are
**decorative** — they're stripped on the way in and regenerated on the way out.
Nesting comes from the indentation, so numbering can be as wrong as you like:

```
1.  Start
7.  Input n
99. If n > 10:
3.1     Display "big"
1.  Else:
4.      Display "small"
```

…parses identically to the properly-numbered version, and regenerates as
`1. / 2. / 3. / 3.1 / 3.2 / …`.

---

## 3. All 30 flowchart symbols

The trick to supporting the full ANSI/ISO symbol set without inventing 30 new
semantics: **`type` and `symbol` are separate fields.**

- `type` — what the statement *does*. 14 of them. Drives code generation,
  nesting, and edge routing.
- `symbol` — what it *looks like*. 30 of them. Drives nothing but the shape.

So a `database` symbol on a `process` statement still generates `total = 0` in
Python. It just draws as a cylinder.

### Applying a symbol

Click any shape in the **Symbols** palette (right-hand panel, Flowchart tab) to
apply it to the selected node — or with nothing selected, to append a new
statement using it. In text, prefix the line with `@name`:

```
@database Save record to users
@offpage End
@loop_limit While i < n:
```

**The `@` prefix only overrides the drawing.** Its remainder is re-classified
through the normal grammar, so `@offpage End` is still a real end statement and
`@loop_limit While i < n:` still opens a real loop with a real body. This is why
30 shapes cost 30 table entries and no new parser rules.

| Group | Symbols |
|---|---|
| **Core** | `@terminator` `@process` `@decision` `@data` `@subroutine` `@preparation` |
| **Input / Output** | `@manual_input` `@manual_operation` `@display` `@document` `@multidocument` `@card` `@punched_tape` |
| **Storage** | `@database` `@direct_access` `@internal_storage` `@stored_data` `@manual_file` |
| **Connectors** | `@connector` `@offpage` `@merge` `@extract` `@or` `@summing` |
| **Processing** | `@collate` `@sort` `@loop_limit` `@delay` `@alternate` |
| **Annotation** | `@annotation` |

Six of these carry no text at all (`@or`, `@merge`, `@extract`, `@summing`,
`@collate`, `@connector` used bare) and regenerate as just `@or` — no trailing
space, so they round-trip exactly.

Load the **Symbol tour (every shape)** example from the dropdown to see all 30
drawn at once.

### Default symbols

Every type has a default symbol, and the default is never written out. `Input n`
means `@data Input n`, so the escape only appears when you've actually chosen
something non-default. Two pairs read better as keywords and are special-cased
in the generator: `output|display` → `Display x`, `input|manual_input` →
`Manual input x`.

---

## 4. Editing the flowchart directly

Click a shape to select it. The **Inspector** panel gives you:

- **Text** — live, debounced; both text views regenerate as you type
- **Meaning** — change the statement's `type`. Children are preserved: switching
  `if` → `while` moves the `then` block into `body`; switching to a type with no
  blocks splices the children into the parent right after the node rather than
  dropping them (and tells you it did)
- **Symbol** — change the drawing only
- **Until / While** — for do-loops, which keyword the closer uses
- **Move up / Move down / Duplicate / Delete** — Delete confirms when the node
  has children; `Start`/`End` refuse
- **Insert new statement: Before / After / Inside** — *Inside* on a leaf falls
  back to *After* with a note

### Keyboard

| Key | |
|---|---|
| `1` `2` `3` | Code / Flowchart / Algorithm |
| `Delete` | delete selection |
| `Alt` + `↑` `↓` | move selection |
| `Esc` | deselect |
| `+` `-` `0` | zoom in / out / reset |
| `Tab` / `Shift+Tab` | indent / outdent (works on a selected range) |
| `Enter` | keeps your indent, adds a level after a line ending in `:` |

Tab and Enter go through `document.execCommand('insertText')` so the browser's
native undo stack survives — `Ctrl+Z` works normally in the text views.

### Canvas

Drag to pan. `Ctrl`/`Cmd` + wheel zooms at the pointer. Plain wheel pans. **Fit**
sizes the diagram to the viewport. A drag past 4px suppresses the click, so
panning never accidentally selects a shape.

---

## 5. Layout

No positions are stored anywhere. The IR has no coordinates — layout is
recomputed from the tree on every change, which is what makes structural edits
from any of the three views land in a sane diagram.

The main flow runs down `x = 0`. Each sub-layout reports its own `minX`/`maxX`,
and the parent parks branch columns *outside* those bounds, so nested
if-inside-loop-inside-if can't overlap. Blocks that end in `return`/`break`/
`continue`/`End` are `terminated` — their `exit` is `null`, so no merge line is
drawn from a branch that can't fall through.

Loop back-edges are drawn in orange and route down the left; the exit route
leaves to the right.

---

## 6. Export

**Code** and **Algorithm** tabs: `Copy` and `Download` give you the text as
shown. **Flowchart** tab: `Save SVG` writes a standalone file with the palette
inlined (so it looks the same outside the app), and `Save PNG` rasterises it at
2× on a white background.

The **Export as** dropdown generates real source in **Python**, **JavaScript /
TypeScript**, **Java**, **Dart**, or **C++**.

> Exports are **one way**. `genCode`/`genAlgorithm` round-trip; the five
> languages don't parse back. That's deliberate — accepting real Java would mean
> shipping a Java parser, and the canonical language is the thing that's
> guaranteed to survive a trip through the IR unchanged.

---

## 7. Running code

The **Code** tab is a working editor with three language modes, and a run panel
docked beside it.

| Mode | The text is | The flowchart is |
|---|---|---|
| **Pseudocode** | the canonical language of §2 | **two-way** — edit either side |
| **JavaScript** | real JavaScript | **read-only** — drawn from the source |
| **Python** | a working subset of Python | **read-only** — drawn from the source |

Each mode keeps its own buffer, so switching language never loses what you
typed. In the two source modes the source is the single truth: the diagram is a
picture of it, the Algorithm tab goes read-only, and the inspector's structural
controls are disabled. Try to edit the shapes there and the app says so rather
than silently dropping the edit.

### ▶ Run

`Ctrl+Enter`, or the button. Output, notes and errors land in the **Output**
panel; every variable and its final value land in **Variables**.

**Input is a queue.** Type one value per line into the **Input** panel before
running. `Input x` (pseudocode) and `input()` / `prompt()` (source) each take
the next line. Nothing blocks and nothing pops up — a run is a single
synchronous call, which is what makes stepping a replay rather than a
suspension. If the program asks for a value the box can't supply, the run stops
and says so; leftover lines are reported as unused.

### Errors carry a line number

A syntax error is caught before anything runs, and reported as
`Line 2 — this "(" is never closed` rather than the engine's own wording. A
runtime error is reported where it happened. Either way the line gets a red
number in the gutter and a red band in the editor, the read-out turns red, and
the editor scrolls to it if it's off-screen. The marks clear as soon as you
start typing — the line they pointed at has moved — while the output panel keeps
the record of the run that actually happened.

Python line numbers survive translation because the translation is
line-for-line: `n = int(input())` on line 2 becomes one JavaScript statement on
line 2, so an error at runtime blames the Python line you wrote.

### Step

`Step` runs the program, records what it did, then lets you walk it. The
scrubber, `◀`/`▶`, and the counter (`7 / 27 · line 5`) move together, and at
each step:

- the current line is banded in the editor and scrolled into view
- the matching flowchart node lights up, so you can watch the diagram execute
- output is revealed **only as far as that step had printed**
- variables show their values at that moment, with the ones that just changed
  marked

Pseudocode records a variable snapshot per step. Source modes record the line
and the output count but not a snapshot — reading every name out of a live scope
on every line would cost more than the run — so intermediate steps show the
end-of-run values with a note saying exactly that. The final step is the
finished program: full output, real end-of-run variables.

A run is bounded: 400 000 steps, 6 seconds, 4 000 output lines, 24 000 recorded
steps, 60 tracked variables. A loop that never ends is stopped and blamed on its
line instead of hanging the tab.

### Editing comforts

| Key | Does |
|---|---|
| `Ctrl+Enter` | run |
| `Ctrl+/` | comment or uncomment the selected lines |
| `Tab` / `Shift+Tab` | indent or outdent the selection |
| `Enter` | keep the indent; add one level after `:` `{` `[` `(` |
| `Ctrl+D` | duplicate the line |
| `Alt+↑` / `Alt+↓` | move the line up or down |
| `(` `[` `{` `"` `'` `` ` `` | close the pair, or wrap the selection |
| `Backspace` | inside an empty pair, take both halves |

The bracket under the caret and its partner light up together. Syntax colour is
per-mode. Both features read the same scan of the file, so what the matcher
thinks is a bracket is always what you see coloured as one — a `(` inside a
string or a comment doesn't exist to either.

`Open…` reads a file from your computer and picks the mode from its extension
(`.js` `.mjs` → JavaScript, `.py` → Python, everything else → Pseudocode). You
can also drop a file straight onto the editor. `Save` writes the current buffer
back out.

### Your code runs in this page — it is not a sandbox

`FF.run` executes your program with `new Function`, in the page, on the same
thread. There is no worker and no iframe: blob-URL workers are blocked under
`file://`, and this app is built to work from a double-clicked
`index.html`.

What that means concretely: the scope handed to your code is its own variables
plus a small builtin library (`print`, `input`, `len`, `range`, `str`, `int`,
the `Math` wrappers), and the names `document`, `window`, `fetch`,
`localStorage`, `eval` and friends are shadowed so ordinary code can't reach
them by accident. That's a courtesy, not a boundary — a determined script can
still get out, because in-page code always can.

So: this is safe for the case it's built for, which is you running code you
wrote. Don't use it to run code you don't trust, and don't paste in a snippet
you haven't read.

### Three constraints that hold the editor together

**The mirror must be metrically identical to the textarea.** The coloured layer
is a `<pre>` behind a transparent-text `<textarea>`. Every property that decides
where a glyph lands — `font`, `font-size`, `line-height`, `letter-spacing`,
`padding`, `border-width`, `white-space`, `tab-size` — is declared **once**, in
one rule that selects both layers (`css/run.css`). Split them and the colour
drifts off the text a few hundred characters in.

**The scanner must be lossless.** `FF.highlight.scan` emits every character
exactly once: concatenate the tokens and you get the input back, byte for byte,
and the mask is the same length with the same newlines. `html()` paints from it
and `mask()` blanks strings and comments from it, so one row comes out per line
and the two views can never disagree.

**One repaint per keystroke.** `app.js`'s `gutter()` owns "the text changed" —
every path that changes the Code box already lands there, so that is where the
mirror is repainted. `editor.js` deliberately does not listen for `input` at
all. Past 120 000 characters colour and matching switch themselves off and the
mirror shows plain text.




---

## 8. Files

```
index.html          markup: app bar, the views, inspector, palette, run panel
start.bat           serve on localhost + open Chrome
css/styles.css      dark chrome, light "paper" canvas (matches the export)
css/run.css         the editor stack, the mirror's metrics, the run panel
css/landing.css     the landing page
css/glass.css       the liquid-glass surface treatment

js/core.js          IR: node(), TYPES, BLOCK_KEYS, the 30 SYMBOLS, find/clone/count
js/shapes.js        one path-builder per symbol → SVG primitives
js/parse.js         canonical text → IR (parseCode, parseAlgorithm)
js/generate.js      IR → text (genCode, genAlgorithm, genExport × 5)
js/srcparse.js      real JavaScript / Python → IR, one way (parseSource, sourceToIR)
js/layout.js        IR → geometry (no stored positions)
js/render.js        geometry → live SVG + standalone SVG export
js/viewport.js      zoom and pan, for every canvas in the app

js/lang.js          the language plumbing: py2js, syntaxHint, errLine, builtins
js/run.js           FF.run — one call, one result: output, trace, vars, error
js/highlight.js     one scanner, two consumers: the mirror and the mask
js/editor.js        the comforts that make a textarea feel like an editor

js/analyze.js       a source file → what it does (for the Project tab)
js/explorer.js      the folder/zip tree
js/dfd.js           data-flow diagrams, levels 0 / 1 / 2
js/er.js            entity-relationship diagrams
js/schema.js        table and relationship discovery
js/project.js       the Project tab's shell
js/zip.js           reading a .zip without a library

js/app.js           the shell: the sync core, inspector, palette, keys, run panel
js/examples.js      9 worked examples, written in canonical form
js/landing.js       the landing page's behaviour
js/glass.js         the glass surface's pointer lighting
```

### Two implementation constraints worth knowing before you edit

**No ES modules, no `fetch()`.** Everything is a classic script hanging off
`window.FF`. This is what lets `start.bat` fall back to opening `index.html`
over `file://` when Python isn't installed — modules and `fetch` both die under
that origin.

**The live SVG must not carry `width`/`height` attributes.** An SVG with an
intrinsic size inside a flex column feeds that size into the parent's
`min-content` height, which the parent's `height: 100%` then resolves against —
a loop that latches the canvas to whatever size it happened to have first. It's
broken by `position: absolute; inset: 0` on `.canvas > svg`, and by
`syncViewBox` setting only `viewBox`. The diagram's true bounds live in
`dataset.w`/`dataset.h` for the exporter to read.

Correspondingly, `viewBox` tracks the **viewport**, not the diagram. All zoom and
pan live on the `.ff-viewport` group transform, so "100%" genuinely means one
unit = one CSS pixel.

---

## 9. Correctness

`genCode → parseCode → genCode` is a **fixed point**, and so is the algorithm
pair. Verified across all 9 examples, all 30 symbols, and 10 hand-picked awkward
cases (`@sort If/Else`, `@offpage End`, `Do`/`Until` vs `Do`/`While`, runs of
textless connector symbols, `@loop_limit` opening a real loop) — 133 assertions.
Cross-view (`code → algo → code`) is a fixed point too, and the three
deliberately-broken inputs all raise errors carrying a line number.

The examples in `js/examples.js` are stored in canonical form, i.e. byte-for-byte
what the generator produces, so any drift shows up immediately.

The editor and the runner are checked against their own three invariants: the
scanner rebuilds its input exactly, the mask is the same length with the same
newlines, and the mirror emits one row per line — for all three modes, over
input chosen to be awkward on purpose (an unterminated string, a regex
containing a `/`, a template literal spanning lines, a triple-quoted Python
string, `total // 2` as arithmetic next to `// comment` as a comment). Then the
road end to end: both seeds parse, draw, run, print the right answer, and record
a trace whose every line lands inside the file; a runtime error in either
language blames the right line; a syntax error is caught before anything runs;
and the Input queue hands out one line per read, admits to leftovers, and stops
politely when it is empty.
