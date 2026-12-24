// Files from elsewhere: that nothing in one gets through that runs or loads, that none takes
// the app down, and that what can be edited is what the file shows.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { keyBetween } from '../../sync/sortkey';
import type { Shape } from '../model';
import { drawingSvg } from '../paint';
import { DRAWING_STARTERS } from '../starters';
import { plainPaint } from '../testhost.svelte';
import { roughMeasure } from '../text';
import { treeOf } from '../tree';
import { cleanSvg, pictureIn } from './clean';
import { colorIn } from './color';
import { MAX_PIECES, openSvg, type Opened } from './read';
import { readXml, type Node } from './xml';

let n = 0;
const open = (text: string) =>
	openSvg(text, { newId: () => `s${++n}`, keyBetween, measure: roughMeasure });
const svg = (inside: string, attrs = 'viewBox="0 0 400 400"') =>
	`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${inside}</svg>`;
const only = (text: string): Shape => {
	const { shapes } = open(text);
	expect(shapes).toHaveLength(1);
	return shapes[0];
};
/** All that is drawn of a file: its pictures, and the drawing as it is saved. */
const kept = (o: Opened): string => {
	const images = new Map(o.pictures.map((p, i) => [`picture:${i}`, p]));
	const paint = {
		...plainPaint,
		image: (id: string) => {
			const p = images.get(id);
			return p?.svg ?? (p ? `data:${p.type};base64,${p.base64}` : null);
		}
	};
	return [
		...o.pictures.map((p) => p.svg ?? ''),
		drawingSvg(o.shapes, paint, o.title, '#ffffff')
	].join('\n');
};
const PNG =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const gradient =
	'<linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>';

