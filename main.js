const { Plugin, MarkdownView, MarkdownRenderer, Component, Notice, setTooltip, SuggestModal, Modal, PluginSettingTab, Setting, requestUrl, normalizePath } = require('obsidian');
const { ViewPlugin, Decoration, WidgetType } = require('@codemirror/view');
const { RangeSetBuilder } = require('@codemirror/state');

const CITE = /\[\d+(?:\s*[,–-]\s*\d+)*\]/g;
const REF_LINE = /^(\s*(?:[-*+]\s+|\d+\.\s+)?)(\\?\[)(\d+)(\\?\])(\s*)(.*)$/;
const REF_HEADING = /^#{1,6}\s+.*(references|bibliography|참고문헌|출처)/i;
const TABLE_CAPTION = /^(\s*(?:표|Table|Tab\.)\s*[:：]\s*)(.+?)\s*$/;
const FIG_CAPTION = /^(\s*(?:그림|Figure|Fig\.)\s*[:：]\s*)(.+?)\s*$/;
const ID_TAG = /\s*\{#((?:tab|fig|box|def|hyp|rq):[^}\s]+)\}/;
const CITE_ANY = /\\?\[\d+(?:\s*[,\u2013-]\s*\d+)*\\?\]/g;
const XREF = /@((?:tab|fig|box|def|hyp|rq|eq):[\w\-.ㄱ-힝]+)/g;
// Display equations are numbered only when labelled, with a TeX comment inside the block: `$$ E = mc^2 % {#eq:energy} $$`.
// (MathJax in Obsidian rejects \label, and text after the closing `$$` breaks the block; a comment shows nowhere.)
const EQ_TAG = /\{#(eq:[^}\s]+)\}/;
// Theorem-like boxes (amsthm style): each kind is numbered on its own, and `{#box:id}` / `{#def:id}` / `{#hyp:id}` /
// `{#rq:id}` on the title line lets the text cite it with @box:id etc. (cleveref style).
const BOX_LINE = /^\s*>\s*\[!(box|definition|hypothesis|rq)\][+-]?\s*(.*)$/i;
const BOX_KIND = { box: 'box', definition: 'def', hypothesis: 'hyp', rq: 'rq' };
const BOX_LABEL = { box: ['--srp-box-label', 'Box'], def: ['--srp-definition-label', 'Definition'], hyp: ['--srp-hypothesis-label', 'Hypothesis'], rq: ['--srp-rq-label', 'Research Question'] };
const IMG_EMBED = /!\[\[([^\]|]+?\.(?:png|jpe?g|gif|svg|webp|avif|bmp))(?:\|([^\]]*))?\]\]/gi;

// ---------- shared: labels from the note text ----------

function cssLabel(name, fallback) {
  const v = getComputedStyle(document.body).getPropertyValue(name).trim().replace(/^["']|["']$/g, '');
  return v || fallback;
}
// Headings written with their own number ("1. Background", "2.1 Title", "II. Overview") skip the theme's PDF heading number.
function markNumberedHeadings(el) {
  const hs = el.matches && el.matches('h2, h3') ? [el] : Array.from(el.querySelectorAll('h2, h3'));
  for (const h of hs) if (/^\s*(\d+(\.\d+)*|[IVX]+|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+)\.?\s/.test(h.textContent)) h.classList.add('srp-numbered-heading');
}

// Numbers follow the Saint Red Paper setting; with any other theme (no body.srp-theme) they are always shown.
// A table whose cells hold image embeds is a figure laid out with a table; mark it for CSS (no :has needed).
// Its caption below it (`Figure:` or its Korean word on the next lines) is marked too, so the table can sit on the caption.
function markFigureTables(el, ctx, labels) {
  const info = ctx && ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
  const figTables = labels ? labels.figures.filter((f) => f.figTable) : [];
  let k = 0;
  for (const t of el.querySelectorAll('table')) {
    const embeds = [...t.querySelectorAll('.internal-embed')];
    if (!embeds.some((e) => /\.(png|jpe?g|gif|svg|webp|avif|bmp)$/i.test(e.getAttribute('src') || ''))) continue;
    t.classList.add('srp-figure-table');
    // reading view: the label whose table starts in this section; PDF export (no section info): the k-th one
    const f = info ? figTables.find((x) => x.line >= info.lineStart && x.line <= info.lineEnd) : figTables[k];
    k++;
    if (f && f.capInfo && !f.capInfo.above) t.classList.add('srp-cap-below');
  }
}

// Labelled display equations get their number on the math block; the stylesheet prints it as (n) on the right.
// Reading view: the equations of this section, in order; PDF export (no section info): all of them, in order.
function markEquations(el, ctx, labels) {
  const blocks = el.matches && el.matches('.math-block') ? [el] : Array.from(el.querySelectorAll('.math-block'));
  if (!blocks.length || !labels.equations) return;
  const info = ctx && ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
  const pool = info ? labels.equations.filter((e) => e.line >= info.lineStart && e.line <= info.lineEnd) : labels.equations;
  blocks.forEach((b, k) => {
    const e = pool[k];
    if (e && e.number) b.setAttribute('data-srp-eq', String(e.number));
    else b.removeAttribute('data-srp-eq');
  });
}

// A table of more than LONG_TABLE rows (about a page) is marked, with its wrappers, so the theme lets it break across PDF pages: a
// shorter table moves whole to the next page, but a long one would leave most of a page blank.
const LONG_TABLE = 30;
// A table of WIDE_TABLE columns or more is marked wide: in a two-column layout (the ieee format) it spans both columns
const WIDE_TABLE = 4;
function markLongTables(el) {
  const tables = el.matches && el.matches('table') ? [el] : Array.from(el.querySelectorAll('table'));
  for (const t of tables) {
    const long = t.rows.length > LONG_TABLE, wide = !!t.rows[0] && t.rows[0].cells.length >= WIDE_TABLE;
    // also the block right around the table: in PDF export that is a plain div, and only a block that is a direct
    // child of the two-column view can span its columns
    const host = t.parentElement && !t.parentElement.matches('.markdown-preview-view, .markdown-preview-sizer, .markdown-rendered') ? t.parentElement : null;
    for (const x of [t, t.closest('.table-wrapper'), t.closest('.el-table'), host]) if (x) { x.classList.toggle('srp-long-table', long); x.classList.toggle('srp-wide-table', wide); }
  }
}

// The citation number that opens a reference entry carries the hanging indent (a negative start margin in CSS).
function markRefNumbers(el) {
  for (const entry of el.querySelectorAll('p.srp-ref-entry, .srp-ref-list > li')) {
    const first = entry.querySelector('.srp-cite');
    if (!first) continue;
    const range = document.createRange();
    range.setStart(entry, 0);
    range.setEndBefore(first);
    if (!range.toString().trim()) first.classList.add('srp-ref-num');
  }
}

// A list under the reference heading whose entries are `[n] …` gets a class for the paper-style layout.
function markRefLists(el, ctx, labels) {
  if (!labels.refLines.size) return;
  const info = ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
  for (const list of el.querySelectorAll('ul, ol')) {
    const items = [...list.children].filter((x) => x.tagName === 'LI');
    if (!items.length) continue;
    const ok = info ? labels.refLines.has(info.lineStart) : items.every((li) => /^\s*\[\d+\]/.test(li.textContent));
    if (ok) list.classList.add('srp-ref-list');
  }
}
function numberingOn() { return !document.body.classList.contains('srp-theme') || document.body.classList.contains('srp-print-numbering'); }
// Saint Red Paper defines --srp-accent-strong (this plugin's styles.css never does); its presence tells
// the plugin to leave the drawing to the theme.
function detectTheme() {
  const on = !!getComputedStyle(document.body).getPropertyValue('--srp-accent-strong').trim();
  document.body.classList.toggle('srp-theme', on);
}
function tableLabel() { return cssLabel('--srp-table-label', 'Table'); }
function figureLabel() { return cssLabel('--srp-figure-label', 'Figure'); }
function equationLabel() { return cssLabel('--srp-equation-label', 'Eq.'); }
function splitId(text) {
  const m = ID_TAG.exec(text || '');
  return m ? { text: text.replace(ID_TAG, '').trim(), id: m[1] } : { text: (text || '').trim(), id: null };
}
function isCaptionText(alt, src) {
  return alt && alt !== src && !/^\d+(x\d+)?$/.test(alt);
}

// The note's document format from its frontmatter: `cssclasses: [ieee]` or `[thesis]` (Saint Red Paper's PDF formats).
// Read from the text itself, so reading view, Live Preview, PDF and the tests agree.
function noteFormat(lines) {
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  const fm = lines.slice(1, end < 0 ? 0 : end);
  const k = fm.findIndex((l) => /^cssclass(es)?:/.test(l));
  if (k < 0) return null;
  let vals = fm[k].replace(/^cssclass(es)?:\s*/, '');
  for (let j = k + 1; j < fm.length && /^\s*-\s+/.test(fm[j]); j++) vals += ' ' + fm[j];
  const m = /\b(ieee|thesis)\b/.exec(vals);
  return m ? m[1] : null;
}
const ROMAN = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
function roman(n) { let out = ''; for (const [v, r] of ROMAN) while (n >= v) { out += r; n -= v; } return out; }
// How a table or figure is named, by format: Table 1 (labels from the theme), Table I / Fig. 1 (ieee),
// <Table 1-1> per chapter (thesis)
function numLabel(kind, e, format) {
  const word = kind === 'tab' ? tableLabel() : figureLabel();
  if (format === 'ieee') return kind === 'tab' ? `Table ${roman(e.number)}` : `Fig. ${e.number}`;
  if (format === 'thesis' && e.chapter) return `<${word} ${e.chapter}-${e.inChapter}>`;
  return `${word} ${e.number}`;
}

// Tables and image embeds in reading order, numbered the same way the theme's PDF counters do.
function collectLabels(text) {
  const lines = text.split('\n');
  const tables = [], figures = [], boxes = [], ids = new Map(), refLines = new Set();
  const format = noteFormat(lines);
  let chapter = 0, tabInCh = 0, figInCh = 0;  // ## headings are chapters (for thesis numbering)
  let refHeading = -1;
  lines.forEach((l, i) => { if (REF_HEADING.test(l)) refHeading = i; });
  if (refHeading >= 0) {
    for (let i = refHeading + 1; i < lines.length; i++) {
      if (/^#{1,6}\s/.test(lines[i])) break;
      if (REF_LINE.test(lines[i])) refLines.add(i);
    }
  }
  let inFence = false, inFront = lines[0] === '---', offset = 0, figTableEnd = -1, claimedCap = -1;
  const bare = (k) => (lines[k] || '').replace(/^(\s*>\s?)+/, '');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineStart = offset;
    offset += raw.length + 1;
    if (inFront) { if (i > 0 && raw === '---') inFront = false; continue; }
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^##\s/.test(raw) && !REF_HEADING.test(raw)) { chapter++; tabInCh = 0; figInCh = 0; }
    const bm = BOX_LINE.exec(raw);
    if (bm) {
      const kind = BOX_KIND[bm[1].toLowerCase()];
      const { text: title, id } = splitId(bm[2]);
      const entry = { line: i, kind, number: boxes.filter((x) => x.kind === kind).length + 1, title, id };
      boxes.push(entry);
      if (id) ids.set(id, { kind, number: entry.number, title });
    }
    const line = raw.replace(/^(\s*>\s?)+/, '');
    const prev = i > 0 ? lines[i - 1].replace(/^(\s*>\s?)+/, '') : '';
    if (/^\s*\|/.test(line) && !/^\s*\|/.test(prev)) {
      let end = i;
      while (end + 1 < lines.length && /^\s*\|/.test(bare(end + 1))) end++;
      // A table that holds images is a figure laid out with a table (centered): its caption is `Figure: …`
      // directly above or below it, styled like a table caption, and it is numbered with the figures.
      if (/!\[\[[^\]]+?\.(?:png|jpe?g|gif|svg|webp|avif|bmp)/i.test(lines.slice(i, end + 1).join('\n'))) {
        let cap = null;
        for (let j = i - 1; j >= 0 && j >= i - 2; j--) {
          const mm = FIG_CAPTION.exec(bare(j));
          if (mm && j !== claimedCap) { cap = { line: j, above: true, ...splitId(mm[2]) }; break; }
          if (mm) break; // that caption already belongs to the figure above
          if (bare(j).trim()) break;
        }
        if (!cap) for (let j = end + 1; j < lines.length && j <= end + 2; j++) {
          const mm = FIG_CAPTION.exec(bare(j));
          if (mm) { cap = { line: j, above: false, ...splitId(mm[2]) }; break; }
          if (bare(j).trim()) break;
        }
        const entry = { line: i, end, number: figures.length + 1, chapter, inChapter: ++figInCh, figTable: true, caption: cap ? cap.text : '', capInfo: cap, id: cap ? cap.id : null };
        figures.push(entry);
        if (cap && cap.id) ids.set(cap.id, { kind: 'fig', number: entry.number, chapter, inChapter: entry.inChapter });
        figTableEnd = end;
        if (cap) claimedCap = cap.line;
        continue;
      }
      let cap = null;
      for (let j = i - 1; j >= 0 && j >= i - 2; j--) {
        const t = lines[j].replace(/^(\s*>\s?)+/, '');
        const m = TABLE_CAPTION.exec(t);
        if (m) { cap = { line: j, ...splitId(m[2]) }; break; }
        if (t.trim()) break;
      }
      // only a table with a caption is numbered (as with LaTeX \caption); the theme counts the same ones
      if (!cap) continue;
      const cols = line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).length;
      const entry = { line: i, number: tables.length + 1, chapter, inChapter: ++tabInCh, caption: cap, cols };
      tables.push(entry);
      if (cap && cap.id) ids.set(cap.id, { kind: 'tab', number: entry.number, chapter, inChapter: entry.inChapter });
    }
    if (i <= figTableEnd) continue;
    IMG_EMBED.lastIndex = 0;
    let m;
    while ((m = IMG_EMBED.exec(line))) {
      const src = m[1].split('/').pop();
      const alt = (m[2] || '').trim();
      const cap = isCaptionText(alt, src) ? splitId(alt) : { text: '', id: null };
      const entry = { from: lineStart + (raw.length - line.length) + m.index, number: figures.length + 1, chapter, inChapter: ++figInCh, caption: cap.text, id: cap.id };
      figures.push(entry);
      if (cap.id) ids.set(cap.id, { kind: 'fig', number: entry.number, chapter, inChapter: entry.inChapter });
    }
  }
  const equations = collectEquations(lines, ids);
  return { tables, figures, boxes, equations, ids, refLines, format };
}

// Display math (`$$ … $$`, also inside callouts and on one line) in reading order; only labelled ones get a number.
// Unlabelled ones are kept too, so the k-th rendered math block can be matched to the k-th entry.
function collectEquations(lines, ids) {
  const eqs = [];
  let inFence = false, inFront = lines[0] === '---', open = null, count = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (inFront) { if (i > 0 && raw === '---') inFront = false; continue; }
    if (!open && /^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const line = raw.replace(/^(\s*>\s?)+/, '');
    let pos = 0, k;
    while ((k = line.indexOf('$$', pos)) >= 0) {
      if (open) {
        open.tex.push(line.slice(pos, k));
        const tex = open.tex.join('\n'), m = EQ_TAG.exec(tex);
        const entry = { line: open.line, end: i, tex, id: m ? m[1] : null, number: m ? ++count : null };
        eqs.push(entry);
        if (entry.id) ids.set(entry.id, { kind: 'eq', number: entry.number });
        open = null;
      } else open = { line: i, tex: [] };
      pos = k + 2;
    }
    if (open) open.tex.push(line.slice(pos));
  }
  return eqs;
}
// `@hyp:main` + a Korean particle: ids may hold Hangul, so a particle glued to the reference is read as part of it.
// Take the longest known id that the match starts with and leave the rest as plain text.
function resolveXref(raw, labels) {
  for (let n = raw.length; n > 0; n--) {
    const txt = xrefText(raw.slice(0, n), labels);
    if (txt) return { txt, len: n + 1 };  // + 1 for the '@'
  }
  return { txt: null, len: raw.length + 1 };
}
function xrefText(id, labels) {
  const hit = labels.ids.get(id);
  if (!hit) return null;
  if (hit.kind === 'tab' || hit.kind === 'fig') return numLabel(hit.kind, hit, labels.format);
  if (hit.kind === 'eq') return `${equationLabel()} (${hit.number})`;
  if (hit.kind === 'box') return `「${hit.title}」`;  // plain boxes are unnumbered: cite them by title
  const [v, d] = BOX_LABEL[hit.kind] || BOX_LABEL.box;
  return `${cssLabel(v, d)} ${hit.number}`;
}

// ---------- Live Preview decorations ----------

// Reading view spaces every block the same. Record how many blank lines the source has above each block
// (data-srp-gap), so the theme can keep the spacing typed in the source: no blank line = tight, one = one line.
let gapCache = { text: null, lines: [] };
// Reading view: with strict line breaks a run of reference lines (`\[1\] …` one per line) renders as one paragraph.
// Split it into one paragraph per entry so each starts on its own line with the hanging indent.
function splitReferenceLines(el, ctx, labels) {
  const info = ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
  if (info ? !labels.refLines.has(info.lineStart) : !labels.refLines.size) return;
  // PDF export renders the whole note at once without section info: there, only a paragraph whose every line starts with [n] is split
  const isRefPara = (p) => info || p.textContent.split('\n').every((t) => /^\s*\[\d+\]/.test(t));
  for (const p of el.querySelectorAll('p')) {
    if (p.closest('li, td, blockquote') || !p.textContent.includes('\n') || !isRefPara(p)) continue;
    const parts = [document.createElement('p')];
    for (const node of [...p.childNodes]) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent.includes('\n')) { parts[parts.length - 1].appendChild(node); continue; }
      node.textContent.split('\n').forEach((t, k) => {
        if (k > 0) parts.push(document.createElement('p'));
        if (t) parts[parts.length - 1].appendChild(document.createTextNode(t));
      });
    }
    for (const q of parts) { while (q.lastChild && q.lastChild.nodeName === 'BR') q.lastChild.remove(); q.className = 'srp-ref-entry'; }
    p.replaceWith(...parts.filter((q) => q.textContent.trim()));
  }
  if (info && !el.querySelector('p.srp-ref-entry')) for (const p of el.querySelectorAll(':scope > p')) p.classList.add('srp-ref-entry');
}

