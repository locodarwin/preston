// The fixed colors of what is exported: dark words on white, whatever the app looks like.
import type { HighlightColor } from '../docs/formatting';

export const HIGHLIGHT_HEX: Record<HighlightColor, string> = {
	yellow: 'FFF2A8',
	green: 'CDEFC8',
	blue: 'CFE5FF',
	pink: 'FFD6E8',
	red: 'FFD0CC',
	orange: 'FFE0B8',
	purple: 'E4D8FF',
	gray: 'E3E3E3'
};

const HUES: Record<string, [soft: string, full: string]> = {
	blue: ['#dbeafe', '#2563eb'],
	green: ['#dcfce7', '#16a34a'],
	purple: ['#ede9fe', '#7c3aed'],
	amber: ['#fef3c7', '#d97706'],
	teal: ['#ccfbf1', '#0d9488'],
	pink: ['#fce7f3', '#db2777'],
	red: ['#fee2e2', '#dc2626']
};
const SERIES = ['#2563eb', '#d97706', '#16a34a', '#7c3aed', '#db2777', '#0d9488'];

const COLORS: Record<string, string> = {
	'--diagram-text': '#1f2328',
	'--diagram-node-bg': '#f3f4f6',
	'--diagram-node-border': '#8b949e',
	'--diagram-group-bg': '#fafafa',
	'--diagram-line': '#57606a',
	'--diagram-note-bg': '#fef9c3',
	'--border': '#d0d7de',
	'--border-strong': '#8b949e',
	'--surface-0': '#ffffff',
	'--surface-1': '#f6f8fa',
	'--surface-2': '#eef1f4',
	'--surface-3': '#e3e7eb',
	'--accent': '#2563eb',
	'--accent-soft': '#dbeafe',
	'--accent-contrast': '#ffffff',
	'--danger': '#dc2626',
	'--text-secondary': '#57606a',
	...Object.fromEntries(
		Object.entries(HUES).flatMap(([name, [soft, full]]) => [
			[`--palette-${name}-soft`, soft],
			[`--palette-${name}`, full]
		])
	),
	...Object.fromEntries(SERIES.map((c, i) => [`--chart-series-${i + 1}`, c]))
};

/** A diagram with these colors in it, in place of the names of the app's. */
export const inInk = (svg: string) =>
	svg.replace(/var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)/g, (_, name) => COLORS[name] ?? '#1f2328');

export const PAGE_CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0 auto;padding:32px 20px 64px;max-width:760px;background:#fff;color:#1f2328;font:16px/1.6 system-ui,sans-serif;overflow-wrap:break-word}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.4em 0 .5em;break-after:avoid}
h1{font-size:1.9em;margin-top:0}
article h1:not(.title){font-size:1.6em;margin-top:1.4em}
h2{font-size:1.4em}h3{font-size:1.2em}h4,h5,h6{font-size:1em}
p{margin:.6em 0}
a{color:#0b57d0}
img,svg{max-width:100%;height:auto}
figure{margin:1em 0;break-inside:avoid}
figure.left{float:left;margin:.3em 1.2em .6em 0}
figure.right{float:right;margin:.3em 0 .6em 1.2em}
figure.center{margin-left:auto;margin-right:auto}
figure img{display:block;width:100%}
figcaption{color:#57606a;font-size:.88em;margin-top:.4em;text-align:center}
blockquote{margin:1em 0;padding:.1em 0 .1em 1em;border-left:3px solid #d0d7de;color:#444c56}
pre{margin:1em 0;padding:12px 14px;border:1px solid #e3e7eb;border-radius:6px;background:#f6f8fa;font:.88em/1.5 ui-monospace,monospace;white-space:pre-wrap}
code{font-family:ui-monospace,monospace;font-size:.92em;background:#f3f4f6;border-radius:4px;padding:.1em .3em}
pre code{background:none;padding:0;font-size:1em}
table{border-collapse:collapse;margin:1em 0;max-width:100%}
th,td{border:1px solid #d0d7de;padding:6px 10px;text-align:left;vertical-align:top}
th{background:#f6f8fa}
td>:first-child,th>:first-child{margin-top:0}td>:last-child,th>:last-child{margin-bottom:0}
hr{border:0;border-top:1px solid #d0d7de;margin:2em 0;clear:both}
li>p{margin:.2em 0}
ul.tasks{list-style:none;padding-left:.2em}
ul.tasks ul.tasks{padding-left:1.6em}
ul.tasks>li{display:flex;gap:.5em}
ul.tasks>li>div{flex:1;min-width:0}
ul.tasks>li>input{margin-top:.75em}
aside{margin:1em 0;padding:.6em 1em;border-left:4px solid #2563eb;background:#f3f7ff;break-inside:avoid}
aside strong.kind{display:block;font-size:.85em}
aside.tip{border-color:#16a34a;background:#f2fbf4}
aside.important{border-color:#7c3aed;background:#f7f4ff}
aside.warning{border-color:#d97706;background:#fffaf0}
aside.caution{border-color:#dc2626;background:#fff5f5}
.columns{display:flex;gap:24px}.columns>div{min-width:0}
details{margin:.8em 0}summary{font-weight:600;cursor:pointer}
.about{color:#57606a;font-size:.9em;margin:0 0 1.4em}
.about p{margin:.2em 0}
.about table{margin:.6em 0}
.files{margin-top:2em;padding-top:1em;border-top:1px solid #d0d7de;font-size:.92em;clear:both}
nav ul{list-style:none;padding-left:1.2em}nav>ul{padding-left:0}
math{font-size:1.08em}
@media(max-width:560px){.columns{display:block}}
@media print{
@page{margin:18mm 16mm}
body{max-width:none;padding:0;font-size:11pt}
article+article,nav+article{break-before:page}
a{color:inherit}
pre,tr,img{break-inside:avoid}
}
`;
