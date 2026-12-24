import { describe, expect, it } from 'vitest';
import { zip } from '../import/zipFixture';
import { excelFile } from './officeFixture';
import {
	columnName,
	formatNumber,
	readFormat,
	readWorkbook,
	SHOWN_CELLS,
	SHOWN_COLUMNS,
	SHOWN_ROWS
} from './sheets';

const rowsOf = (n: number, columns = 1) =>
	`<sheetData>${Array.from(
		{ length: n },
		(_, i) => `<row r="${i + 1}">${`<c><v>${i}</v></c>`.repeat(columns)}</row>`
	).join('')}</sheetData>`;

describe('readWorkbook', () => {
	it("cuts a sheet's name at what Excel lets one have", async () => {
		const sheets = await readWorkbook(
			excelFile([
				{ name: 'n'.repeat(5_000), xml: '<sheetData><row><c><v>7</v></c></row></sheetData>' }
			])
		);
		expect(sheets.map((s) => s.name)).toEqual(['n'.repeat(31)]);
	});

	it('shows each cell as last saved, with bold, formats, merges and widths', async () => {
		const xml =
			'<cols><col min="1" max="1" width="20" customWidth="1"/><col min="3" max="3" hidden="1"/></cols>' +
			'<sheetData>' +
			'<row r="1"><c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="s" s="1"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>' +
			'<row r="2"><c r="A2" t="str"><f>UPPER("x")</f><v>X</v></c><c r="B2" t="b"><v>1</v></c><c r="C2"><v>9</v></c><c r="D2" s="3"><v>1234.5</v></c></row>' +
			'<row r="3" hidden="1"><c r="A3"><v>1</v></c></row>' +
			'<row r="4"><c r="A4" s="2"><v>46000</v></c><c r="B4" s="4"><v>0.25</v></c><c r="D4"><v>0.1</v></c></row>' +
			'<row r="5"><c r="A5" t="inlineStr"><is><t>Merged</t></is></c></row>' +
			'</sheetData><mergeCells count="1"><mergeCell ref="A5:B6"/></mergeCells>';
		const sheets = await readWorkbook(
			excelFile(
				[
					{ name: 'Checklist', xml },
					{ name: 'Secret', xml: '<sheetData/>', state: 'hidden' }
				],
				['Step', 'Owner', 'Notes']
			)
		);
		expect(sheets.map((s) => s.name)).toEqual(['Checklist']);
		const [sheet] = sheets;
		// C is hidden; A is 20 characters wide.
		expect(sheet.columns.map((c) => columnName(c.index))).toEqual(['A', 'B', 'D']);
		expect(sheet.columns[0].width).toBe(145);
		// Row 3 is hidden; 6 is part of the merge.
		expect(sheet.rows.map((r) => r.index + 1)).toEqual([1, 2, 4, 5, 6]);
		expect(sheet.rows.map((r) => r.cells.map((c) => (c ? c.text : null)))).toEqual([
			['Step', 'Owner', 'Notes'],
			['X', 'TRUE', '1,234.50'],
			['2025-12-09', '25%', '0.1'],
			['Merged', null, ''],
			[null, null, '']
		]);
		expect(sheet.rows[0].cells[0]).toMatchObject({ bold: true });
		expect(sheet.rows[1].cells[2]).toMatchObject({ number: true, bold: false });
		expect(sheet.rows[3].cells[0]).toMatchObject({ colspan: 2, rowspan: 2 });
		expect(sheet).toMatchObject({ totalRows: 5, totalColumns: 3 });
	});

	it('draws a large sheet only so far, and counts the rest', async () => {
		const [long] = await readWorkbook(excelFile([{ name: 'Long', xml: rowsOf(SHOWN_ROWS + 10) }]));
		expect(long.rows.length).toBe(SHOWN_ROWS);
		expect(long.totalRows).toBe(SHOWN_ROWS + 10);
		const [wide] = await readWorkbook(
			excelFile([{ name: 'Wide', xml: rowsOf(1, SHOWN_COLUMNS + 5) }])
		);
		expect(wide.columns.length).toBe(SHOWN_COLUMNS);
		expect(wide.totalColumns).toBe(SHOWN_COLUMNS + 5);
	});

	it('draws only so many cells of all sheets together, and something of each', async () => {
		const xml = rowsOf(1_000, SHOWN_COLUMNS);
		const sheets = await readWorkbook(excelFile(['A', 'B', 'C'].map((name) => ({ name, xml }))));
		const cells = sheets.map((s) => s.rows.length * s.columns.length);
		expect(cells.reduce((a, b) => a + b)).toBeLessThanOrEqual(SHOWN_CELLS);
		expect(Math.min(...cells)).toBeGreaterThan(SHOWN_CELLS / 4);
	});

	it('does not draw a merged cell larger than what is drawn', async () => {
		const xml =
			'<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>';
		const [sheet] = await readWorkbook(excelFile([{ name: 'All', xml }]));
		expect(sheet.rows.length * sheet.columns.length).toBeLessThanOrEqual(SHOWN_CELLS);
		expect(sheet.rows[0].cells[0]!.rowspan).toBe(sheet.rows.length);
	});

	it('cuts a cell with very much in it', async () => {
		const xml = '<sheetData><row><c t="s"><v>0</v></c></row></sheetData>';
		const [sheet] = await readWorkbook(excelFile([{ name: 'A', xml }], ['x'.repeat(9_000)]));
		expect(sheet.rows[0].cells[0]!.text.length).toBe(501);
	});

	it('refuses what is no workbook, and one with a document type', async () => {
		await expect(readWorkbook(zip({ 'a.txt': 'hello' }))).rejects.toThrow('unreadable');
		await expect(readWorkbook(new Uint8Array([1, 2, 3]))).rejects.toThrow('unreadable');
		const xml = '<!DOCTYPE x [<!ENTITY a "aaaa">]><sheetData/>';
		await expect(readWorkbook(excelFile([{ name: 'A', xml }]))).rejects.toThrow('unreadable');
	});
});

describe('number formats', () => {
	it('reads the parts the view shows', () => {
		expect(readFormat('yyyy-mm-dd')).toMatchObject({ date: true });
		expect(readFormat('"Total: "#,##0.000')).toMatchObject({ decimals: 3, thousands: true });
		expect(readFormat('0%')).toMatchObject({ percent: true, decimals: 0 });
		expect(readFormat('@')).toMatchObject({ decimals: null });
	});

	it('writes numbers as Excel shows them', () => {
		expect(formatNumber(0.1 + 0.2, readFormat('General'))).toBe('0.3');
		expect(formatNumber(1234567.891, readFormat('#,##0.00'))).toBe('1,234,567.89');
		expect(formatNumber(0.125, readFormat('0.0%'))).toBe('12.5%');
		expect(formatNumber(1, readFormat(`0.${'0'.repeat(500)}`))).toHaveLength(32);
	});

	it('names columns as Excel does', () => {
		expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
	});
});