function markSourceGap(el, ctx) {
  const info = ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
  if (!info || info.lineStart === 0) return;
  if (gapCache.text !== info.text) gapCache = { text: info.text, lines: info.text.split('\n') };
  const lines = gapCache.lines;
  if (/^\s*#{1,6}\s/.test(lines[info.lineStart] || '')) return;  // headings keep the theme's own spacing
  let k = info.lineStart - 1, n = 0;
  if (k >= lines.length) return;  // section info from another text than the cached one (e.g. a block inside a callout)
  while (k >= 0 && !(lines[k] || '').trim()) { n++; k--; }
  if (k < 0 || /^\s*#{1,6}\s/.test(lines[k]) || lines[k].trim() === '---') return;  // first block, or right after a heading or the frontmatter
  el.setAttribute('data-srp-gap', String(Math.min(n, 3)));
}

// The block right before a gapped block keeps no bottom margin (the gap supplies the space). Read from the source,
// like the gap itself, so it does not depend on when the next block is rendered.
function markBeforeGap(el, ctx) {
  const info = ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
  if (!info) return;
  if (gapCache.text !== info.text) gapCache = { text: info.text, lines: info.text.split('\n') };
  const lines = gapCache.lines;
  const last = lines[info.lineEnd];
  if (last === undefined || /^\s*#{1,6}\s/.test(last) || last.trim() === '---' || /^\s*#{1,6}\s/.test(lines[info.lineStart] || '')) return;
  let m = info.lineEnd + 1;
  while (m < lines.length && !(lines[m] || '').trim()) m++;
  if (m >= lines.length || /^\s*#{1,6}\s/.test(lines[m])) return;
  el.classList.add('srp-before-gap');
}

class TextWidget extends WidgetType {
  constructor(text, cls) { super(); this.text = text; this.cls = cls; }
  eq(o) { return o.text === this.text && o.cls === this.cls; }
  toDOM() { const s = document.createElement('span'); s.className = this.cls; s.textContent = this.text; return s; }
}

function livePreviewExtension(plugin) {
  return ViewPlugin.fromClass(class {
    constructor(view) { this.labels = collectLabels(view.state.doc.toString()); this.decorations = this.build(view); this.syncFigures(view); }
    update(u) {
      if (u.docChanged) this.labels = collectLabels(u.state.doc.toString());
      if (u.docChanged || u.viewportChanged || u.selectionSet) this.decorations = this.build(u.view);
      requestAnimationFrame(() => this.syncFigures(u.view));
    }
    build(view) {
      const b = new RangeSetBuilder();
      const doc = view.state.doc;
      const live = view.dom.closest('.is-live-preview');
      if (!live) return b.finish();
      const sel = view.state.selection.main;
      const touches = (from, to) => sel.from <= to && sel.to >= from;
      const capLines = new Map();
      const gapLines = new Set();  // blank lines between a caption and its table: collapsed so the caption sits on the table
      for (const t of this.labels.tables) if (t.caption) { capLines.set(t.caption.line, { entry: t, kind: 'tab', re: TABLE_CAPTION, cls: 'srp-table-caption-line' }); for (let k = t.caption.line + 1; k < t.line; k++) gapLines.add(k); }
      for (const f of this.labels.figures) if (f.figTable && f.capInfo) {
        const c = f.capInfo;
        capLines.set(c.line, { entry: f, kind: 'fig', re: FIG_CAPTION, cls: 'srp-table-caption-line srp-figure-caption-line' });
        if (c.above) for (let k = c.line + 1; k < f.line; k++) gapLines.add(k);
        else for (let k = f.end + 1; k < c.line; k++) gapLines.add(k);
      }
      for (const { from, to } of view.visibleRanges) {
        let pos = from;
        while (pos <= to) {
          const line = doc.lineAt(pos);
          const ranges = [];
          const t = capLines.get(line.number - 1);
          if (t && !touches(line.from, line.to)) {
            const m = t.re.exec(line.text.replace(/^(\s*>\s?)+/, ''));
            const quote = line.text.length - line.text.replace(/^(\s*>\s?)+/, '').length;
            if (m) {
              ranges.push([line.from, line.from, Decoration.line({ class: t.cls })]);
              const name = numLabel(t.kind, t.entry, this.labels.format);
              const prefix = numberingOn() ? `${name}${this.labels.format === 'thesis' ? ' ' : '. '}` : '';
              ranges.push([line.from + quote, line.from + quote + m[1].length, Decoration.replace({ widget: new TextWidget(prefix, 'srp-caption-label') })]);
              const idm = ID_TAG.exec(line.text);
              if (idm) ranges.push([line.from + idm.index, line.from + idm.index + idm[0].length, Decoration.replace({})]);
            }
          }
          if (gapLines.has(line.number - 1) && !touches(line.from, line.to)) ranges.push([line.from, line.from, Decoration.line({ class: 'srp-caption-gap' })]);
          if (this.labels.refLines.has(line.number - 1)) ranges.push([line.from, line.from, Decoration.line({ class: 'srp-ref-line' })]);
          if (!line.length) ranges.push([line.from, line.from, Decoration.line({ class: 'srp-blank-line' })]);
          CITE_ANY.lastIndex = 0;
          let c;
          while ((c = CITE_ANY.exec(line.text))) {
            if (c[0].startsWith('\\')) ranges.push([line.from + c.index, line.from + c.index + c[0].length, Decoration.mark({ class: 'srp-cite' })]);
          }
          XREF.lastIndex = 0;
          let x;
          while ((x = XREF.exec(line.text))) {
            const { txt, len } = resolveXref(x[1], this.labels);
            const a = line.from + x.index, z = a + len;
            if (txt && !touches(a, z)) ranges.push([a, z, Decoration.replace({ widget: new TextWidget(txt, 'srp-xref') })]);
          }
          ranges.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
          for (const [a, z, d] of ranges) b.add(a, z, d);
          pos = line.to + 1;
        }
      }
      return b.finish();
    }
    syncFigures(view) {
      // table widgets that hold a figure, and whether their caption sits below
      for (const w of view.dom.querySelectorAll('.cm-table-widget')) {
        let ln = -1;
        try { ln = view.state.doc.lineAt(view.posAtDOM(w)).number - 1; } catch (e) {}
        const f = this.labels.figures.find((x) => x.figTable && x.line <= ln && ln <= x.end);
        w.classList.toggle('srp-figure-widget', !!f);
        w.classList.toggle('srp-cap-below', !!(f && f.capInfo && !f.capInfo.above));
      }
      for (const embed of view.dom.querySelectorAll('.internal-embed')) {
        const src = (embed.getAttribute('src') || '').split('/').pop();
        const alt = (embed.getAttribute('alt') || '').trim();
        if (!isCaptionText(alt, src) || !/\.(png|jpe?g|gif|svg|webp|avif|bmp)$/i.test(src)) continue;
        embed.setAttribute('data-srp-caption', splitId(alt).text);
        let pos = -1;
        try { pos = view.posAtDOM(embed); } catch (e) {}
        const fig = this.labels.figures.find((f) => Math.abs(f.from - pos) <= 2);
        if (fig) embed.setAttribute('data-srp-number', String(fig.number));
      }
      this.syncEquations(view);
    }
    // A math widget starts on its `$$` line. Math inside a callout widget is matched by its order among the
    // equations of that quoted block.
    syncEquations(view) {
      const doc = view.state.doc, eqs = this.labels.equations;
      for (const m of view.dom.querySelectorAll('.math-block')) {
        const host = m.classList.contains('cm-embed-block') ? m : m.closest('.cm-embed-block');
        let ln = -1;
        try { ln = doc.lineAt(view.posAtDOM(host || m)).number - 1; } catch (e) { continue; }
        let e = null;
        if (!host || host === m) e = eqs.find((x) => x.line <= ln && ln <= x.end);
        else {
          let end = ln;
          while (end + 1 < doc.lines && /^\s*>/.test(doc.line(end + 2).text)) end++;
          const inBlock = eqs.filter((x) => x.line >= ln && x.line <= end);
          e = inBlock[[...host.querySelectorAll('.math-block')].indexOf(m)];
        }
        if (e && e.number) m.setAttribute('data-srp-eq', String(e.number));
        else m.removeAttribute('data-srp-eq');
      }
    }
  }, { decorations: (v) => v.decorations });
}

// ---------- Zotero: library items, reference entries, and inserting a citation ----------
// Items come from the Zotero app on this computer (its local API, http://127.0.0.1:23119, enabled in Zotero under
// Settings > Advanced > "Allow other applications on this computer to communicate with Zotero") or from a CSL JSON
// file in the vault (Zotero: File > Export Library > CSL JSON). Both become { key, type, title, creators, venue, year, doi, url }.
const ZOTERO_API = 'http://127.0.0.1:23119/api/users/0';

function fromZoteroApi(x) {
  const d = x.data || x;
  return { key: d.key, citationKey: d.citationKey || '', type: d.itemType, title: d.title || '', creators: (d.creators || []).filter((c) => !c.creatorType || c.creatorType === 'author' || c.creatorType === 'editor').map((c) => ({ family: c.lastName || c.name || '', given: c.firstName || '' })),
    venue: d.publicationTitle || d.proceedingsTitle || d.bookTitle || d.conferenceName || d.repository || d.websiteTitle || d.publisher || d.institution || d.university || '', year: (/\d{4}/.exec(d.date || '') || [''])[0], doi: d.DOI || '', url: d.url || '' };
}
function fromCsl(x) {
  const year = x.issued && x.issued['date-parts'] && x.issued['date-parts'][0] ? String(x.issued['date-parts'][0][0] || '') : ((/\d{4}/.exec((x.issued && x.issued.raw) || '') || [''])[0]);
  return { key: x.id || x['citation-key'] || x.title, citationKey: x['citation-key'] || x.id || '', type: x.type, title: x.title || '', creators: (x.author || x.editor || []).map((c) => ({ family: c.family || c.literal || '', given: c.given || '' })),
    venue: x['container-title'] || x['collection-title'] || x.publisher || '', year, doi: x.DOI || '', url: x.URL || '' };
}
// "A. Author, B. Author, and C. Author" (up to three, then "et al."); Hangul names as written
function formatAuthors(cs) {
  const one = (c) => { const f = c.family.trim(), g = c.given.trim(); if (!g) return f; if (/[가-힣]/.test(f + g)) return f + g; return g.split(/[\s-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + '.').join(' ') + ' ' + f; };
  const names = cs.map(one).filter(Boolean);
  if (!names.length) return '';
  if (names.length > 3) return names[0] + ' et al.';
  return names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]}, ${names[1]}, and ${names[2]}`;
}
// one reference line, in the vault's convention: `\[n\] Author, title, venue, year.`; a web page is a link on its text
function formatEntry(n, it) {
  const body = [formatAuthors(it.creators), it.title, it.venue, it.year].filter(Boolean).join(', ');
  const web = /^(webpage|blogPost|forumPost|post-weblog)$/.test(it.type) || (!it.venue && !it.doi && it.url);
  const link = it.doi ? `https://doi.org/${it.doi}` : it.url;
  return web && link ? `\\[${n}\\] [${body}](${link}).` : `\\[${n}\\] ${body}.`;
}
const normTitle = (t) => (t || '').toLowerCase().replace(/[^a-z0-9가-힣]/g, '');

class ZoteroSuggest extends SuggestModal {
  constructor(app, items, onPick) { super(app); this.items = items; this.onPick = onPick; this.setPlaceholder('Zotero: search by title, author, or year'); }
  getSuggestions(q) {
    const ws = q.toLowerCase().split(/\s+/).filter(Boolean);
    return this.items.filter((it) => { const h = `${it.title} ${it.creators.map((c) => c.family + ' ' + c.given).join(' ')} ${it.year} ${it.venue}`.toLowerCase(); return ws.every((w) => h.includes(w)); }).slice(0, 80);
  }
  renderSuggestion(it, el) {
    el.createDiv({ text: it.title || '(untitled)' });
    el.createEl('small', { text: [formatAuthors(it.creators), it.venue, it.year].filter(Boolean).join(' · '), cls: 'srp-zotero-meta' });
  }
  onChooseSuggestion(it) { this.onPick(it); }
}

// The result of "Check references": what is missing from the library first, then what differs; a click jumps to the line
class RefCheckModal extends Modal {
  constructor(app, results, source, onPick) { super(app); this.results = results; this.source = source; this.onPick = onPick; }
  onOpen() {
    const el = this.contentEl;
    el.addClass('srp-refcheck');
    const count = (s) => this.results.filter((r) => r.status === s).length;
    this.titleEl.setText('Reference check');
    el.createEl('p', { cls: 'srp-refcheck-summary', text: `${this.results.length} references: ${count('ok')} found · ${count('differs')} to check · ${count('missing')} not in the library  (checked against ${this.source})` });
    const group = (status, title, desc) => {
      const rows = this.results.filter((r) => r.status === status);
      if (!rows.length) return;
      el.createEl('h4', { text: `${title} ${rows.length}` });
      el.createEl('p', { cls: 'srp-refcheck-desc', text: desc });
      for (const r of rows) {
        const row = el.createDiv({ cls: 'srp-refcheck-row' });
        row.createSpan({ cls: 'srp-refcheck-num', text: `[${r.n}]` });
        const body = row.createDiv({ cls: 'srp-refcheck-body' });
        body.createDiv({ text: r.text.length > 160 ? r.text.slice(0, 160) + '…' : r.text });
        if (r.notes.length) body.createDiv({ cls: 'srp-refcheck-note', text: `${r.where}: ${r.notes.join(' · ')}` });
        row.addEventListener('click', () => { this.close(); this.onPick(r.line); });
      }
    };
    group('missing', 'Not in the library', 'In neither the .bib nor Zotero: check that the work exists and the details are right.');
    group('differs', 'To check', 'Found, but the year or the first author differs.');
    if (!count('missing') && !count('differs')) el.createEl('p', { text: 'Every reference is in the library, with matching year and first author.' });
  }
  onClose() { this.contentEl.empty(); }
}

class SrpSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const el = this.containerEl; el.empty();
    new Setting(el).setName('Zotero library').setHeading();
    new Setting(el).setName('Source')
      .setDesc('Zotero app: the local API of Zotero on this computer (turn on "Allow other applications on this computer to communicate with Zotero" in Zotero\'s advanced settings). CSL JSON file: a library export in the vault.')
      .addDropdown((d) => d.addOption('app', 'Zotero app').addOption('file', 'CSL JSON file').setValue(this.plugin.settings.zoteroSource).onChange(async (v) => { this.plugin.settings.zoteroSource = v; await this.plugin.saveSettings(); }));
    new Setting(el).setName('CSL JSON file').setDesc('Vault path of the export, used when the source is a file and as a fallback when Zotero is not running.')
      .addText((t) => t.setPlaceholder('References/library.json').setValue(this.plugin.settings.cslPath).onChange(async (v) => { this.plugin.settings.cslPath = v.trim(); await this.plugin.saveSettings(); }));
    new Setting(el).setName('LaTeX').setHeading();
    new Setting(el).setName('BibTeX file')
      .setDesc('The paper\'s .bib (an absolute path, ~ for home, or a vault path). References found in it keep its keys; a note\'s `bibliography` property overrides this. Empty: keys come from Zotero or the reference text.')
      .addText((t) => t.setPlaceholder('~/papers/main.bib').setValue(this.plugin.settings.bibPath).onChange(async (v) => { this.plugin.settings.bibPath = v.trim(); await this.plugin.saveSettings(); }));
    new Setting(el).setName('New reference section heading').setDesc('Used when a note has no reference section yet.')
      .addText((t) => t.setValue(this.plugin.settings.refHeading).onChange(async (v) => { this.plugin.settings.refHeading = v.trim() || 'References'; await this.plugin.saveSettings(); }));
  }
}

// ---------- BibTeX: a key and an entry for each reference ----------
// Each `\[n\]` reference gets a BibTeX key, in this order: the entry already in the paper's .bib (same DOI or title:
// its key is kept and no new entry is written), the Zotero item (its citation key if it has one, else a generated
// key, and an entry built from the item), or the reference line itself (a @misc entry holding its text).

function bibField(body, name) {
  const m = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*`, 'i').exec(body);
  if (!m) return '';
  let i = m.index + m[0].length;
  if (body[i] === '"') { const j = body.indexOf('"', i + 1); return j > 0 ? body.slice(i + 1, j) : ''; }
  if (body[i] !== '{') { const v = /^[^,}\n]*/.exec(body.slice(i)); return v ? v[0].trim() : ''; }
  let depth = 0, j = i;
  for (; j < body.length; j++) { if (body[j] === '{') depth++; else if (body[j] === '}' && --depth === 0) break; }
  return body.slice(i + 1, j);
}

// @type{key, field = {…}, …} entries: key, title, doi (braces and TeX accents dropped from the title)
function parseBib(text) {
  const out = [];
  const re = /@(\w+)\s*\{\s*([^,\s]+)\s*,/g;
  let m;
  while ((m = re.exec(text))) {
    if (/^(comment|string|preamble)$/i.test(m[1])) continue;
    const next = text.indexOf('\n@', m.index + 1);
    const body = text.slice(m.index + m[0].length, next < 0 ? text.length : next);
    const first = bibField(body, 'author').split(/\s+and\s+/i)[0].replace(/[{}]/g, '').trim();
    out.push({ raw: text.slice(m.index, next < 0 ? text.length : next).trim(), key: m[2], year: (/\d{4}/.exec(bibField(body, 'year') || bibField(body, 'date')) || [''])[0],
      family: first.includes(',') ? first.split(',')[0].trim() : first.split(/\s+/).pop() || '', title: bibField(body, 'title').replace(/\\["'`^~=.]|[{}]/g, ''), doi: bibField(body, 'doi').toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '') });
  }
  return out;
}