/** Goes over markup of ours the way a browser would, for anything that runs or loads. */
function harmless(markup: string) {
	const elements = new Set<string>();
	const look = (node: Node) => {
		elements.add(node.name);
		for (const [k, v] of node.attrs) {
			expect(k).not.toMatch(/^on/i);
			expect(k).not.toBe('style');
			if (/href$/i.test(k))
				expect(v).toMatch(/^(#p\d+|data:image\/(png|jpeg|gif|webp|svg\+xml);base64,)/);
			else expect(v).not.toMatch(/:\/\/|javascript:|data:|@import|expression|\\/i);
			for (const [u] of v.matchAll(/url\s*\([^)]*\)?/gi)) expect(u).toMatch(/^url\(#p\d+\)$/);
		}
		for (const c of node.children) if (typeof c !== 'string') look(c);
	};
	look(readXml(markup).root);
	for (const name of [
		'script',
		'style',
		'foreignObject',
		'animate',
		'set',
		'iframe',
		'a',
		'feImage'
	])
		expect(elements).not.toContain(name);
	expect(markup).not.toMatch(/<!|<\?|&(?!amp;|lt;|gt;|quot;)/);
}

const EVIL: Record<string, string> = {
	script: '<script>alert(1)</script><script href="//evil.example/a.js"/>',
	'a script in CDATA, and one in another name':
		'<script><![CDATA[alert(1)]]></script><SCRIPT>alert(1)</SCRIPT>',
	'a script of HTML': '<x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(1)</x:script>',
	'on* attributes':
		'<rect width="9" height="9" onclick="alert(1)" ONLOAD="alert(1)" onmouseover="alert(1)"/>',
	foreignObject:
		'<foreignObject width="99" height="99"><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/><iframe src="//evil.example"/></body></foreignObject>',
	'a javascript link': '<a href="javascript:alert(1)"><rect width="9" height="9"/></a>',
	'a javascript link with holes in it':
		'<a xlink:href=" java&#x09;script&#58;alert(1)"><circle r="9"/></a>',
	'a link elsewhere': '<a href="https://evil.example/"><rect width="9" height="9"/></a>',
	'a picture elsewhere': '<image href="https://evil.example/p.png" width="9" height="9"/>',
	'a page as a picture':
		'<image href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==" width="9" height="9"/>',
	'an SVG with a script as a picture': `<image width="9" height="9" href="data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="5" height="5" fill="url(https://evil.example)"/></svg>')}"/>`,
	'something that says it is a PNG': `<image width="9" height="9" href="data:image/png;base64,${btoa('<svg onload="alert(1)">')}"/>`,
	'part of another file':
		'<use href="https://evil.example/a.svg#x"/><use xlink:href="data:image/svg+xml;base64,AAAA#x"/>',
	'@import and url() in styles':
		'<style>@import url("https://evil.example/a.css"); @import "//evil.example/b"; @font-face{font-family:x;src:url(https://evil.example/f)} rect{fill:url(https://evil.example/#a);filter:url("//evil.example/#f");background:url(javascript:alert(1))}</style><rect width="9" height="9"/>',
	'url() in attributes':
		'<rect width="9" height="9" fill="url(https://evil.example/#a) red" style="stroke:url(//evil.example#b);mask:url(https://evil.example/#m);clip-path:url( \'https://evil.example#c\' )"/>',
	'url() written in codes':
		'<rect width="9" height="9" style="fill:\\75\\72\\6c(https://evil.example/);filter:u\\72l(//evil.example)"/>',
	'styles that run':
		'<rect width="9" height="9" style="width:expression(alert(1));-moz-binding:url(//evil.example/x#y);behavior:url(//evil.example)"/>',
	animations:
		'<rect id="r" width="9" height="9"><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="x" values="1;2" onbegin="alert(1)"/></rect>',
	'effects that name what is elsewhere': `<filter id="f"><feImage href="https://evil.example/p.png"/><feGaussianBlur stdDeviation="2"/></filter><pattern id="q" width="4" height="4" href="https://evil.example/#p"><image href="https://evil.example/x.png" width="4" height="4" onload="alert(1)"/><script>alert(1)</script></pattern>${gradient}<g filter="url(#f)" onclick="alert(1)"><rect width="40" height="40" fill="url(#q)"/><rect width="4" height="4" fill="url(#g)" style="mask:url(https://evil.example/#m)"/><foreignObject><p xmlns="http://www.w3.org/1999/xhtml">x</p></foreignObject><a href="javascript:alert(1)"><circle r="4"/></a></g>`,
	'markup in names and words': `<g filter="url(#f)" id="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"><text font-family="x&quot; onload=&quot;alert(1)">&lt;script&gt;alert(1)&lt;/script&gt;</text></g><filter id="f"><feOffset result="&quot; onload=&quot;alert(1)" dx="1"/></filter><text id="&quot;onload=&quot;alert(1)" y="20">&lt;img src=x onerror=alert(1)&gt;</text>`
};

describe('a file from elsewhere keeps nothing that runs or loads', () => {
	it.each(Object.entries(EVIL))('%s', (_, inside) => {
		const o = open(svg(inside));
		const all = kept(o);
		expect(all + JSON.stringify(o.shapes)).not.toContain('evil.example');
		expect(all).not.toMatch(/javascript|<script|<iframe|<foreignObject|<animate|<set|@import/i);
		for (const p of o.pictures) if (p.svg) harmless(p.svg);
		harmless(cleanSvg(svg(inside)));
		const page = drawingSvg(o.shapes, plainPaint, '', null);
		const look = (node: Node) => {
			for (const k of node.attrs.keys()) expect(k).not.toMatch(/^on/i);
			for (const c of node.children) if (typeof c !== 'string') look(c);
		};
		look(readXml(page).root);
	});
	it('and says what was taken out', () => {
		const { removed, shapes } = open(
			svg(
				`${EVIL.script}${EVIL['a link elsewhere']}<a href="http://b.example"><circle r="4"/></a><a href="#here"><circle r="4"/></a>${EVIL['a picture elsewhere']}${EVIL.animations}<foreignObject/>`
			)
		);
		expect(removed).toEqual({ scripts: 3, links: 2, outside: 1, html: 1, motion: 2 });
		expect(shapes).toHaveLength(4);
		expect(open(svg('<rect width="9" height="9" fill="url(#gone) red"/>')).removed).toEqual({
			...{ scripts: 0, links: 0, outside: 0, html: 0, motion: 0 }
		});
	});
	it('entities are not read, whatever they stand for', () => {
		const bomb = `<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY x SYSTEM "file:///etc/passwd"><!ENTITY s "<script>alert(1)</script>"><!ENTITY ns "http://www.w3.org/2000/svg">]>`;
		const { shapes } = open(
			`<?xml version="1.0"?>${bomb}<svg xmlns="&ns;" viewBox="0 0 400 400"><text y="8">&b;&x;&s;&amp;&#65;</text></svg>`
		);
		expect(shapes.map((s) => s.text)).toEqual(['&A']);
	});
});

describe('a file made to be too much', () => {
	const quick = (run: () => unknown) => {
		const start = performance.now();
		run();
		expect(performance.now() - start).toBeLessThan(5000);
	};
	const refused = (text: string) =>
		quick(() => expect(() => open(text)).toThrow(/too large|not an SVG/));

	it('a million elements', () => refused(svg('<g/>'.repeat(1_000_000))));
	it('a million elements in each other', () => refused(svg('<g>'.repeat(1_000_000))));
	it('more letters than a file may have', () => refused(svg(' '.repeat(10_000_001))));
	it('attributes without end', () =>
		refused(svg(`<g ${Array.from({ length: 5000 }, (_, i) => `a${i}="1"`).join(' ')}/>`)));
	it('uses of uses', () => {
		const uses = (i: number) => `<use href="#u${i}"/>`.repeat(10);
		const layers = Array.from({ length: 12 }, (_, i) => `<g id="u${i + 1}">${uses(i)}</g>`).join(
			''
		);
		refused(svg(`<defs><rect id="u0" width="1" height="1"/>${layers}</defs><use href="#u12"/>`));
		// The same where a browser would have to draw it: inside what stays as it looks.
		refused(
			svg(
				`<defs><filter id="f"/><rect id="u0" width="1" height="1"/>${layers}</defs><g filter="url(#f)"><use href="#u12"/></g>`
			)
		);
		quick(() => expect(() => cleanSvg(svg(`<rect id="u0"/>${layers}`))).toThrow());
	});
	it('uses, gradients, patterns and masks that name themselves', () => {
		quick(() => {
			const o = open(
				svg(`<g id="a"><rect width="5" height="5"/><use href="#b"/></g><g id="b"><use href="#a"/></g>
				<linearGradient id="g" href="#h"/><linearGradient id="h" href="#g"/>
				<pattern id="p" width="1" height="1"><rect width="1" height="1" fill="url(#p)"/></pattern>
				<mask id="m" mask="url(#m)"><use href="#u"/></mask>
				<rect id="u" width="9" height="9" fill="url(#g)"/>
				<rect width="9" height="9" fill="url(#p)" mask="url(#m)"/>`)
			);
			for (const p of o.pictures) harmless(p.svg!);
		});
	});
	it('names in names without end', () => {
		const chain = Array.from(
			{ length: 20_000 },
			(_, i) => `<g id="c${i}"><use href="#c${i + 1}"/></g>`
		);
		quick(() => {
			try {
				open(svg(`<defs>${chain.join('')}</defs><use href="#c0"/>`));
			} catch (err) {
				expect(String(err)).toMatch(/too large/);
			}
			cleanSvg(svg(`<defs>${chain.join('')}</defs><use href="#c0"/>`));
		});
		expect(true).toBe(true);
	});
	it('styles that fit everything, over and over', () => {
		const rules = '*{fill:red}'.repeat(2900);
		refused(svg(`<style>${rules}</style>${'<rect width="1" height="1"/>'.repeat(5000)}`));
	});
	it('numbers no drawing could hold', () => {
		quick(() => {
			const o = open(
				svg(`<rect x="1e999" y="-1e999" width="1e308" height="1e308"/><path d="M1e300 1e300L-1e300 9e99A1e99 1e-99 1e9 1 1 5 5"/>
				<circle cx="NaN" r="Infinity"/><g transform="scale(1e300) matrix(1e200 0 0 1e200 1e99 0) rotate(1e400)"><rect width="5" height="5" stroke="red" stroke-width="1e99"/></g>
				<rect width="5" height="5" stroke="red" stroke-width="1e99" stroke-dasharray="1e99 0 -5"/><text font-size="1e99">x</text><text font-size="0">x</text>`)
			);
			for (const s of o.shapes) {
				for (const v of Object.values(s.box)) {
					expect(Number.isFinite(v)).toBe(true);
					expect(Math.abs(v)).toBeLessThanOrEqual(1_000_000);
				}
				expect(s.style.width ?? 0).toBeLessThanOrEqual(1000);
				for (const p of s.points ?? [])
					for (const v of p) expect(Math.abs(v)).toBeLessThanOrEqual(1_000_000);
			}
		});
		for (const view of ['0 0 0 0', '0 0 -5 5', '0 0 1e-300 1e-300', '0 0 1e300 1e300', 'a b c d'])
			quick(() => {
				const o = open(svg('<rect width="5" height="5"/>', `viewBox="${view}"`));
				expect(Object.values(o.page).every(Number.isFinite), view).toBe(true);
			});
	});
	it('paths and lists of a million numbers', () => {
		quick(() => {
			const o = open(
				svg(
					`<path stroke="red" d="M0 0${'l1 1'.repeat(1_000_000)}"/><rect width="5" height="5" transform="${'rotate(1)'.repeat(100_000)}"/>`
				)
			);
			expect(o.pieces).toBe(1);
		});
	});
	it('things that would take a careless search forever', () => {
		quick(() => {
			for (const evil of [
				`<style>${'/*'.repeat(200_000)}</style>`,
				`<style>${'a{'.repeat(100_000)}</style>`,
				`<style>${'url('.repeat(100_000)}</style>`,
				`<rect width="5" height="5" style="${'fill:url('.repeat(50_000)}" fill="${' '.repeat(100_000)}url"/>`,
				`<rect width="5" height="5" transform="${'rotate('.repeat(100_000)}"/>`,
				`<style>url(${' '.repeat(500_000)}#a) url${' '.repeat(500_000)}</style>`,
				`<rect width="5" height="5" style="fill:url(${' '.repeat(500_000)}#a" fill="url(${' '.repeat(500_000)}#"/>`,
				`<rect width="5" height="5" fill="rgb(${' '.repeat(500_000)}#" transform="rotate${' '.repeat(500_000)}#"/>`,
				`<rect width="5" height="5" transform="rotate(1${' '.repeat(500_000)}#" stroke-dasharray="${'1'.repeat(500_000)}x"/>`,
				`<path d="M${' '.repeat(500_000)}#${'1'.repeat(500_000)}e"/><a href="${' '.repeat(500_000)}x"/>`,
				`<text font-family="${' '.repeat(500_000)}x" y="${' '.repeat(500_000)}x">${' '.repeat(500_000)}x</text>`,
				`<text>${'&'.repeat(500_000)}</text>`,
				`<image width="5" height="5" href="data:image/png${';a'.repeat(100_000)}"/>`,
				`<g id="${'a1'.repeat(100_000)}"><rect id="${'_x4'.repeat(100_000)}" width="5" height="5"/></g>`
			])
				open(svg(evil));
		});
		expect(true).toBe(true);
	});
	describe('by asking for the same large thing again and again', () => {
		const use = (id: string, n: number) => `<use href="#${id}"/>`.repeat(n);
		const long = 'x'.repeat(1_000_000);

		it('an outline of many steps', () => {
			for (const n of [6000, 24_000])
				refused(svg(`<path id="t" d="M0 0${'h1v1'.repeat(2400)}"/>${use('t', n)}`));
			refused(svg(`<polyline id="t" points="${'1 2 '.repeat(5000)}"/>${use('t', 9000)}`));
			// The same in what stays a picture.
			refused(
				svg(
					`<filter id="f"/><path id="t" d="M0 0${'h1v1'.repeat(2400)}"/><g filter="url(#f)">${use('t', 24_000)}</g>`
				)
			);
		});
		it('long words, names and values', () => {
			quick(() => {
				for (const inside of [
					`<rect id="t" class="${'a '.repeat(500_000)}" width="5" height="5" fill="${long}" font-family="${long}"/>`,
					`<text id="t" x="${'1 '.repeat(500_000)}">${long}</text>`,
					`<g id="t" transform="${'rotate(1)'.repeat(100_000)}">${'<desc/>'.repeat(20_000)}<rect width="5" height="5"/></g>`,
					`<rect id="t" width="5" height="5"><title>${long}</title></rect>`
				])
					for (const how of ['', '<filter id="f"/><g filter="url(#f)">'])
						try {
							open(
								svg(
									`<style>${'.x{fill:red}'.repeat(2900)}</style>${inside}${how}${use('t', 20_000)}${how && '</g>'}`
								)
							);
						} catch (err) {
							expect(String(err)).toMatch(/too large/);
						}
			});
		});
		it('a picture, a view box and the colors of a gradient are read once', () => {
			quick(() => {
				const png = btoa(atob(PNG) + 'A'.repeat(3_000_000));
				const o = open(
					svg(
						`<image id="t" width="9" height="9" href="data:image/png;base64,${png}"/>${use('t', 1500)}`
					)
				);
				expect([o.shapes.length, o.pictures.length]).toEqual([1501, 1]);
				const stops = '<stop stop-color="red"/>'.repeat(20_000);
				open(
					svg(
						`<linearGradient id="g">${stops}</linearGradient>${'<rect width="5" height="5" fill="url(#g)"/>'.repeat(1900)}`
					)
				);
			});
			quick(() =>
				open(
					svg(
						'<rect width="5%" height="5"/>'.repeat(1900),
						`viewBox="0 0 400 400 ${'1 '.repeat(1_000_000)}"`
					)
				)
			);
		});
		it('files in it have no more to spend than it has', () => {
			const inner = `<svg xmlns="http://www.w3.org/2000/svg"><path id="t" d="M0 0${'h1v1'.repeat(400)}"/>${use('t', 2000)}</svg>`;
			const image = `<image width="9" height="9" href="data:image/svg+xml;base64,${btoa(inner)}"/>`;
			expect(open(svg(image)).pictures).toHaveLength(1);
			refused(svg(image.repeat(100)));
		});
	});
	it('names of namespaces in each other', () => {
		const names = (i: number) =>
			Array.from({ length: 150 }, (_, n) => `xmlns:n${i}x${n}="urn:x"`).join(' ');
		refused(
			svg(`${Array.from({ length: 50 }, (_, i) => `<g ${names(i)}>`).join('')}${'</g>'.repeat(50)}`)
		);
	});
	it('styles of nothing but marks', () => {
		quick(() => {
			for (const css of [';', 'a{}', '{', '}', '@a;', 'a{;'])
				cleanSvg(svg(`<style>${css.repeat(700_000)}</style><rect width="5" height="5"/>`));
		});
		expect(true).toBe(true);
	});
	describe('to draw', () => {
		const full = '<rect width="3000" height="3000" fill="red"';
		const page = 'viewBox="0 0 3000 3000"';

		it('noise, and filters on filters', () => {
			const steps = Array.from(
				{ length: 10 },
				(_, i) => `<feTurbulence numOctaves="8" baseFrequency=".${i + 1}"/>`
			).join('');
			refused(
				svg(`<filter id="f">${steps}</filter>${`${full} filter="url(#f)"/>`.repeat(5)}`, page)
			);
			const blurs = '<feGaussianBlur stdDeviation="9"/>'.repeat(30);
			refused(
				svg(`<filter id="f">${blurs}</filter>${`${full} filter="url(#f)"/>`.repeat(50)}`, page)
			);
			refused(
				svg(
					`<filter id="f"><feConvolveMatrix order="99"/></filter>${full} filter="url(#f)"/>`,
					page
				)
			);
		});
		it('masks in masks, and groups seen through', () => {
			const masks = (deep: number) =>
				Array.from(
					{ length: deep },
					(_, i) => `<mask id="m${i}">${full}${i ? ` mask="url(#m${i - 1})"` : ''}/></mask>`
				).join('') + `${full} mask="url(#m${deep - 1})"/>`;
			expect(open(svg(masks(5), page)).pieces).toBe(1);
			refused(svg(masks(20), page));
			refused(svg(`<g opacity=".5">${full}/>${full}/></g>`.repeat(600), page));
		});
		it('markers on every point', () => {
			const marker = `<marker id="m">${'<rect width="1" height="1"/>'.repeat(500)}</marker>`;
			refused(
				svg(`${marker}<path stroke="red" marker-mid="url(#m)" d="M0 0${'h1v1'.repeat(2000)}"/>`)
			);
		});
		it('millions of dashes: such a line is a plain one', () => {
			const line = '<path stroke="red" stroke-dasharray=".1 .1" d="M0 0H90000"/>';
			harmless(cleanSvg(svg(line, page)));
			expect(cleanSvg(svg(line, page))).not.toContain('dasharray');
			expect(cleanSvg(svg(line.replace('.1 .1', '30 20'), page))).toContain('dasharray="30 20"');
			const { shapes } = open(svg(line, page));
			expect(drawingSvg(shapes, plainPaint, '', null)).not.toContain('dasharray');
		});
		it('but what people draw is let through: shadows, soft edges and dashes', () => {
			const shadow =
				'<filter id="f"><feGaussianBlur stdDeviation="2"/><feOffset dy="2"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>';
			const o = open(
				svg(
					shadow +
						Array.from(
							{ length: 300 },
							(_, i) =>
								`<g opacity=".9"><rect x="${(i % 20) * 50}" y="${Math.floor(i / 20) * 50}" width="40" height="30" filter="url(#f)"/><path stroke="red" stroke-dasharray="4 2" d="M0 ${i}H900"/></g>`
						).join(''),
					'viewBox="0 0 1000 800"'
				)
			);
			expect(o.shapes.length).toBeGreaterThan(0);
		});
	});
	it('letters that XML has no way to write are spaces', () => {
		const o = open(
			svg(
				`<filter id="f"><feOffset/></filter><g filter="url(#f)"><rect width="9" height="9" fill="red&#11;blue"/><text>a\u000bb&#12;c<![CDATA[\u000c]]></text></g><text>a&#11;b</text>`
			)
		);
		expect(kept(o) + JSON.stringify(o.shapes)).not.toMatch(/[^\P{Cc}\t\n]/u);
		expect(o.shapes.at(-1)?.text).toBe('a b');
	});
	it('what is no SVG at all', () => {
		for (const text of [
			'',
			'hello',
			'<html></html>',
			'<svg',
			'<svg>',
			'<svg></g>',
			'<svg a></svg>',
			'<svg a="1></svg>',
			'<svg><!-- </svg>',
			'<!DOCTYPE svg [',
			'<svg xmlns="http://www.w3.org/1999/xhtml"/>',
			`\0<svg/>`.slice(0, 1)
		])
			expect(() => open(text), text).toThrow(/not an SVG/);
	});
	it('more shapes than a drawing holds come in as one picture', () => {
		const o = open(svg('<rect width="5" height="5" onclick="x()"/>'.repeat(3000)));
		expect(o).toMatchObject({ whole: true, pieces: 1 });
		expect(o.shapes).toHaveLength(1);
		harmless(o.pictures[0].svg!);
	});
	it('one picture used a thousand times is kept once, and a thousand pictures as one', () => {
		const image = (n: number) =>
			`<image id="i${n}" width="9" height="9" href="data:image/png;base64,${btoa(atob(PNG) + n)}"/>`;
		const used = open(svg(`${image(1)}${'<use href="#i1" x="9"/>'.repeat(999)}`));
		expect([used.shapes.length, used.pictures.length]).toEqual([1000, 1]);
		const many = Array.from({ length: 1000 }, (_, i) => image(i)).join('');
		expect(open(svg(many))).toMatchObject({ whole: true, pieces: 1 });
	});
	it('more effects than there are pictures for are put together', () => {
		const one = '<g><rect width="5" height="5" fill="url(#g)"/><circle r="4"/></g>';
		const o = open(svg(`<defs>${gradient}</defs>${one.repeat(200)}`));
		expect(o.pieces).toBeLessThanOrEqual(MAX_PIECES);
		expect(o.whole).toBe(false);
	});
});

describe('what can be edited is what the file shows', () => {
	it('boxes and ellipses, moved, turned, stretched and flipped', () => {
		expect(
			only(
				svg(
					'<rect x="10" y="20" width="100" height="50" rx="8" fill="#fc0" stroke="navy" stroke-width="3"/>'
				)
			)
		).toMatchObject({
			kind: 'rect',
			box: { x: 10, y: 20, w: 100, h: 50 },
			style: { fill: '#ffcc00', stroke: '#000080', width: 3, radius: 8 }
		});
		const turned = only(
			svg('<ellipse cx="100" cy="100" rx="40" ry="20" transform="rotate(30 100 100)"/>')
		);
		expect(turned).toMatchObject({
			kind: 'ellipse',
			style: { turn: 30, fill: '#000000', stroke: 'none' }
		});
		expect(turned.box.x).toBeCloseTo(60);
		const flipped = only(
			svg('<rect width="10" height="20" transform="translate(100 0) scale(-2 1)"/>')
		);
		expect(flipped.box).toEqual({ x: 80, y: 0, w: 20, h: 20 });
		expect(only(svg('<rect width="10" height="10" transform="skewX(30)"/>')).kind).toBe('path');
	});
	it('paths, by every letter there is', () => {
		const s = only(
			svg(
				'<path fill="none" stroke="red" d="M10 10h40v20l-10 5C30 40 20 40 10 35s-5-10 0-15q5 5 10 0t10 0a10 5 0 0 1 20 0z m5 5 5 5"/>'
			)
		);
		expect(s.kind).toBe('path');
		expect(s.points!.filter((p) => p.length === 1)).toEqual([[1], [0]]);
		expect(s.box.x).toBeCloseTo(4.2, 1);
		expect(s.box.x + s.box.w).toBeCloseTo(50, 0);
		const half = only(svg('<path d="M0 50A50 50 0 0 1 100 50"/>'));
		expect(half.box).toMatchObject({ x: 0, w: 100 });
		expect(half.box.y).toBeCloseTo(0, 1);
	});
	it('styles: in attributes, rules and the element, the nearest first', () => {
		const o = open(
			svg(`<style>.a{fill:red} #two{fill:blue} g .b{fill:lime!important} rect{stroke:black;stroke-width:2px}</style>
			<rect class="a" fill="green" width="5" height="5"/><rect id="two" class="a" width="5" height="5"/>
			<rect class="a" style="fill:#123456" width="5" height="5"/><g fill="aqua"><rect class="b" style="fill:red" width="5" height="5"/><circle r="5"/></g>`)
		);
		const fills = o.shapes.filter((s) => s.kind !== 'group').map((s) => s.style.fill);
		expect(fills).toEqual(['#ff0000', '#0000ff', '#123456', '#00ff00', '#00ffff']);
	});
	it('colors, however they are written', () => {
		for (const [from, to] of [
			['RED', '#ff0000'],
			['#abc', '#aabbcc'],
			['#abcd', '#aabbccdd'],
			['rgb(255, 0 , 128)', '#ff0080'],
			['rgba(0,0,0,.5)', '#00000080'],
			['rgb(10% 20% 30% / 50%)', '#1a334d80'],
			['hsl(120, 100%, 25%)', '#008000'],
			['oklch(1 0 0)', '#ffffff'],
			['oklch(0.628 0.2577 29.23)', '#ff0000'],
			['constructor', null],
			['url(#a)', null]
		] as const)
			expect(colorIn(from), from).toBe(to);
		expect(
			only(svg('<rect width="5" height="5" fill="red" fill-opacity=".5" opacity=".25"/>')).style
		).toMatchObject({ fill: '#ff000080', opacity: 0.25 });
	});
	it('words, a line under the other, in the nearest font', () => {
		const s = only(
			svg(
				'<text x="100" y="50" font-size="20" font-family="Courier New" text-anchor="middle" font-weight="bold">One<tspan x="100" dy="26">Two  words</tspan></text>'
			)
		);
		expect(s).toMatchObject({
			kind: 'text',
			text: 'One\nTwo words',
			style: { px: 20, font: 'mono', bold: true }
		});
		expect(s.box.x + s.box.w / 2).toBeCloseTo(100);
		expect(open(svg('<text>a<tspan font-weight="bold">b</tspan></text>')).pieces).toBe(1);
		expect(open(svg('<text x="1 2 3">abc</text>')).pieces).toBe(1);
	});
	it("groups, and Inkscape's layers with their names", () => {
		const { shapes } = open(
			`<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" viewBox="0 0 400 400">
			<g inkscape:groupmode="layer" inkscape:label="Shed" id="layer1"><rect id="Roof" width="5" height="5"/><g id="g12"><circle r="5"/><circle r="6"/></g></g>
			<g inkscape:groupmode="layer" inkscape:label="Water" style="display:none"><rect width="5" height="5"><title>Barrel</title></rect></g></svg>`
		);
		const tree = treeOf(shapes);
		expect(tree.layers.map((l) => [l.shape!.style.name, l.hidden, l.items.length])).toEqual([
			['Shed', false, 2],
			['Water', true, 1]
		]);
		expect(shapes.map((s) => s.style.name)).toEqual([
			'Shed',
			'Roof',
			undefined,
			undefined,
			undefined,
			'Water',
			'Barrel'
		]);
	});
	it('parts used again, symbols and files in files are where they show', () => {
		const { shapes } = open(
			svg(`<defs><symbol id="s" viewBox="0 0 10 10"><rect width="10" height="10"/></symbol></defs>
			<use href="#s" x="100" y="100" width="50" height="50" fill="red"/><svg x="10" y="10" width="40" height="20" viewBox="0 0 20 20"><rect width="20" height="20"/></svg>`)
		);
		expect(shapes.map((s) => s.box)).toEqual([
			{ x: 100, y: 100, w: 50, h: 50 },
			{ x: 20, y: 10, w: 20, h: 20 }
		]);
		expect(shapes[0].style.fill).toBe('#ff0000');
	});
	it('effects stay as they look, as pictures where they were', () => {
		const o = open(
			svg(`<defs>${gradient}<filter id="f"><feGaussianBlur stdDeviation="3"/></filter></defs>
			<g fill="url(#g)" transform="translate(50 0)"><rect id="Sky" x="10" y="10" width="100" height="40"/></g><g filter="url(#f)"><circle cx="200" cy="200" r="20"/></g>`)
		);
		expect(o.pieces).toBe(2);
		expect(o.shapes.map((s) => [s.kind, s.imageId, s.style.name])).toEqual([
			['image', 'picture:0', 'Sky'],
			['image', 'picture:1', undefined]
		]);
		expect(o.shapes[0].box).toEqual({ x: 59, y: 9, w: 102, h: 42 });
		expect(o.pictures[0].svg).toContain('<linearGradient id="p1">');
		expect(o.pictures[0].svg).toContain('fill="url(#p1)"');
		// A gradient of one color is a color, and a cut around all of it cuts nothing.
		const plain = open(
			svg(
				`<linearGradient id="h"><stop stop-color="red"/></linearGradient><clipPath id="c"><rect width="400" height="400"/></clipPath><g clip-path="url(#c)"><rect width="5" height="5" fill="url(#h)"/></g>`
			)
		);
		expect(plain.shapes).toMatchObject([{ kind: 'rect', style: { fill: '#ff0000' } }]);
	});
	it('pictures written into it, when they are pictures', () => {
		const o = open(
			svg(`<image x="5" y="5" width="40" height="30" xlink:href="data:image/png;base64,${PNG}"/>`)
		);
		expect(o.pictures).toEqual([{ type: 'image/png', base64: PNG }]);
		expect(o.shapes[0]).toMatchObject({ kind: 'image', box: { x: 5, y: 5, w: 40, h: 30 } });
		expect(pictureIn('data:image/png;base64,AAAA')).toBeNull();
		expect(pictureIn('https://a.example/a.png')).toBeNull();
	});
	it('a small one is made large enough to work on, and a page in millimeters the size it is', () => {
		expect(open(svg('<rect width="24" height="24"/>', 'viewBox="0 0 24 24"')).shapes[0].box.w).toBe(
			320
		);
		const { page } = open(svg('', 'viewBox="0 0 210 297" width="210mm" height="297mm"'));
		expect(page.w).toBeCloseTo(793.7, 0);
	});
	it('a drawing of ours comes back as it was drawn', () => {
		const before = JSON.parse(
			readFileSync(new URL('../testdata/before.json', import.meta.url), 'utf8')
		) as { name: string; svg: string }[];
		expect(DRAWING_STARTERS.length).toBeGreaterThan(0);
		for (const { name, svg: text } of before) {
			const o = open(text.replace(/var\(--[\w-]+\)/g, '#445566'));
			expect(o.pieces, name).toBe(0);
			for (const s of o.shapes) expect(s.box.w + s.box.h, name).toBeGreaterThanOrEqual(0);
		}
	});
	it('written anew, a file is the same the second time', () => {
		const text = svg(
			`<defs>${gradient}</defs><g opacity=".5"><path d="M0 0L9 9" stroke="url(#g)"/></g><text x="4">A &amp; B</text>`
		);
		const once = cleanSvg(text);
		expect(cleanSvg(once)).toBe(once);
	});
});
