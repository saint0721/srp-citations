# SRP Citations

Paper-style citations, captions, and cross-references for Obsidian notes. Write plain Markdown, and the plugin makes citation numbers clickable, numbers your tables, figures, and hypothesis boxes, and keeps every `@tab:` / `@fig:` / `@hyp:` reference pointing at the right number.

It was built as the companion to the [Saint Red Paper](https://github.com/saint0721/saint-red-paper) theme and looks its best there, but it works with any theme.

![A captioned table, a figure with its caption, and a numbered research question box](assets/figures-light.png)

## Written for notes that AI drafts and people check

More and more research notes, reports, and plans are drafted by AI agents. The person reading them needs to see quickly what a note claims and what supports it. SRP Citations makes that structure visible: every citation leads to its source, and every table, figure, and hypothesis carries a number you can point to. The conventions are plain Markdown, so an agent can follow them from a few lines of instructions.

## Works with any theme

With Saint Red Paper, the theme draws everything in its paper style and its Style Settings control the numbering. With any other theme, the plugin's own stylesheet takes over, using Obsidian's color variables, so captions, numbers, and references fit the theme you already use.

![The same note in Obsidian's default theme: numbered hypothesis box, table caption, and cross-references](assets/any-theme.png)

## What it does

| You write | You get |
| --- | --- |
| `[3]`, `[1, 2]`, `[3–5]` | Citation numbers in the link color in Live Preview, reading view, and PDF; click to jump to the reference, hover to preview it |
| `Table: caption {#tab:name}`, a blank line, then the table | A centered, numbered table title (`Table 1. caption`); in PDF, with Saint Red Paper, a table up to a page long moves whole to the next page with its caption, and a longer one breaks with its header repeated |
| An image in a one-cell table with `Figure: caption {#fig:name}` below it | A centered figure with a numbered caption |
| `![[image.png\|caption]]` | The caption under the image |
| `> [!hypothesis] Title {#hyp:name}`, `> [!definition]`, `> [!rq]` | Boxes numbered per kind: `Hypothesis 1.`, `Definition 1.`, `Research Question 1.` |
| A display equation with `% {#eq:name}` inside it: `$$ E = mc^2 % {#eq:energy} $$` | The equation number on the right, `(1)`; equations without a label stay unnumbered |
| `@tab:name`, `@fig:name`, `@hyp:name`, `@eq:name` in the text | The current number, for example `Table 1` or `Eq. (1)`; an unknown name shows in red |
| `\[n\]` entries under `## References`, one per line | A paper-style reference list with a hanging indent, in Live Preview too |
| A leading `# Title` and an `updated` (or `date`, `created`) property | The date under the paper title in PDF export |

Korean notes work the same way: the Korean words for Table, Figure, and References are recognized too.

Only tables with a caption are numbered, as with LaTeX `\caption`; a note's opening overview table stays unnumbered.

### Commands and status bar

- **Renumber citations by first appearance**: renumbers `[n]` in the text by first appearance and reorders the reference list to match; uncited entries move to the end, and numbers that are not in the list are left alone.
- **Estimate PDF pages**: the status bar shows `PDF ≈ n p`, the estimated page count without the reference list, using your PDF export page size and scale. Click it to recount. It runs a little low, because page breaks before headings and tables are not counted. With Writing Tracker on, which shows pages per section in its panel, the status bar stays empty; the command still counts.

### Equations

Only labelled equations are numbered, as with LaTeX's `equation` versus `equation*`. Put the label in a TeX comment inside the block, so it never shows and the formula stays valid LaTeX:

```
$$
E = mc^2 % {#eq:energy}
$$
```

Obsidian's math renderer rejects `\label`, and text after the closing `$$` breaks the block, which is why the label is a comment. The number shows in reading view, Live Preview, and PDF; `@eq:energy` reads `Eq. (1)` (with Saint Red Paper, the word comes from Style Settings).

### LaTeX

- **Copy note as LaTeX**: the body, ready to paste into a paper.
- **Copy note as a LaTeX document**: the same with a preamble (`amsthm`, `booktabs`, `graphicx`, `hyperref`, `cleveref`; `kotex` when the note has Korean text), for XeLaTeX.

What becomes what: `[n]` → `\cite{key}` with BibTeX keys (below); captioned tables → `table` with `booktabs` rules, `\caption`, and `\label`; figures → `figure` with `\includegraphics` (file name only: copy the images next to the `.tex`; a comment keeps each image's place in the vault); wide tables → `tabularx` with wrapping columns; long URLs break (`xurl`); `> [!definition]`, `> [!hypothesis]`, `> [!rq]` → numbered theorem environments; labelled equations → `equation` with `\label`; `@tab:name` and the others → `\cref`; `## Heading` → `\section` (hand-written numbers dropped); footnotes → `\footnote`. The cross-reference words (Table, Eq., Hypothesis ...) follow your labels, so the PDF reads the same as the note.

**BibTeX keys.** Each `\[n\]` reference gets a key, in this order:

1. **Your paper's `.bib`**: set it in Settings → SRP Citations → BibTeX file, or per note with a `bibliography` property (`~/papers/main.bib`). A reference with the same DOI or title keeps the key the paper already uses, and no new entry is made for it.
2. **Zotero** (the library source above, asked quietly): its citation key if it has one, else `family` + `year` + first title word (`vaswani2017attention`), with an entry built from the item.
3. **The reference line itself**: a `@misc` entry holding its text.

- **Copy BibTeX entries missing from the .bib**: the entries from 2 and 3, to append to your `.bib`.
- The LaTeX document carries every entry it needs in `filecontents` and ends with `\bibliography`, so the one file compiles on its own (`latexmk -xelatex`); the body leaves the list to your paper's `\bibliography`.

### Document formats

With Saint Red Paper's PDF formats (`cssclasses: [ieee]` or `[thesis]` in a note's properties), numbering follows the format in captions and cross-references:

- `ieee`: `Table I`, `Fig. 1`; **Copy note as a LaTeX document** makes an IEEEtran journal paper (`\documentclass[journal]{IEEEtran}`, Times under XeLaTeX too).
- `thesis`: tables and figures numbered per chapter, each `##` heading a chapter: `<Table 1-1>`, `<Figure 2-1>`, with your Table and Figure labels.

## Checking references

Command **Check references against the library**: every `\[n\]` entry is looked up in your paper's `.bib` (the same BibTeX file setting or `bibliography` property as above) and in your Zotero library (the app or the CSL JSON file), by DOI or title. A window lists:

- **Not in the library**: in neither, so check that the work exists and the details are right. This is the first thing to look at in a note an AI drafted.
- **Check**: found, but the year or the first author differs from the library.

Click an entry to jump to its line. Nothing in the note changes.

## Citing from Zotero

Command **Insert citation from Zotero**: search your library by title, author, or year and pick an item. If the note's reference list already has it (same DOI or title), its number is inserted; otherwise the next number is inserted and a new entry is added at the end of the reference list, written `\[n\] Author, title, venue, year.` (a web page as a link on that text). A note without a reference section gets one, with `---` above it.

Where the items come from (Settings → SRP Citations):

- **Zotero app** (default): the Zotero app on this computer, through its local API. In Zotero, turn on *Settings → Advanced → Allow other applications on this computer to communicate with Zotero*, and keep Zotero open.
- **CSL JSON file**: a library export in your vault (Zotero: *File → Export Library… → CSL JSON*). Also used when Zotero is not running. Works on mobile.

## PDF export

Export with Obsidian's own **Export to PDF**. Captions and boxes keep their numbers in the PDF. With Saint Red Paper, turn on the Academic options in `Settings -> Style Settings -> Saint Red Paper` for numbered sections, a centered title with the note's date, and other paper options.

![Two exported PDF pages with a centered title and date, numbered sections, captions, and boxes](assets/pdf-export.png)

## Requirements and privacy

- Obsidian `1.4.0` or later. It uses no desktop-only APIs, so it is not limited to desktop.
- Any theme; [Saint Red Paper](https://github.com/saint0721/saint-red-paper) is recommended for the full paper look and its numbering and label options.
- Network: only when you insert a citation, check references, or copy a note as LaTeX or BibTeX, with the Zotero app as the source, the plugin asks Zotero on this computer (`http://127.0.0.1:23119`) for your library. Nothing leaves your computer. No telemetry.
- Files outside the vault: only the `.bib` you name in the settings or a note's `bibliography` property, read when you run the reference check or a LaTeX or BibTeX command (desktop app).
- Stored: the three Zotero settings above, in the plugin's own settings file. The only command that changes a note is **Renumber citations**, which you run yourself and can undo. The LaTeX and BibTeX commands only write to the clipboard; they read the `.bib` you point them to.

## Install

From Obsidian: `Settings -> Community plugins -> Browse`, search for **SRP Citations**, install, and enable it.

Manually: download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/saint0721/srp-citations/releases/latest) into `.obsidian/plugins/srp-citations/` in your vault, then enable the plugin in `Settings -> Community plugins`.

## License

MIT