// `\[n\] text` lines under the reference heading
function referenceEntries(text) {
  const lines = text.split('\n');
  let head = -1;
  lines.forEach((l, i) => { if (REF_HEADING.test(l)) head = i; });
  const out = [];
  if (head < 0) return out;
  for (let i = head + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) break;
    const m = REF_LINE.exec(lines[i]);
    if (m) out.push({ n: Number(m[3]), text: m[6], line: i });
  }
  return out;
}

// Does each reference exist in the paper's .bib or the Zotero library, and do its year and first author agree?
// → [{ n, line, text, status: 'ok' | 'differs' | 'missing', where: '.bib' | 'Zotero' | '', notes: [...] }]
function checkReferences(refs, bib, items) {
  const yearOf = (t) => { const ys = (t.match(/\b(19|20)\d{2}\b/g) || []); return ys.length ? ys[ys.length - 1] : ''; };
  const has = (text, family) => {
    const f = (family || '').trim();
    if (!f) return true;
    return /[가-힣]/.test(f) ? text.includes(f) : ascii(text).includes(ascii(f));
  };
  return refs.map((ref) => {
    const b = bib && bib.length ? matchRef(ref, bib, (x) => x.title, (x) => x.doi) : null;
    const it = b ? null : items && items.length ? matchRef(ref, items, (x) => x.title, (x) => x.doi) : null;
    if (!b && !it) return { n: ref.n, line: ref.line, text: ref.text, status: 'missing', where: '', notes: [] };
    const year = b ? b.year : it.year, family = b ? b.family : (it.creators[0] || {}).family;
    const notes = [], y = yearOf(ref.text);
    if (year && y && year !== y) notes.push(`year ${y}, library ${year}`);
    if (!has(ref.text, family)) notes.push(`first author ${family} not in the entry`);
    return { n: ref.n, line: ref.line, text: ref.text, status: notes.length ? 'differs' : 'ok', where: b ? '.bib' : 'Zotero', notes };
  });
}

