# SRP Citations

The companion plugin for the [Saint Red Paper](https://github.com/saint0721/saint-red-paper) theme. It reads your notes and adds the paper features a theme cannot do on its own: citations you can follow, numbered captions and boxes, and cross-references that always show the current number.

![A captioned table, a figure with its caption, and a numbered research question box](assets/figures-light.png)

## Why a separate plugin

An Obsidian theme is CSS only: it can style the page, but it cannot read the note. Knowing that a line starting with `Table:` is a caption, that `@tab:pilot` means the second table, or which reference `[3]` points to takes code. Saint Red Paper does the styling; SRP Citations marks what the theme styles.

The plugin is written for notes that AI agents draft and people check: every claim should be easy to trace, and every table, figure, and hypothesis should carry a number you can refer to.

## What it does

| You write | You get |
| --- | --- |
| `[3]`, `[1, 2]`, `[3–5]` | Citation numbers in the link color in Live Preview, reading view, and PDF; click to jump to the reference, hover to preview it |
| `Table: caption {#tab:name}`, a blank line, then the table | A centered, numbered table title (`Table 1. caption`) |
| An image in a one-cell table with `Figure: caption {#fig:name}` below it | A centered figure with a numbered caption |
| `![[image.png\|caption]]` | The caption under the image |
| `> [!hypothesis] Title {#hyp:name}`, `> [!definition]`, `> [!rq]` | Boxes numbered per kind: `Hypothesis 1.`, `Definition 1.`, `Research Question 1.` |
| `@tab:name`, `@fig:name`, `@hyp:name` in the text | The current number, for example `Table 1`; an unknown name shows in red |
| `\[n\]` entries under `## References`, one per line | A paper-style reference list with a hanging indent, in Live Preview too |
| A leading `# Title` and an `updated` (or `date`, `created`) property | The date under the paper title in PDF export |

Korean captions work the same way: `표: 설명`, `그림: 설명`, and a reference list under `## 참고문헌` or `## 출처`.

Only tables with a caption are numbered, as with LaTeX `\caption`; a note's opening overview table stays unnumbered.

### Commands and status bar

- **Renumber citations by first appearance**: renumbers `[n]` in the text by first appearance and reorders the reference list to match; uncited entries move to the end, and numbers that are not in the list are left alone.
- **Estimate PDF pages**: the status bar shows `PDF ≈ n p`, the estimated page count without the reference list, using your PDF export page size and scale. Click it to recount. It runs a little low, because page breaks before headings and tables are not counted.

## PDF export

Turn on the Academic options in `Settings -> Style Settings -> Saint Red Paper` (numbering, paper title, and so on) and export with Obsidian's own **Export to PDF**.

![Two exported PDF pages with a centered title and date, numbered sections, captions, and boxes](assets/pdf-export.png)

## Requirements

- The [Saint Red Paper](https://github.com/saint0721/saint-red-paper) theme. The plugin only adds classes and numbers; the theme draws them. With another theme, citations and references still work but look plain.
- Obsidian `1.4.0` or later. No network access, no telemetry, nothing stored outside your vault.

## Install

From Obsidian: `Settings -> Community plugins -> Browse`, search for **SRP Citations**, install, and enable it.

Manually: download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/saint0721/srp-citations/releases/latest) into `.obsidian/plugins/srp-citations/` in your vault, then enable the plugin in `Settings -> Community plugins`.

## License

MIT
