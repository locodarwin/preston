import { describe, expect, it } from 'vitest';
import { safeRules, safeStyle } from './wordCss';

describe('the rules of a Word file', () => {
	it('are kept as docx-preview writes them', () => {
		for (const rule of [
			'.docx p, p.docx_Normal { margin-top: 0.00pt; line-height: 1.08; font-family: var(--docx-minorHAnsi-font); }',
			"p.docx_Heading1 span { font-family: 'Times New Roman', 'Arial'; color: #ff0000; font-size: 14.00pt; }",
			'table.docx_Grid td { border-top: 0.50pt solid #000000; padding-left: 5.40pt; }',
			'table.docx_Grid tr.first-row td p { text-align: center; }',
			'p.docx-num-1-0:before { content: "("counter(docx-num-1-0, lower-roman)") {"counter(docx-num-1-1, decimal)";\\9"; counter-increment: docx-num-1-0; }',
			'p.docx-num-1-0 { display: list-item; list-style-position: inside; list-style-type: none; counter-set: docx-num-1-1 0; }',
			'.docx-wrapper { counter-reset: docx-num-1-0 0 docx-num-1-1 0; }',
			"p.docx-num-2-0:before { content: ' '; display: inline-block; background: var(--docx-rid1); width: 9pt; }",
			'.docx-wrapper { --docx-a: url(blob:http://localhost:4273/1f0c-22); }',
			'.docx { --docx-accent1-color: #4472C4; --docx-majorHAnsi-font: Calibri Light; }'
		])
			expect(safeRules(rule)).toBe(rule);
	});

	it('lose every other selector, property and value', () => {
		expect(
			safeRules(
				[
					'.docx p:has(~ p) { color: red; }',
					'.docx :nth-child(2n) { color: red; }',
					'html { color: red; }',
					'@import "https://example.test/a"; .docx { color: red; }',
					'@media all { .docx p { color: blue; } }',
					'p.docx_a { box-shadow: 0 0 9px red; filter: blur(9px); position: fixed; z-index: 9; color: red; }',
					'p.docx_b { background: url(https://example.test/a); background-color: url("a"); }',
					'p.docx_c { color: image-set("a" 1x); width: env(a); font-family: \'a\\27 b\'; }',
					'p.docx_d { --x: url(https://example.test/a); --docx-b: url(https://example.test/a); }',
					'p.docx_e { content: counters(k, "."); display: grid; }'
				].join('\n')
			)
		).toBe('p.docx_a { color: red; }');
	});

	it('hold for an element’s own style too', () => {
		expect(
			safeStyle({
				paddingLeft: '72.00pt',
				columnCount: '2',
				transform: 'rotate(90deg)',
				'min-height': 'calc(1pt - 2pt)',
				position: 'fixed',
				boxShadow: '0 0 9px red',
				background: 'url(a)',
				left: null
			})
		).toEqual([
			['padding-left', '72.00pt'],
			['column-count', '2'],
			['transform', 'rotate(90deg)'],
			['min-height', 'calc(1pt - 2pt)']
		]);
	});
});
