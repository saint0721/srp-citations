'use strict';
// Unit checks for the pure parts of main.js (labels and equations, cross-references, LaTeX, BibTeX keys, the
// reference check), with obsidian and CodeMirror stubbed. Run: node tests/run.js  (no dependencies; CI runs it
// before every release). Exit code 1 on any failure.
const fs = require('fs'), path = require('path'), Module = require('module');
const MAIN = path.join(__dirname, '..', 'main.js');
const stub = { Plugin: class {}, MarkdownView: class {}, MarkdownRenderer: {}, Component: class {}, Notice: class {}, setTooltip() {}, SuggestModal: class {}, Modal: class {}, PluginSettingTab: class {}, Setting: class {}, requestUrl() {}, normalizePath: (x) => x };
const cm = { ViewPlugin: { fromClass: () => ({}) }, Decoration: {}, WidgetType: class {}, RangeSetBuilder: class {} };
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'obsidian') return stub;
  if (req.startsWith('@codemirror/')) return cm;
  return load.call(this, req, ...rest);
};
global.getComputedStyle = () => ({ getPropertyValue: () => '' });
global.document = { body: {} };
const m = new Module(MAIN);
m.filename = MAIN;
m._compile(fs.readFileSync(MAIN, 'utf8') + '\nmodule.exports.__t = { noteFormat, collectLabels, xrefText, resolveXref, toLatex, texInline, parseBib, resolveBibKeys, referenceEntries, bibEntriesText, checkReferences };', MAIN);
const T = m.exports.__t;

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

// ---- equations and cross-references ----
const note = [
  '---', 'updated: 2026-12-11', '---',
  '# 수식 테스트', '',
  '$$', 'E = mc^2 % {#eq:energy}', '$$', '',
  'Unlabelled: $$a+b$$ inline display.', '',
  '```', '$$ not math in a fence $$', '```', '',
  '> [!hypothesis] 가설 {#hyp:main}', '> $$', '> F = ma % {#eq:newton}', '> $$', '',
  '$$x^2 % {#eq:한글}$$', '',
  '@eq:energy와 @eq:newton, @eq:한글은 @hyp:main을 따름. @eq:none',
].join('\n');
const L = T.collectLabels(note);
eq('equations: lines, labels, numbers (fence skipped)', L.equations.map((e) => [e.line, e.end, e.id, e.number]), [[5, 7, 'eq:energy', 1], [9, 9, null, null], [16, 18, 'eq:newton', 2], [20, 20, 'eq:한글', 3]]);
eq('xref eq', T.xrefText('eq:newton', L), 'Eq. (2)');
eq('xref with a Hangul particle', T.resolveXref('eq:energy와', L), { txt: 'Eq. (1)', len: 10 });
eq('xref Hangul id', T.resolveXref('eq:한글은', L), { txt: 'Eq. (3)', len: 6 });
eq('xref unknown', T.resolveXref('eq:none', L).txt, null);

// ---- document formats (cssclasses: ieee / thesis) ----
eq('format: inline list', T.noteFormat(['---', 'cssclasses: [booktabs, ieee]', '---']), 'ieee');
eq('format: block list', T.noteFormat(['---', 'cssclasses:', '  - thesis', '---']), 'thesis');
eq('format: none', T.noteFormat(['---', 'tags: [x]', '---']), null);
const fmtNote = (f) => ['---', `cssclasses: [${f}]`, '---', '# T', '', '## One', '',
  'Table: A {#tab:a}', '', '| x |', '| - |', '| 1 |', '',
  '## Two', '', 'Table: B {#tab:b}', '', '| x |', '| - |', '| 1 |', '',
  'Table: C {#tab:c}', '', '| x |', '| - |', '| 1 |', '', '![[f.png|Fig {#fig:f}]]', '',
  '## References', '\\[1\\] x'].join('\n');