const DOI_IN = /\b(10\.\d{4,9}\/[^\s,;)\]]+?)(?=[.,;)\]]?(?:\s|$))/i;
function matchRef(ref, list, titleOf, doiOf) {
  const doi = (DOI_IN.exec(ref.text) || [])[1];
  if (doi) { const hit = list.find((x) => doiOf(x) && doiOf(x).toLowerCase() === doi.toLowerCase()); if (hit) return hit; }
  const t = normTitle(ref.text);
  return list.find((x) => { const nt = normTitle(titleOf(x)); return nt.length > 8 && t.includes(nt); }) || null;
}

const STOP = new Set(['a', 'an', 'the', 'on', 'of', 'in', 'for', 'and', 'to', 'with', 'from', 'towards', 'toward', 'via']);
const ascii = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
function makeKey(family, year, title, used) {
  const word = ((title || '').split(/\s+/).map(ascii).find((w) => w && !STOP.has(w)) || '');
  let base = (ascii(family) || 'ref') + (year || '') + word;
  let key = base, k = 0;
  while (used.has(key)) key = base + String.fromCharCode(97 + k++);
  used.add(key);
  return key;
}

const BIB_TYPE = { journalArticle: 'article', 'article-journal': 'article', conferencePaper: 'inproceedings', 'paper-conference': 'inproceedings', book: 'book', bookSection: 'incollection', chapter: 'incollection', thesis: 'phdthesis', report: 'techreport' };
const VENUE_FIELD = { article: 'journal', inproceedings: 'booktitle', incollection: 'booktitle', book: 'publisher', techreport: 'institution', phdthesis: 'school' };
const bibVal = (s) => String(s).replace(/[{}]/g, '').replace(/([&%#_])/g, '\\$1');
function bibEntry(type, key, fields) {
  const rows = Object.entries(fields).filter(([, v]) => v).map(([k, v]) => `  ${k.padEnd(9)} = {${v}}`);
  return `@${type}{${key},\n${rows.join(',\n')}\n}`;
}
function itemBibtex(it, key) {
  const type = BIB_TYPE[it.type] || 'misc';
  const fields = {
    author: it.creators.map((c) => (c.given ? `${bibVal(c.family)}, ${bibVal(c.given)}` : `{${bibVal(c.family)}}`)).join(' and '),
    title: `{${bibVal(it.title)}}`,
    [VENUE_FIELD[type] || 'howpublished']: it.venue ? bibVal(it.venue) : '',
    year: it.year,
    doi: it.doi,
    url: it.doi ? '' : it.url,
  };
  return bibEntry(type, key, fields);
}
function textBibtex(ref, key) {
  const link = /\[([^\]]+)\]\((https?:[^)\s]+)\)/.exec(ref.text);
  const text = link ? link[1] : ref.text;
  return bibEntry('misc', key, { note: bibVal(text.replace(/\.$/, '')), url: link ? link[2] : '' });
}

// refs: [{ n, text }]; bib: parseBib(...) entries of the paper's .bib; items: Zotero items (fromZoteroApi / fromCsl)
// → [{ n, key, entry (null when the .bib already has it), source: 'bib' | 'zotero' | 'text' }]
function resolveBibKeys(refs, bib, items) {
  const used = new Set((bib || []).map((b) => b.key));
  return refs.map((ref) => {
    const b = bib && bib.length ? matchRef(ref, bib, (x) => x.title, (x) => x.doi) : null;
    if (b) return { n: ref.n, key: b.key, entry: null, source: 'bib' };
    const it = items && items.length ? matchRef(ref, items, (x) => x.title, (x) => x.doi) : null;
    if (it) {
      const own = it.citationKey && !used.has(it.citationKey) ? it.citationKey : null;
      if (own) used.add(own);
      const key = own || makeKey(it.creators[0] && it.creators[0].family, it.year, it.title, used);
      return { n: ref.n, key, entry: itemBibtex(it, key), source: 'zotero' };
    }
    const year = (/\b(19|20)\d{2}\b/.exec(ref.text) || [''])[0];
    const first = ref.text.replace(/^\[|\]\(.*$/g, '').split(/[,\s]+/).find((w) => /[A-Za-z]{2,}/.test(w) && !/^[A-Z]\.$/.test(w)) || '';
    const key = makeKey(first, year, ref.text.split(',')[1] || '', used);
    return { n: ref.n, key, entry: textBibtex(ref, key), source: 'text' };
  });
}

// The entries a document needs, once per key: new ones as built, known ones copied from the .bib
function bibEntriesText(resolved, bib) {
  const seen = new Set(), out = [];
  for (const r of resolved) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    const e = r.entry || ((bib || []).find((x) => x.key === r.key) || {}).raw;
    if (e) out.push(e);
  }
  return out.join('\n\n');
}

// ---------- LaTeX: the note as LaTeX source ----------
// Turns the note's conventions into their LaTeX counterparts: `[n]` → \cite, the reference list → thebibliography,
// captioned tables and figures → floats with \caption and \label, boxes → amsthm environments, labelled equations →
// equation with \label, `@tab:x` → \cref. Images keep their file name only; compile with XeLaTeX for Korean text.

const TEX_ESC = { '\\': '\\textbackslash{}', '&': '\\&', '%': '\\%', $: '\\$', '#': '\\#', _: '\\_', '{': '\\{', '}': '\\}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' };
function texEscape(s) { return s.replace(/[\\&%$#_{}~^]/g, (c) => TEX_ESC[c]); }
const IMG_FILE = /\.(png|jpe?g|gif|svg|webp|avif|bmp|pdf)$/i;
const TEX_HEADINGS = ['section', 'section', 'subsection', 'subsubsection', 'paragraph', 'paragraph'];
const TEX_ENVS = { definition: 'definition', hypothesis: 'hypothesis', rq: 'researchq' };  // \rq is a LaTeX quote command

function citeNums(inner) {
  const out = [];
  for (const part of inner.split(',')) {
    const r = part.trim().split(/\s*[\u2013-]\s*/).map(Number);
    if (r.length === 2 && r[0] <= r[1]) for (let k = r[0]; k <= r[1]; k++) out.push(k);
    else out.push(r[0]);
  }
  return out;
}
// [1, 3–5] → the BibTeX keys of 1, 3, 4, 5 (r1 … when no key is known)
function citeKeys(inner, st) {
  return citeNums(inner).map((n) => (st && st.keys && st.keys.get(n)) || `r${n}`).join(',');
}

// Math as LaTeX reads it: `\*` (a Markdown-escaped asterisk, which MathJax shows as *) is LaTeX's discretionary
// times and breaks after ^ or _.
function texMath(tex) { return tex.replace(/\\\*/g, '*'); }

// Inline Markdown → LaTeX. Text between the recognised pieces is escaped; math is kept as written.
function texInline(s, st) {
  const rules = [
    [/`([^`]+)`/, (m) => `\\texttt{${texEscape(m[1])}}`],
    [/\$\$([\s\S]+?)\$\$/, (m) => `\\[${texMath(m[1])}\\]`],
    [/\$(?!\s)((?:\\.|[^$\\])+?)\$/, (m) => `$${texMath(m[1])}$`],
    [/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/, () => ''],
    [/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/, (m) => texEscape((m[2] || m[1]).trim())],
    [/!\[[^\]]*\]\([^)]*\)/, () => ''],
    [/\[([^\]]+)\]\((https?:[^)\s]+)\)/, (m) => `\\href{${m[2].replace(/[%#]/g, '\\$&')}}{${texInline(m[1], st)}}`],
    [/\[\^([^\]]+)\]/, (m) => (st.footnotes.has(m[1]) ? `\\footnote{${texInline(st.footnotes.get(m[1]), st)}}` : '')],
    // only numbers the note's reference list has; `[29]` naming another document's reference stays text
    [/\\?\[(\d+(?:\s*[,\u2013-]\s*\d+)*)\\?\]/, (m) => (!st.refNums || citeNums(m[1]).every((n) => st.refNums.has(n)) ? `\\cite{${citeKeys(m[1], st)}}` : texEscape(m[0].replace(/\\/g, '')))],
    [/@((?:tab|fig|box|def|hyp|rq|eq):[\w\-.ㄱ-힝]+)/, (m) => {
      const raw = m[1];
      for (let n = raw.length; n > 0; n--) {
        const hit = st.ids.get(raw.slice(0, n));
        if (!hit) continue;
        const ref = hit.kind === 'box' ? '``' + texEscape(hit.title || '') + "''" : `\\cref{${raw.slice(0, n)}}`;
        return ref + texEscape(raw.slice(n));
      }
      return texEscape(m[0]);
    }],
    [/\*\*(.+?)\*\*|__(.+?)__/, (m) => `\\textbf{${texInline(m[1] || m[2], st)}}`],
    [/\*(?!\s)(.+?)\*|(?<![\w])_(?!\s)(.+?)_(?![\w])/, (m) => `\\emph{${texInline(m[1] || m[2], st)}}`],
    [/~~(.+?)~~|==(.+?)==/, (m) => texInline(m[1] || m[2], st)],
    [/<br\s*\/?>/i, () => '\\\\ '],
    [/<\/?[a-z][^>]*>/i, () => ''],
    [/https?:\/\/[^\s)>\]]+/, (m) => `\\url{${m[0].replace(/[%#]/g, '\\$&')}}`],
  ];
  let out = '', rest = s;
  while (rest) {
    let best = null;
    for (const [re, fn] of rules) {
      const m = re.exec(rest);
      if (m && (!best || m.index < best.m.index)) best = { m, fn };
    }
    if (!best) { out += texEscape(rest); break; }
    out += texEscape(rest.slice(0, best.m.index)) + best.fn(best.m);
    rest = rest.slice(best.m.index + best.m[0].length);
  }
  return out;
}

function splitRow(line) {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function texTable(rows, st, cap) {
  const isSep = (r) => r.every((c) => /^:?-{2,}:?$/.test(c));
  const sepAt = rows.findIndex(isSep);
  const align = sepAt >= 0 ? rows[sepAt].map((c) => (c.startsWith(':') && c.endsWith(':') ? 'c' : c.endsWith(':') ? 'r' : 'l')) : rows[0].map(() => 'l');
  const head = sepAt > 0 ? rows.slice(0, sepAt) : [];
  const body = rows.filter((r, k) => k !== sepAt && !head.includes(r));
  const row = (r) => r.map((c) => texInline(c, st)).join(' & ') + ' \\\\';
  // Columns of running text wrap (tabularx X) so a wide table stays inside the page; short columns keep l/c/r.
  // printed width in Latin letters: a Hangul or CJK letter is about two
  const plain = (c) => { const t = c.replace(/\$[^$]*\$|!?\[\[[^\]]*\]\]|[*_`\\]/g, ' ').trim(); return t.length + (t.match(/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af]/g) || []).length; };
  const width = align.map((_, k) => Math.max(0, ...rows.filter((r, j) => j !== sepAt).map((r) => plain(r[k] || ''))));
  const wide = width.reduce((a, b) => a + b, 0) + 3 * align.length > 75;
  const spec = wide ? align.map((a, k) => (width[k] > 14 || width[k] === Math.max(...width) ? '>{\\raggedright\\arraybackslash}X' : a)).join('') : align.join('');
  const env = wide ? ['\\begin{tabularx}{\\linewidth}{' + spec + '}', '\\end{tabularx}'] : [`\\begin{tabular}{${spec}}`, '\\end{tabular}'];
  const tab = [env[0], '\\toprule', ...head.map(row), ...(head.length ? ['\\midrule'] : []), ...body.map(row), '\\bottomrule', env[1]];
  if (!cap) return ['\\begin{center}', ...tab, '\\end{center}'].join('\n');
  return ['\\begin{table}[htbp]', '\\centering', `\\caption{${texInline(cap.text, st)}}${cap.id ? `\\label{${cap.id}}` : ''}`, ...tab, '\\end{table}'].join('\n');
}

function texFigure(files, cap, st) {
  const w = files.length > 1 ? `${(0.95 / files.length).toFixed(2)}\\linewidth` : '0.8\\linewidth';
  // the file name only (copy the images next to the .tex); a comment keeps where the image is in the vault
  const where = (f) => { const p = st.resolveImage ? st.resolveImage(f) : null; return p ? `  % vault: ${p}` : ''; };
  const imgs = files.map((f) => `\\includegraphics[width=${w}]{${f.split('/').pop()}}${where(f)}`).join('\\hfill\n');
  if (!cap) return `\\begin{center}\n${imgs}\n\\end{center}`;
  return ['\\begin{figure}[htbp]', '\\centering', imgs, `\\caption{${texInline(cap.text, st)}}${cap.id ? `\\label{${cap.id}}` : ''}`, '\\end{figure}'].join('\n');
}

function texList(items, st) {
  // items: { indent, ordered, text }; nested by indentation
  const out = [];
  const walk = (k, indent) => {
    const env = items[k].ordered ? 'enumerate' : 'itemize';
    out.push(`\\begin{${env}}`);
    while (k < items.length && items[k].indent >= indent) {
      if (items[k].indent > indent) { k = walk(k, items[k].indent); continue; }
      out.push(`\\item ${texInline(items[k].text.replace(/^\[[ xX]\]\s+/, ''), st)}`);
      k++;
    }
    out.push(`\\end{${env}}`);
    return k;
  };
  let k = 0;
  while (k < items.length) k = walk(k, items[k].indent);
  return out.join('\n');
}

// Block structure, line by line. `lines` holds no frontmatter; quoted blocks are converted recursively.
function texBlocks(lines, st) {
  const out = [];
  let para = [], pendingCap = null, i = 0;
  const flush = () => { if (para.length) out.push(texInline(para.join('\n'), st)); para = []; };
  const emitCaptionAsText = () => { if (pendingCap) { out.push(texInline(pendingCap.raw, st)); pendingCap = null; } };
  // in a table cell the alias bar is escaped (`![[a.png\\|360]]`): the backslash is not part of the file name
  const imageFiles = (text) => [...text.matchAll(/!\[\[([^\]|]+?)\\?(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]).filter((f) => IMG_FILE.test(f));
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      flush(); emitCaptionAsText();
      const fence = line.trim().slice(0, 3), body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) body.push(lines[i++]);
      i++;
      out.push(`\\begin{verbatim}\n${body.join('\n')}\n\\end{verbatim}`);
      continue;
    }
    if (!line.trim()) { flush(); i++; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush(); emitCaptionAsText();
      if (REF_HEADING.test(line)) {
        const items = [];
        i++;
        while (i < lines.length && !/^#{1,6}\s/.test(lines[i])) { const m = REF_LINE.exec(lines[i]); if (m) items.push(`\\bibitem{r${m[3]}} ${texInline(m[6], st)}`); i++; }
        // with BibTeX keys the list comes from the .bib (\\bibliography), not from the note
        if (items.length && !st.keys) out.push(['\\begin{thebibliography}{99}', ...items, '\\end{thebibliography}'].join('\n'));
        continue;
      }
      const title = h[2].replace(/^\s*(\d+(\.\d+)*|[IVX]+|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+)\.?\s+/, '').trim();
      out.push(`\\${TEX_HEADINGS[h[1].length - 1]}{${texInline(title, st)}}`);
      i++; continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); i++; continue; }
    if (/^\s*\$\$/.test(line)) {
      flush(); emitCaptionAsText();
      const tex = [];
      let rest = line.replace(/^\s*\$\$/, '');
      while (true) {
        const k = rest.indexOf('$$');
        if (k >= 0) { tex.push(rest.slice(0, k)); i++; break; }
        tex.push(rest); i++;
        if (i >= lines.length) break;
        rest = lines[i];
      }
      let body = tex.join('\n');
      const m = EQ_TAG.exec(body);
      body = body.replace(/%[^\n]*\{#eq:[^}]*\}[^\n]*/g, '').replace(EQ_TAG, '').trim();
      body = texMath(body);
      out.push(m ? `\\begin{equation}\\label{${m[1]}}\n${body}\n\\end{equation}` : `\\[\n${body}\n\\]`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush(); emitCaptionAsText();
      const inner = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) inner.push(lines[i++].replace(/^\s*>\s?/, ''));
      const c = /^\[!([\w-]+)\][+-]?\s*(.*)$/.exec(inner[0] || '');
      if (!c) { out.push(`\\begin{quote}\n${texBlocks(inner, st)}\n\\end{quote}`); continue; }
      const kind = c[1].toLowerCase(), { text: title, id } = splitId(c[2]);
      const body = texBlocks(inner.slice(1), st);
      if (TEX_ENVS[kind]) out.push(`\\begin{${TEX_ENVS[kind]}}${title ? `[${texInline(title, st)}]` : ''}${id ? `\\label{${id}}` : ''}\n${body}\n\\end{${TEX_ENVS[kind]}}`);
      else if (/^(summary|abstract|tldr)$/.test(kind)) out.push(`\\begin{abstract}\n${body}\n\\end{abstract}`);
      else if (kind === 'figure') out.push(`\\begin{figure}[htbp]\n\\centering\n\\fbox{\\parbox{0.8\\linewidth}{\\centering ${texInline(title || 'Figure', st)}\\\\ ${body}}}\n\\end{figure}`);
      else out.push(`\\begin{quote}\n${title ? `\\textbf{${texInline(title, st)}}\\par\n` : ''}${body}\n\\end{quote}`);
      continue;
    }
    if (/^\s*\|/.test(line)) {
      flush();
      const rowsRaw = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rowsRaw.push(lines[i++]);
      const files = imageFiles(rowsRaw.join('\n'));
      if (files.length) {
        let cap = pendingCap && pendingCap.fig ? pendingCap : null;
        if (!cap) {
          let j = i;
          while (j < lines.length && j <= i + 1 && !lines[j].trim()) j++;
          const fm = FIG_CAPTION.exec(lines[j] || '');
          if (fm) { cap = splitId(fm[2]); i = j + 1; }
        }
        if (pendingCap && !pendingCap.fig) emitCaptionAsText();
        pendingCap = null;
        out.push(texFigure(files, cap, st));
        continue;
      }
      const cap = pendingCap && !pendingCap.fig ? pendingCap : null;
      if (pendingCap && pendingCap.fig) emitCaptionAsText();
      pendingCap = null;
      out.push(texTable(rowsRaw.map(splitRow), st, cap));
      continue;
    }
    const tm = TABLE_CAPTION.exec(line), fm = tm ? null : FIG_CAPTION.exec(line);
    if ((tm || fm) && !para.length) {
      emitCaptionAsText();
      pendingCap = { ...splitId((tm || fm)[2]), fig: !!fm, raw: line };
      i++; continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush(); emitCaptionAsText();
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m) { items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3] }); i++; continue; }
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) { items[items.length - 1].text += ' ' + lines[i].trim(); i++; continue; }
        break;
      }
      out.push(texList(items, st));
      continue;
    }
    const files = imageFiles(line);
    if (files.length && !line.replace(/!\[\[[^\]]+\]\]/g, '').trim()) {
      flush(); emitCaptionAsText();
      const alt = (/!\[\[[^\]|]+\|([^\]]*)\]\]/.exec(line) || [])[1] || '';
      const cap = isCaptionText(alt.trim(), files[0].split('/').pop()) ? splitId(alt) : null;
      out.push(texFigure(files, cap, st));
      i++; continue;
    }
    emitCaptionAsText();
    para.push(line);
    i++;
  }
  flush(); emitCaptionAsText();
  return out.join('\n\n');
}

// opts: { standalone, title, date, names: { table, figure, equation, definition, hypothesis, rq } }
function toLatex(text, opts) {
  opts = opts || {};
  let names = Object.assign({ table: 'Table', figure: 'Figure', equation: 'Eq.', definition: 'Definition', hypothesis: 'Hypothesis', rq: 'Research Question' }, opts.names || {});
  // a note in the ieee format (cssclasses: [ieee]) becomes an IEEEtran journal paper, with IEEE's words for references
  const ieee = noteFormat(text.replace(/\r\n/g, '\n').split('\n')) === 'ieee';
  if (ieee) names = Object.assign(names, { table: 'Table', figure: 'Fig.', equation: 'Eq.' });
  let lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0) lines = lines.slice(end + 1); }
  const labels = collectLabels(lines.join('\n'));
  const footnotes = new Map();
  lines = lines.filter((l) => { const m = /^\[\^([^\]]+)\]:\s*(.*)$/.exec(l); if (m) { footnotes.set(m[1], m[2]); return false; } return true; });
  let title = opts.title || '';
  const first = lines.findIndex((l) => /^#{1,6}\s/.test(l));
  if (first >= 0 && /^#\s/.test(lines[first])) { title = lines[first].replace(/^#\s+/, '').trim(); lines.splice(first, 1); }
  const st = { ids: labels.ids, footnotes, keys: opts.keys || null, resolveImage: opts.resolveImage || null, refNums: new Set(referenceEntries(lines.join('\n')).map((r) => r.n)) };
  const body = texBlocks(lines, st).replace(/\n{3,}/g, '\n\n').trim();
  if (!opts.standalone) return body + '\n';
  const korean = /[가-힣]/.test(text);
  const cn = (env, name) => `\\crefname{${env}}{${name}}{${name}}\\Crefname{${env}}{${name}}{${name}}`;
  // BibTeX entries travel inside the document (filecontents), so the one file compiles on its own (latexmk -xelatex)
  const bib = opts.keys && opts.bibEntries ? ['\\begin{filecontents*}[overwrite]{\\jobname.bib}', opts.bibEntries, '\\end{filecontents*}'] : [];
  return [
    `% From the Obsidian note "${title}" (SRP Citations). Compile with XeLaTeX${korean ? ' (Korean text: kotex)' : ''}${opts.keys ? ' and BibTeX (latexmk -xelatex)' : ''}; copy the images next to this file.`,
    ...bib,
    ieee ? '\\documentclass[journal]{IEEEtran}' : '\\documentclass[11pt]{article}',
    ...(korean ? ['\\usepackage{kotex}'] : []),
    // IEEEtran sets Times for pdfLaTeX; under XeLaTeX give it the same face (TeX Gyre Termes, in TeX Live)
    ...(ieee ? ['\\usepackage{iftex}', '\\ifXeTeX\\usepackage{fontspec}\\setmainfont{texgyretermes}[Extension=.otf,UprightFont=*-regular,BoldFont=*-bold,ItalicFont=*-italic,BoldItalicFont=*-bolditalic]\\fi'] : []),
    '\\usepackage{amsmath,amssymb,amsthm}',
    '\\usepackage{booktabs,graphicx,tabularx,array}',
    '\\usepackage{xurl}',  // long URLs break anywhere instead of running into the margin
    '\\usepackage[hidelinks]{hyperref}',
    '\\usepackage[nameinlink]{cleveref}',
    '\\theoremstyle{definition}',
    `\\newtheorem{definition}{${names.definition}}`,
    `\\newtheorem{hypothesis}{${names.hypothesis}}`,
    `\\newtheorem{researchq}{${names.rq}}`,
    cn('table', names.table), cn('figure', names.figure), cn('equation', names.equation),
    cn('definition', names.definition), cn('hypothesis', names.hypothesis), cn('researchq', names.rq),
    `\\title{${texInline(title, st)}}`,
    `\\date{${texEscape(opts.date || '')}}`,
    '\\author{}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    body,
    '',
    ...(opts.keys ? ['\\bibliographystyle{unsrt}', '\\bibliography{\\jobname}', ''] : []),
    '\\end{document}',
    '',
  ].join('\n');
}

// ---------- plugin ----------

module.exports = class SrpCitations extends Plugin {
  async onload() {
    document.body.classList.add('srp-citations-on');  // the theme hides its 'needs SRP Citations' hint
    detectTheme();
    this.registerEvent(this.app.workspace.on('css-change', () => detectTheme()));
    this.refCache = new Map();
    this.labelCache = new Map();

    this.registerMarkdownPostProcessor(async (el, ctx) => {
      // each step on its own: one failing step must not leave the block's citations and captions unmarked
      const step = (name, fn) => { try { return fn(); } catch (e) { console.error('srp-citations: ' + name, e); } };
      step('gap', () => markSourceGap(el, ctx));
      step('before gap', () => markBeforeGap(el, ctx));
      const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
      let labels = { tables: [], figures: [], boxes: [], equations: [], ids: new Map(), refLines: new Set() };
      if (file && file.extension === 'md') { try { labels = await this.labels(file); } catch (e) { console.error('srp-citations: labels', e); } }
      step('reference lines', () => splitReferenceLines(el, ctx, labels));
      step('citations', () => this.wrapCitations(el));
      step('table captions', () => this.markTableCaptions(el, ctx, labels));
      step('figure captions', () => this.markFigureCaptions(el, labels));
      step('boxes', () => this.markBoxes(el, ctx, labels));
      step('xrefs', () => this.wrapXrefs(el, labels));
      step('reference numbers', () => markRefNumbers(el));
      step('numbered headings', () => markNumberedHeadings(el));
      step('figure tables', () => markFigureTables(el, ctx, labels));
      step('equations', () => markEquations(el, ctx, labels));
      step('long tables', () => markLongTables(el));
      step('reference lists', () => markRefLists(el, ctx, labels));
      step('title date', () => this.markTitleDate(el, ctx, file));
    });
    this.registerEditorExtension(livePreviewExtension(this));

    this.registerDomEvent(document, 'click', (evt) => this.onCiteClick(evt));
    this.registerDomEvent(document, 'mouseover', (evt) => this.onCiteHover(evt));

    this.addCommand({
      id: 'renumber-citations',
      name: 'Renumber citations by first appearance',
      editorCallback: (editor) => this.renumber(editor),
    });

    this.pageItem = this.addStatusBarItem();
    this.pageItem.addClass('srp-page-estimate');
    this.pageItem.onClickEvent(() => this.updatePages(true));
    this.addCommand({ id: 'estimate-pdf-pages', name: 'Estimate PDF pages', callback: () => this.updatePages(true) });
    this.addCommand({ id: 'copy-latex', name: 'Copy note as LaTeX', checkCallback: (checking) => this.copyLatex(false, checking) });
    this.addCommand({ id: 'copy-latex-document', name: 'Copy note as a LaTeX document', checkCallback: (checking) => this.copyLatex(true, checking) });
    this.addCommand({ id: 'check-references', name: 'Check references against the library', checkCallback: (checking) => this.checkRefs(checking) });
    this.addCommand({ id: 'copy-bibtex', name: 'Copy BibTeX entries missing from the .bib', checkCallback: (checking) => this.copyBibtex(checking) });
    this.addCommand({ id: 'insert-zotero-citation', name: 'Insert citation from Zotero', editorCallback: (editor, view) => this.insertFromZotero(editor, view) });
    this.settings = Object.assign({ zoteroSource: 'app', cslPath: '', refHeading: 'References', bibPath: '' }, (await this.loadData()) || {});
    this.addSettingTab(new SrpSettings(this.app, this));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.schedulePages(300)));
    this.registerEvent(this.app.vault.on('modify', (f) => {
      const v = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (v && v.file === f) this.schedulePages(4000);
    }));
    this.app.workspace.onLayoutReady(() => this.schedulePages(1000));
  }

  onunload() {
    clearTimeout(this.pageTimer);
    document.body.classList.remove('srp-citations-on', 'srp-theme');
  }

  async saveSettings() { await this.saveData(this.settings); }

  // the library, cached for five minutes: the Zotero app when it answers (or when chosen), else the CSL JSON file
  async zoteroItems(quiet) {
    if (this.zCache && Date.now() - this.zCache.t < 300000) return this.zCache.items;
    let items = null, why = '';
    if (this.settings.zoteroSource === 'app') {
      try {
        items = [];
        for (let start = 0; start < 20000; start += 100) {
          const r = await requestUrl({ url: `${ZOTERO_API}/items/top?format=json&limit=100&start=${start}`, throw: false });
          if (r.status !== 200) { if (!start) throw new Error('status ' + r.status); break; }
          const page = r.json; if (!Array.isArray(page) || !page.length) break;
          items.push(...page.map(fromZoteroApi).filter((it) => it.title && !/^(attachment|note|annotation)$/.test(it.type)));
          if (page.length < 100) break;
        }
      } catch (e) { items = null; why = 'Zotero is not running, or "Allow other applications on this computer to communicate with Zotero" is off'; }
    }
    if (!items && this.settings.cslPath) {
      try { const raw = await this.app.vault.adapter.read(normalizePath(this.settings.cslPath)); const j = JSON.parse(raw); items = (Array.isArray(j) ? j : j.items || []).map(fromCsl).filter((it) => it.title); }
      catch (e) { why = (why ? why + '; ' : '') + 'cannot read the CSL JSON file ' + this.settings.cslPath; }
    }
    if (!items) { if (!quiet) new Notice('Could not load the Zotero library' + (why ? ': ' + why : '') + '. Check the SRP Citations settings.', 8000); return null; }
    this.zCache = { t: Date.now(), items };
    return items;
  }

  // Pick an item; cite it with its existing number if the note's reference list already has it, else append a new
  // entry (`\[n\] Author, title, venue, year.`) under the reference heading (made, with `---` above, if missing).
  async insertFromZotero(editor, view) {
    const items = await this.zoteroItems(); if (!items) return;
    new ZoteroSuggest(this.app, items, (it) => this.citeItem(editor, it)).open();
  }
  citeItem(editor, it) {
    {
      const lines = editor.getValue().split('\n');
      let head = -1; lines.forEach((l, i) => { if (REF_HEADING.test(l)) head = i; });
      const entries = [];
      if (head >= 0) for (let i = head + 1; i < lines.length; i++) { if (/^#{1,6}\s/.test(lines[i])) break; const m = REF_LINE.exec(lines[i]); if (m) entries.push({ line: i, n: Number(m[3]), text: m[6] }); }
      const title = normTitle(it.title), doi = (it.doi || '').toLowerCase();
      const old = entries.find((e) => (doi && e.text.toLowerCase().includes(doi)) || (title.length > 8 && normTitle(e.text).includes(title)));
      const n = old ? old.n : entries.reduce((m, e) => Math.max(m, e.n), 0) + 1;
      const cur = editor.getCursor();
      editor.replaceSelection(`[${n}]`);
      if (!old) {
        const entry = formatEntry(n, it);
        const L = editor.getValue().split('\n');
        let h = -1; L.forEach((l, i) => { if (REF_HEADING.test(l)) h = i; });
        if (h >= 0) {
          let end = h; for (let i = h + 1; i < L.length; i++) { if (/^#{1,6}\s/.test(L[i])) break; if (L[i].trim()) end = i; }
          editor.replaceRange('\n' + entry, { line: end, ch: L[end].length });
        } else {
          const last = L.length - 1;
          editor.replaceRange(`${L[last].trim() ? '\n' : ''}\n---\n\n## ${this.settings.refHeading}\n${entry}\n`, { line: last, ch: L[last].length });
        }
        new Notice(`[${n}] added to the references`);
      } else new Notice(`[${n}] already in the references`);
      editor.setCursor({ line: cur.line, ch: cur.ch + String(n).length + 2 });
      return n;
    }
  }

  // The paper's .bib: the note's `bibliography` property, else the setting. Paths outside the vault need the desktop app.
  async readBib(file) {
    const fm = (this.app.metadataCache.getFileCache(file) || {}).frontmatter || {};
    let p = fm.bibliography || this.settings.bibPath;
    if (Array.isArray(p)) p = p[0];
    if (!p) return { path: '', entries: [] };
    p = String(p).trim();
    let text = null;
    try {
      if (/^(~|\/|[A-Za-z]:\\)/.test(p)) {
        const os = require('os'), fs = require('fs');
        text = fs.readFileSync(p.replace(/^~(?=\/|$)/, os.homedir()), 'utf8');
      } else text = await this.app.vault.adapter.read(normalizePath(p));
    } catch (e) { new Notice('Cannot read the BibTeX file: ' + p, 6000); return { path: p, entries: [] }; }
    return { path: p, entries: parseBib(text) };
  }

  // keys for every reference of the note: the .bib first, then Zotero (asked quietly), then the reference text
  async bibFor(file, text) {
    const refs = referenceEntries(text);
    if (!refs.length) return null;
    const bib = await this.readBib(file);
    const unmatched = refs.some((r) => !matchRef(r, bib.entries, (x) => x.title, (x) => x.doi));
    const items = unmatched ? (await this.zoteroItems(true)) || [] : [];
    const resolved = resolveBibKeys(refs, bib.entries, items);
    const count = (src) => resolved.filter((r) => r.source === src).length;
    return { resolved, bib, keys: new Map(resolved.map((r) => [r.n, r.key])), summary: `.bib ${count('bib')} · Zotero ${count('zotero')} · from the text ${count('text')}` };
  }

  // The note as LaTeX on the clipboard: the body alone (to paste into a paper) or a whole document with a preamble.
  // Citations use BibTeX keys (see bibFor); the document carries its entries in filecontents. Labels follow the
  // theme's Style Settings (Table, Figure, Eq., Hypothesis ...), so \cref prints the same words.
  copyLatex(standalone, checking) {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== 'md') return false;
    if (checking) return true;
    (async () => {
      const text = await this.app.vault.cachedRead(file);
      const fm = (this.app.metadataCache.getFileCache(file) || {}).frontmatter || {};
      const raw = fm.updated || fm.date || fm.created;
      const names = {
        table: tableLabel(), figure: figureLabel(), equation: equationLabel(),
        definition: cssLabel(...BOX_LABEL.def), hypothesis: cssLabel(...BOX_LABEL.hyp), rq: cssLabel(...BOX_LABEL.rq),
      };
      const b = await this.bibFor(file, text);
      const bibEntries = b ? bibEntriesText(b.resolved, b.bib.entries) : '';
      const resolveImage = (name) => { const d = this.app.metadataCache.getFirstLinkpathDest(name, file.path); return d ? d.path : null; };
      const tex = toLatex(text, { standalone, resolveImage, title: file.basename, date: raw ? String(Array.isArray(raw) ? raw[0] : raw).slice(0, 10) : '', names, keys: b ? b.keys : null, bibEntries });
      await navigator.clipboard.writeText(tex);
      const missing = b ? new Set(b.resolved.filter((r) => r.entry).map((r) => r.key)).size : 0;
      new Notice((standalone ? 'Copied the LaTeX document' : 'Copied the LaTeX body') + (b ? `\nCitation keys: ${b.summary}` + (!standalone && missing ? `\n${missing} not in the .bib: run 'Copy BibTeX entries missing from the .bib'` : '') : ''), 8000);
    })().catch((e) => { console.error('srp-citations: latex', e); new Notice('LaTeX conversion failed: ' + e.message); });
    return true;
  }

  // Each reference against the paper's .bib and the Zotero library (app or CSL JSON): missing ones, and ones whose
  // year or first author differ. Meant for notes an AI drafted: a reference nobody has is the first thing to check.
  checkRefs(checking) {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return false;
    if (checking) return true;
    (async () => {
      const file = view.file, text = await this.app.vault.cachedRead(file);
      const refs = referenceEntries(text);
      if (!refs.length) { new Notice('No reference list in this note'); return; }
      const bib = await this.readBib(file);
      const items = (await this.zoteroItems(true)) || [];
      const source = [bib.entries.length ? `.bib (${bib.entries.length})` : '', items.length ? `Zotero (${items.length})` : ''].filter(Boolean).join(' · ');
      if (!source) { new Notice('No library to check against: open Zotero, or set a CSL JSON or BibTeX file in the settings.', 8000); return; }
      const results = checkReferences(refs, bib.entries, items);
      new RefCheckModal(this.app, results, source, (line) => {
        if (view.getMode() === 'preview') view.previewMode.applyScroll(line);
        else { const pos = { line, ch: 0 }; view.editor.setCursor(pos); view.editor.scrollIntoView({ from: pos, to: pos }, true); }
      }).open();
    })().catch((e) => { console.error('srp-citations: check references', e); new Notice('Reference check failed: ' + e.message); });
    return true;
  }

  // BibTeX entries for the note's references that the paper's .bib does not have yet, to append to it
  copyBibtex(checking) {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== 'md') return false;
    if (checking) return true;
    (async () => {
      const b = await this.bibFor(file, await this.app.vault.cachedRead(file));
      if (!b) { new Notice('No reference list in this note'); return; }
      const entries = [...new Set(b.resolved.filter((r) => r.entry).map((r) => r.entry))];
      if (!entries.length) { new Notice(`Every reference is already in ${b.bib.path || 'the .bib'}`); return; }
      await navigator.clipboard.writeText(entries.join('\n\n') + '\n');
      new Notice(`Copied ${entries.length} BibTeX entries (${b.summary})`, 8000);
    })().catch((e) => { console.error('srp-citations: bibtex', e); new Notice('BibTeX conversion failed: ' + e.message); });
    return true;
  }

  // The note's `# Title` (its first heading) carries the date from the properties (updated, else date, else created);
  // the theme prints it under the paper title in PDF.
  markTitleDate(el, ctx, file) {
    const h1 = el.querySelector('h1');
    if (!h1 || !file) return;
    const cache = this.app.metadataCache.getFileCache(file);
    const first = cache && cache.headings && cache.headings[0];
    // PDF export renders without section info, so the heading is matched by its text
    if (!first || first.level !== 1 || (h1.getAttribute('data-heading') || h1.textContent.trim()) !== first.heading) return;
    const fm = ctx.frontmatter || (cache && cache.frontmatter) || {};
    const raw = fm.updated || fm.date || fm.created;
    if (!raw) return;
    const date = String(Array.isArray(raw) ? raw[0] : raw).slice(0, 10);
    h1.setAttribute('data-srp-date', date);
  }

  async labels(file) {
    const c = this.labelCache.get(file.path);
    if (c && c.mtime === file.stat.mtime) return c.labels;
    const labels = collectLabels(await this.app.vault.cachedRead(file));
    this.labelCache.set(file.path, { mtime: file.stat.mtime, labels });
    return labels;
  }

  // ----- reading view / PDF -----

  wrapText(el, regex, make) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (!n.parentElement || n.parentElement.closest('code, pre, a, .srp-cite, .srp-xref, .math')) return NodeFilter.FILTER_REJECT;
        regex.lastIndex = 0;
        return regex.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue, frag = document.createDocumentFragment();
      let last = 0, m;
      regex.lastIndex = 0;
      while ((m = regex.exec(text))) {
        if (m.index > last) frag.append(text.slice(last, m.index));
        frag.append(make(m));
        last = m.index + m[0].length;
      }
      if (last < text.length) frag.append(text.slice(last));
      node.replaceWith(frag);
    }
  }

  wrapCitations(el) {
    this.wrapText(el, CITE, (m) => { const s = document.createElement('span'); s.className = 'srp-cite'; s.textContent = m[0]; return s; });
  }

  wrapXrefs(el, labels) {
    this.wrapText(el, XREF, (m) => {
      const { txt, len } = resolveXref(m[1], labels);
      const s = document.createElement('span');
      s.className = txt ? 'srp-xref' : 'srp-xref is-unresolved';
      s.textContent = txt || m[0];
      if (!txt || len === m[0].length) return s;
      const f = document.createDocumentFragment();
      f.append(s, m[0].slice(len));
      return f;
    });
  }

  markTableCaptions(el, ctx, labels) {
    const info = ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
    for (const p of el.querySelectorAll('p')) {
      if (p.children.length) continue;
      const m = TABLE_CAPTION.exec(p.textContent);
      const fm = m ? null : FIG_CAPTION.exec(p.textContent);
      if (!m && !fm) continue;
      if (fm) {
        // only a `Figure:` line that belongs to an image table; elsewhere it stays ordinary text
        // without section info (PDF export) the caption is matched by its text
        const capText = splitId(fm[2]).text;
        const f = info ? labels.figures.find((x) => x.figTable && x.capInfo && x.capInfo.line >= info.lineStart && x.capInfo.line <= info.lineEnd)
          : labels.figures.find((x) => x.figTable && x.capInfo && x.caption === capText);
        if (!f) continue;
        p.classList.add('srp-figure-caption', f.capInfo.above ? 'is-above' : 'is-below');
        const fhost = p.parentElement;
        (fhost && fhost.children.length === 1 ? fhost : p).classList.add('srp-figcap-block', f.capInfo.above ? 'is-above' : 'is-below');
        p.textContent = f.caption;
        p.setAttribute('data-srp-number', String(f.number));
        if (labels.format) p.setAttribute('data-srp-label', numLabel('fig', f, labels.format));
        continue;
      }
      const { text } = splitId(m[2]);
      p.classList.add('srp-table-caption');
      // the block holding the caption, so CSS can reach the table after it without :has
      // (reading view: the section div that holds only this paragraph; PDF export: the paragraph itself)
      const host = p.parentElement;
      (host && host.children.length === 1 ? host : p).classList.add('srp-caption-block');
      p.textContent = text;
      // reading view: the table whose caption is in this section; PDF export (no section info): by the caption text
      const t = info ? labels.tables.find((x) => x.caption && x.caption.line >= info.lineStart && x.caption.line <= info.lineEnd)
        : labels.tables.find((x) => x.caption && x.caption.text === text);
      if (t && info) p.setAttribute('data-srp-number', String(t.number));
      if (t && info && labels.format) p.setAttribute('data-srp-label', numLabel('tab', t, labels.format));
      // the caption of a wide table goes with it across both columns (ieee)
      if (t && t.cols >= WIDE_TABLE) (host && host.children.length === 1 ? host : p).classList.add('srp-wide-caption'), p.classList.add('srp-wide-caption');
    }
  }

  // `> [!box] Title` callouts get a number in reading order (Box 1, Box 2 …), shown by the theme before the title
  markBoxes(el, ctx, labels) {
    const SEL = '.callout:is([data-callout="box"], [data-callout="definition"], [data-callout="hypothesis"], [data-callout="rq"])';
    const callouts = el.matches && el.matches(SEL) ? [el] : Array.from(el.querySelectorAll(SEL));
    if (!callouts.length || !labels.boxes) return;
    const info = ctx.getSectionInfo ? ctx.getSectionInfo(el) : null;
    const used = new Set();
    for (const c of callouts) {
      const kind = BOX_KIND[c.getAttribute('data-callout')];
      const inner = c.querySelector('.callout-title-inner');
      const { text: title } = splitId(inner ? inner.textContent : '');
      const pool = labels.boxes.filter((x) => x.kind === kind && !used.has(x));
      let b = info ? pool.find((x) => x.line >= info.lineStart && x.line <= info.lineEnd) : null;
      if (!b) b = pool.find((x) => x.title === title) || labels.boxes.find((x) => x.kind === kind && x.title === title);
      if (inner && inner.textContent !== title) inner.textContent = title;
      if (!b) continue;
      used.add(b);
      c.setAttribute('data-srp-number', String(b.number));
      if (inner) inner.setAttribute('data-srp-number', String(b.number));
    }
  }

  markFigureCaptions(el, labels) {
    for (const embed of el.querySelectorAll('.internal-embed')) {
      const alt = (embed.getAttribute('alt') || '').trim();
      const src = (embed.getAttribute('src') || '').split('/').pop();
      if (!isCaptionText(alt, src) || !/\.(png|jpe?g|gif|svg|webp|avif|bmp)$/i.test(src)) continue;
      const { text, id } = splitId(alt);
      embed.setAttribute('data-srp-caption', text);
      const fig = labels.figures.find((f) => (id && f.id === id) || (!id && f.caption === text));
      if (fig) embed.setAttribute('data-srp-number', String(fig.number));
      if (fig && labels.format) embed.setAttribute('data-srp-label', numLabel('fig', fig, labels.format));
    }
  }

  // ----- citations: jump and preview -----

  citationNumber(target) {
    if (!(target instanceof HTMLElement)) return null;
    const el = target.closest('.srp-cite, .cm-hmd-barelink');
    if (!el) return null;
    let text = el.textContent;
    if (!/\d/.test(text)) { const n = el.nextElementSibling; text = n ? n.textContent : ''; }
    const m = /(\d+)/.exec(text);
    return m ? Number(m[1]) : null;
  }

  async references(file) {
    const c = this.refCache.get(file.path);
    if (c && c.mtime === file.stat.mtime) return c.refs;
    const lines = (await this.app.vault.cachedRead(file)).split('\n');
    const refs = new Map();
    lines.forEach((line, i) => {
      const m = REF_LINE.exec(line);
      if (m) refs.set(Number(m[3]), { line: i, text: m[6].replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2').trim() });
    });
    this.refCache.set(file.path, { mtime: file.stat.mtime, refs });
    return refs;
  }

  async onCiteClick(evt) {
    const num = this.citationNumber(evt.target);
    if (num == null) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return;
    const ref = (await this.references(view.file)).get(num);
    if (!ref) return;
    if (view.getMode() === 'preview') view.previewMode.applyScroll(ref.line);
    else { const pos = { line: ref.line, ch: 0 }; view.editor.setCursor(pos); view.editor.scrollIntoView({ from: pos, to: pos }, true); }
  }

  async onCiteHover(evt) {
    const target = evt.target instanceof HTMLElement ? evt.target : null;
    const num = this.citationNumber(target);
    if (num == null) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return;
    const ref = (await this.references(view.file)).get(num);
    if (!ref) return;
    const text = `[${num}] ${ref.text}`;
    if (typeof setTooltip === 'function') setTooltip(target, text, { placement: 'top' });
    else target.setAttribute('aria-label', text);
  }

  // ----- renumber citations by first appearance -----

  // edits the open note through the Editor (keeps cursor, selection, and undo); only changed lines are replaced
  renumber(editor) {
    let report = '';
    const before = editor.getValue();
    const after = ((text) => {
      const lines = text.split('\n');
      let headingAt = -1;
      lines.forEach((l, i) => { if (REF_HEADING.test(l)) headingAt = i; });
      const isRef = (i) => (headingAt < 0 || i > headingAt) && REF_LINE.test(lines[i]);
      const refIdx = [];
      lines.forEach((_, i) => { if (isRef(i)) refIdx.push(i); });
      if (!refIdx.length) { report = 'No numbered reference list found.'; return text; }
      const known = new Set(refIdx.map((i) => Number(REF_LINE.exec(lines[i])[3])));

      const expand = (inner) => {
        const out = [];
        for (const part of inner.split(',')) {
          const r = part.trim().split(/\s*[–-]\s*/).map(Number);
          if (r.length === 2 && r[0] <= r[1]) for (let k = r[0]; k <= r[1]; k++) out.push(k);
          else out.push(r[0]);
        }
        return out;
      };
      const map = new Map();
      let next = 1, inFence = false;
      const bodyLine = (i) => !isRef(i);
      lines.forEach((l, i) => {
        if (/^\s*(```|~~~)/.test(l)) { inFence = !inFence; return; }
        if (inFence || !bodyLine(i)) return;
        CITE.lastIndex = 0;
        let m;
        while ((m = CITE.exec(l))) for (const n of expand(m[0].slice(1, -1))) if (known.has(n) && !map.has(n)) map.set(n, next++);
      });
      const unused = [...known].filter((n) => !map.has(n)).sort((a, b) => a - b);
      for (const n of unused) map.set(n, next++);

      const compress = (nums) => {
        nums = [...new Set(nums)].sort((a, b) => a - b);
        const parts = [];
        for (let k = 0; k < nums.length; k++) {
          let e = k;
          while (e + 1 < nums.length && nums[e + 1] === nums[e] + 1) e++;
          parts.push(e - k >= 2 ? `${nums[k]}–${nums[e]}` : nums.slice(k, e + 1).join(', '));
          k = e;
        }
        return parts.join(', ');
      };
      let changed = 0;
      inFence = false;
      const out = lines.map((l, i) => {
        if (/^\s*(```|~~~)/.test(l)) { inFence = !inFence; return l; }
        if (inFence || !bodyLine(i)) return l;
        return l.replace(CITE, (c) => {
          const nums = expand(c.slice(1, -1));
          if (!nums.every((n) => known.has(n))) return c;
          const r = `[${compress(nums.map((n) => map.get(n)))}]`;
          if (r !== c) changed++;
          return r;
        });
      });
      const entries = refIdx.map((i) => {
        const m = REF_LINE.exec(lines[i]);
        return { n: map.get(Number(m[3])), line: `${m[1]}${m[2]}${map.get(Number(m[3]))}${m[4]}${m[5]}${m[6]}` };
      }).sort((a, b) => a.n - b.n);
      refIdx.forEach((i, k) => { out[i] = entries[k].line; });
      report = `Renumbered ${map.size} references (${changed} citations changed${unused.length ? `, ${unused.length} uncited kept at the end` : ''}).`;
      return out.join('\n');
    })(before);
    if (after !== before) {
      const a = after.split('\n'), b = before.split('\n');
      const changes = [];
      b.forEach((l, i) => { if (a[i] !== l) changes.push({ from: { line: i, ch: 0 }, to: { line: i, ch: l.length }, text: a[i] }); });
      editor.transaction({ changes });
    }
    new Notice(report);
  }

  // ----- PDF page estimate -----

  printSetup() {
    const mm = 96 / 25.4;
    let page = { w: 210, h: 297 }, margin = [15, 15, 15, 15], font = null;
    const sizes = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };
    const conf = this.app.vault.getConfig && this.app.vault.getConfig('pdfExportSettings');
    if (conf && sizes[conf.pageSize]) page = { w: sizes[conf.pageSize][0], h: sizes[conf.pageSize][1] };
    if (conf && conf.landscape) page = { w: page.h, h: page.w };
    const scale = conf && conf.downscalePercent ? conf.downscalePercent / 100 : 1;
    const toMm = (v) => { const m = /([\d.]+)\s*(mm|cm|in|px|pt)/.exec(v); if (!m) return null; const n = parseFloat(m[1]); return { mm: n, cm: n * 10, in: n * 25.4, px: n / mm, pt: n * 25.4 / 72 }[m[2]]; };
    for (const sheet of document.styleSheets) {
      let rules; try { rules = sheet.cssRules; } catch (e) { continue; }
      for (const r of rules) {
        if (!(r instanceof CSSMediaRule) || !/print/.test(r.conditionText || r.media.mediaText)) continue;
        for (const inner of r.cssRules) {
          if (inner instanceof CSSPageRule) {
            const size = inner.style.getPropertyValue('size').trim();
            if (sizes[size]) page = { w: sizes[size][0], h: sizes[size][1] };
            const mg = inner.style.getPropertyValue('margin').trim().split(/\s+/).map(toMm).filter((x) => x != null);
            if (mg.length) margin = [mg[0], mg[1] ?? mg[0], mg[2] ?? mg[0], mg[3] ?? mg[1] ?? mg[0]];
          } else if (inner instanceof CSSStyleRule && inner.selectorText === '.markdown-preview-view' && inner.style.fontSize) {
            font = inner.style.fontSize;
          }
        }
      }
    }
    // Export "downscale" shrinks the content, so more of it fits: lay out wider and taller by 1/scale.
    return { width: (page.w - margin[1] - margin[3]) * mm / scale, height: (page.h - margin[0] - margin[2]) * mm / scale, font };
  }

  schedulePages(ms) { clearTimeout(this.pageTimer); this.pageTimer = setTimeout(() => this.updatePages(false), ms); }

  async updatePages(force) {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) { this.pageItem.setText(''); return; }
    // Writing Tracker shows pages per section in its panel: the status bar count stays out of its way (the command
    // still counts on request)
    const wt = this.app.plugins && this.app.plugins.enabledPlugins && this.app.plugins.enabledPlugins.has('writing-tracker');
    if (wt && !force) { this.pageItem.setText(''); return; }
    const file = view.file;
    let text = await this.app.vault.cachedRead(file);
    text = text.replace(/^---\n[\s\S]*?\n---\n?/, '');
    const lines = text.split('\n');
    const cut = lines.findIndex((l) => REF_HEADING.test(l));
    const body = cut >= 0 ? lines.slice(0, cut).join('\n') : text;
    const setup = this.printSetup();
    const host = document.body.createDiv({ cls: 'srp-page-measure' });
    // layout lives in styles.css; only the measured page width and font size are passed as variables
    host.style.setProperty('--srp-measure-width', `${setup.width}px`);
    if (setup.font) host.style.setProperty('--srp-measure-font', setup.font);
    const el = host.createDiv({ cls: 'markdown-preview-view markdown-rendered' });
    const comp = new Component();
    comp.load();
    try {
      await MarkdownRenderer.render(this.app, body, el, file.path, comp);
      await new Promise((r) => setTimeout(r, 400));
      const pages = el.scrollHeight / setup.height;
      this.pageItem.setText(`PDF ≈ ${pages.toFixed(1)}p`);
      setTooltip(this.pageItem, cut >= 0 ? 'Estimated PDF pages, references excluded. Click to recount.' : 'Estimated PDF pages. Click to recount.', { placement: 'top' });
    } finally {
      comp.unload();
      host.remove();
    }
  }
};
