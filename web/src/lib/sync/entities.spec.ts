import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULTS, FIELD_KINDS, pairId, SPACE_KINDS, type Entity } from './entities';

// The defaults a REST create fills in come from the server's registry
// (server/internal/syncer/entities.go), which a Go test holds to the
// migrations; the spec's JSON copy carries them here.
const spec = JSON.parse(
	readFileSync(new URL('../../../../server/internal/httpapi/openapi.json', import.meta.url), 'utf8')
);

type Schema = { properties: Record<string, { default?: unknown }> };

function typeName(entity: string): string {
	return entity
		.split('_')
		.map((part) => part[0].toUpperCase() + part.slice(1))
		.join('');
}

describe('DEFAULTS', () => {
	it('match the defaults of a REST create', () => {
		const schemas: Record<string, Schema> = spec.components.schemas;
		let compared = 0;
		for (const entity of Object.keys(DEFAULTS) as Entity[]) {
			// A document's rows are not offered by the REST API, which reads
			// and writes the document as Markdown, through the body.
			if (entity === 'section_update' || entity === 'page_update') continue;
			const row = schemas[typeName(entity)];
			expect(row, entity).toBeDefined();
			// Attachments are made only by an upload, so there is no create.
			const create = schemas[typeName(entity) + 'Create'] ?? row;
			for (const [field, value] of Object.entries(DEFAULTS[entity])) {
				expect(row.properties, `${entity}.${field}`).toHaveProperty(field);
				const schema = create.properties[field];
				if (schema && 'default' in schema) {
					expect(schema.default, `${entity}.${field}`).toEqual(value);
					compared++;
				}
			}
		}
		expect(compared).toBeGreaterThan(30);
	});
});

describe("the server's registry", () => {
	const go = readFileSync(
		new URL('../../../../server/internal/syncer/entities.go', import.meta.url),
		'utf8'
	);
	const quoted = (text: string) => [...text.matchAll(/"(\w+)"/g)].map((m) => m[1]);

	it('has the same entities, in the same order', () => {
		const order = go.slice(go.indexOf('var syncOrder ='));
		expect(Object.keys(DEFAULTS)).toEqual(quoted(order.slice(0, order.indexOf('}'))));
	});

	it('has the same fields, in the same order', () => {
		for (const entity of Object.keys(DEFAULTS) as Entity[]) {
			const at = go.search(new RegExp(`"${entity}": \\{\\s*name: "${entity}"`));
			expect(at, entity).toBeGreaterThan(-1);
			const block = go.slice(at, go.indexOf('\n\t}', at));
			const names = [...block.matchAll(/\n\t\t\t\{name: "(\w+)"/g)].map((m) => m[1]);
			expect(Object.keys(DEFAULTS[entity]), entity).toEqual(names);
		}
	});

	it('has the same kinds of space and of field', () => {
		const kindOf = (entity: string) => spec.components.schemas[entity].properties.kind.enum;
		expect(SPACE_KINDS).toEqual(kindOf('Space'));
		expect(FIELD_KINDS).toEqual(kindOf('PageField'));
	});
});

describe('pairId', () => {
	const page = '0190a4c2-6f1e-7b3a-9c4d-2e5f6a7b8c9d';
	const file = '4f8e2a1c-3b5d-4e6f-8a9b-0c1d2e3f4a5b';

	it("makes the server's IDs (server/internal/ids/ids_test.go)", () => {
		expect(pairId(page, file)).toBe('5ed720da-10d3-843a-a10e-001833259355');
	});

	it('depends on the order of the pair, and is empty without one', () => {
		expect(pairId(file, page)).not.toBe(pairId(page, file));
		expect(pairId(page, '')).toBe('');
	});
});