const LI = T.collectLabels(fmtNote('ieee')), LT = T.collectLabels(fmtNote('thesis')), LD = T.collectLabels(fmtNote('x'));
eq('ieee: Table I / III, Fig. 1', [T.xrefText('tab:a', LI), T.xrefText('tab:c', LI), T.xrefText('fig:f', LI)], ['Table I', 'Table III', 'Fig. 1']);
eq('thesis: numbered per chapter', [T.xrefText('tab:a', LT), T.xrefText('tab:b', LT), T.xrefText('tab:c', LT), T.xrefText('fig:f', LT)], ['<Table 1-1>', '<Table 2-1>', '<Table 2-2>', '<Figure 2-1>']);
eq('no format: Table 3', T.xrefText('tab:c', LD), 'Table 3');
eq('table columns recorded (wide from 4)', T.collectLabels('Table: W\n\n| a | b | c | d |\n| - | - | - | - |\n| 1 | 2 | 3 | 4 |').tables[0].cols, 4);
const ieeeDoc = T.toLatex(fmtNote('ieee'), { standalone: true });
eq('ieee note: IEEEtran journal class, IEEE words', [ieeeDoc.includes('\\documentclass[journal]{IEEEtran}'), ieeeDoc.includes('\\crefname{figure}{Fig.}{Fig.}')], [true, true]);
eq('other notes: article', T.toLatex(fmtNote('x'), { standalone: true }).includes('\\documentclass[11pt]{article}'), true);

// ---- inline LaTeX ----
const st = { ids: L.ids, footnotes: new Map([['1', 'A *note*.']]) };
eq('escape', T.texInline('50% & #1_a {b}', st), '50\\% \\& \\#1\\_a \\{b\\}');
eq('cite', T.texInline('as shown [1, 3–5] and \\[2\\].', st), 'as shown \\cite{r1,r3,r4,r5} and \\cite{r2}.');
eq('cite only numbers in the list', T.texInline('see [1] and [29]', { ...st, refNums: new Set([1]) }), 'see \\cite{r1} and [29]');
eq('math kept, bold, italic', T.texInline('mass $m_1$ and **bold** *it*', st), 'mass $m_1$ and \\textbf{bold} \\emph{it}');
eq('Markdown-escaped * in math', T.texInline('$p^\\*$', st), '$p^*$');
eq('links', T.texInline('[site](https://a.org/x_y#z) [[Note|alias]] [[Other]]', st), '\\href{https://a.org/x_y\\#z}{site} alias Other');
eq('xref', T.texInline('@eq:energy와 @hyp:main', st), '\\cref{eq:energy}와 \\cref{hyp:main}');
eq('footnote', T.texInline('text[^1]', st), 'text\\footnote{A \\emph{note}.}');
eq('inline code', T.texInline('`a_b%`', st), '\\texttt{a\\_b\\%}');

// ---- blocks ----
const tex = T.toLatex(note, { standalone: false });
eq('labelled equation', tex.includes('\\begin{equation}\\label{eq:energy}\nE = mc^2\n\\end{equation}'), true);
eq('theorem box with equation', tex.includes('\\begin{hypothesis}[가설]\\label{hyp:main}\n\\begin{equation}\\label{eq:newton}'), true);
eq('fence kept verbatim', tex.includes('\\begin{verbatim}\n$$ not math in a fence $$\n\\end{verbatim}'), true);
const tables = ['표: Short {#tab:s}', '', '| A | B |', '| :-- | --: |', '| 1 | 2 |', '',
  '표: Long {#tab:l}', '', '| 항목 | 설명 |', '| --- | --- |', '| 첫째 | 한국어로 길게 쓴 설명이 들어가서 한 줄로는 쪽 너비를 넘는 칸의 내용 |', '',
  '| ![[a.png\\|300]] |', '| :---: |', '', '그림: Below {#fig:b}'].join('\n');
const tt = T.toLatex(tables, {});
eq('short table: tabular with alignment', tt.includes('\\begin{tabular}{lr}'), true);
eq('long table: tabularx, wrapping column', tt.includes('\\begin{tabularx}{\\linewidth}{l>{\\raggedright\\arraybackslash}X}'), true);
eq('captions and labels', ['\\caption{Short}\\label{tab:s}', '\\caption{Long}\\label{tab:l}', '\\caption{Below}\\label{fig:b}'].every((x) => tt.includes(x)), true);
eq('figure table: escaped bar is not part of the file', tt.includes('\\includegraphics[width=0.8\\linewidth]{a.png}'), true);
eq('figure keeps its vault path in a comment', T.toLatex(tables, { resolveImage: (f) => 'Attachments/' + f }).includes('{a.png}  % vault: Attachments/a.png'), true);
eq('document loads xurl (long URLs break)', T.toLatex('x', { standalone: true }).includes('\\usepackage{xurl}'), true);

