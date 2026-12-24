// Small Word and Excel files for the tests, unit and browser, each part as given.
import { zip } from '../import/zipFixture';

export const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SHEET = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
export const WORD = [
	'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
	`xmlns:r="${REL}"`,
	'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
	'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
	'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
	'xmlns:v="urn:schemas-microsoft-com:vml"'
].join(' ');

/** A relation: its ID, its kind, what it names, and whether that is outside the file. */
export type Rel = [id: string, kind: string, target: string, external?: boolean];

export const rels = (list: Rel[]) =>
	`${HEAD}<Relationships xmlns="${RELS}">${list
		.map(
			([id, kind, target, external]) =>
				`<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`
		)
		.join('')}</Relationships>`;

export const p = (text: string, more = '') => `<w:p>${more}<w:r><w:t>${text}</w:t></w:r></w:p>`;
/** A picture in the text, by its relation, which may be one to an address elsewhere. */
export const drawing = (id: string, how = 'embed') =>
	`<w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><a:graphic><a:graphicData uri="x"><pic:pic><pic:blipFill><a:blip r:${how}="${id}"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

/** A Word file of this body, with the relations and other parts given. */
export function wordFile(
	body: string,
	list: Rel[] = [],
	parts: Record<string, string | Uint8Array> = {}
): Uint8Array {
	return zip({
		'[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>`,
		'_rels/.rels': rels([['rId1', 'officeDocument', 'word/document.xml']]),
		'word/document.xml': `${HEAD}<w:document ${WORD}><w:body>${body}</w:body></w:document>`,
		'word/_rels/document.xml.rels': rels(list),
		...parts
	});
}

export interface Sheet {
	name: string;
	xml: string;
	state?: string;
}

/** An Excel file of these sheets. Its styles: 0 plain, 1 bold, 2 a date, 3 two decimals, 4 percent. */
export function excelFile(sheets: Sheet[], shared: string[] = []): Uint8Array {
	const files: Record<string, string> = {
		'xl/workbook.xml': `${HEAD}<workbook ${SHEET} xmlns:r="${REL}"><sheets>${sheets
			.map(
				(s, i) =>
					`<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"${s.state ? ` state="${s.state}"` : ''}/>`
			)
			.join('')}</sheets></workbook>`,
		'xl/_rels/workbook.xml.rels': rels([
			...sheets.map((_, i): Rel => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]),
			['rS', 'styles', 'styles.xml'],
			['rT', 'sharedStrings', 'sharedStrings.xml']
		]),
		'xl/styles.xml': `${HEAD}<styleSheet ${SHEET}><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/></font><font><b/><sz val="11"/></font></fonts><cellXfs count="5"><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/><xf numFmtId="14" fontId="0"/><xf numFmtId="164" fontId="0"/><xf numFmtId="9" fontId="0"/></cellXfs></styleSheet>`,
		'xl/sharedStrings.xml': `${HEAD}<sst ${SHEET}>${shared.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`
	};
	sheets.forEach((s, i) => {
		files[`xl/worksheets/sheet${i + 1}.xml`] = `${HEAD}<worksheet ${SHEET}>${s.xml}</worksheet>`;
	});
	return zip(files);
}