// ---- BibTeX keys ----
const bib = T.parseBib(fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.bib'), 'utf8'));
eq('parseBib: entries, @comment skipped', bib.map((b) => b.key), ['ZHANG2023153', 'arazo2020pseudo', 'he2016resnet']);
eq('parseBib: year, first author, quoted title', [bib[0].year, bib[0].family, bib[1].family, bib[2].title], ['2023', 'Zhang', 'Arazo', 'Deep Residual Learning for Image Recognition']);
const refNote = ['Quality [1], DOI [2], Zotero [3], text [4, 5].', '', '---', '', '## References',
  `\\[1\\] Z. Zhang et al., ${bib[0].title}, ISPRS, 2023.`,
  '\\[2\\] Someone, a title that differs, Venue, 2020. https://doi.org/10.1109/IJCNN48605.2020.9207304',
  '\\[3\\] A. Vaswani et al., Attention Is All You Need, NeurIPS, 2017.',
  '\\[4\\] B. Kim, 한국어 제목의 보고서, 기관, 2024.',
  '\\[5\\] [OpenAI, GPT-4 Technical Report, 2023](https://arxiv.org/abs/2303.08774).'].join('\n');
const items = [{ key: 'Z1', citationKey: '', type: 'conferencePaper', title: 'Attention Is All You Need', creators: [{ family: 'Vaswani', given: 'Ashish' }], venue: 'NeurIPS', year: '2017', doi: '', url: '' }];
const R = T.resolveBibKeys(T.referenceEntries(refNote), bib, items);
eq('keys: .bib, DOI, Zotero, text', R.map((r) => [r.n, r.key, r.source]), [[1, 'ZHANG2023153', 'bib'], [2, 'arazo2020pseudo', 'bib'], [3, 'vaswani2017attention', 'zotero'], [4, 'kim2024', 'text'], [5, 'openai2023gpt4', 'text']]);
eq('entries only for what the .bib lacks', R.map((r) => !!r.entry), [false, false, true, true, true]);
const keys = new Map(R.map((r) => [r.n, r.key]));
eq('cite with keys', T.toLatex(refNote, { keys }).split('\n')[0], 'Quality \\cite{ZHANG2023153}, DOI \\cite{arazo2020pseudo}, Zotero \\cite{vaswani2017attention}, text \\cite{kim2024,openai2023gpt4}.');
eq('no thebibliography with keys', /thebibliography/.test(T.toLatex(refNote, { keys })), false);
eq('document entries once per key', T.bibEntriesText([{ key: 'k', entry: '@misc{k}' }, { key: 'k', entry: '@misc{k}' }], []), '@misc{k}');

// ---- reference check ----
const chk = ['## References',
  `\\[1\\] Z. Zhang et al., ${bib[0].title}, ISPRS, 2023.`,
  `\\[2\\] Z. Zhang et al., ${bib[0].title}, ISPRS, 2021.`,
  `\\[3\\] J. Park, ${bib[0].title}, ISPRS, 2023.`,
  '\\[4\\] A. Vaswani et al., Attention Is All You Need, NeurIPS, 2017.',
  '\\[5\\] X. Ghost, A paper that does not exist anywhere at all, Nowhere, 2025.'].join('\n');
const C = T.checkReferences(T.referenceEntries(chk), bib, items);
eq('check: status and source', C.map((r) => [r.n, r.status, r.where]), [[1, 'ok', '.bib'], [2, 'differs', '.bib'], [3, 'differs', '.bib'], [4, 'ok', 'Zotero'], [5, 'missing', '']]);
eq('check: notes', C.map((r) => r.notes.length), [0, 1, 1, 0, 0]);
eq('check: lines', C.map((r) => r.line), [1, 2, 3, 4, 5]);

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
