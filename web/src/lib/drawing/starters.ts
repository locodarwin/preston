// What a new drawing can start from, under made-up ids that whoever makes it replaces.
import type { Box, ShapeKind, ShapeStyle } from './model';

export interface StarterShape {
	key: string;
	kind: ShapeKind;
	box: Box;
	text?: string;
	style?: ShapeStyle;
	from?: string;
	to?: string;
}

export interface DrawingStarter {
	id: string;
	label: string;
	detail: string;
	name: string;
	shapes: StarterShape[];
}

const box = (x: number, y: number, w = 160, h = 64): Box => ({ x, y, w, h });

export const DRAWING_STARTERS: DrawingStarter[] = [
	{ id: 'blank', label: 'Blank', detail: 'An empty canvas', name: '', shapes: [] },
	{
		id: 'flowchart',
		label: 'Flowchart',
		detail: 'Steps and a decision',
		name: 'Flowchart',
		shapes: [
			{ key: 'a', kind: 'rect', box: box(0, 0), text: 'Start', style: { rounded: true } },
			{ key: 'b', kind: 'diamond', box: box(240, -24, 160, 112), text: 'Approved?' },
			{ key: 'c', kind: 'rect', box: box(480, 0), text: 'Do the work', style: { rounded: true } },
			{ key: 'd', kind: 'rect', box: box(240, 160), text: 'Revise', style: { rounded: true } },
			{ key: 'ab', kind: 'arrow', box: box(0, 0, 0, 0), from: 'a', to: 'b' },
			{ key: 'bc', kind: 'arrow', box: box(0, 0, 0, 0), from: 'b', to: 'c', text: 'Yes' },
			{ key: 'bd', kind: 'arrow', box: box(0, 0, 0, 0), from: 'b', to: 'd', text: 'No' }
		]
	},
	{
		id: 'org',
		label: 'Org chart',
		detail: 'Teams and who reports to whom',
		name: 'Team structure',
		shapes: [
			{ key: 'lead', kind: 'rect', box: box(240, 0), text: 'Team lead', style: { fill: 'blue' } },
			{ key: 'd', kind: 'rect', box: box(0, 144), text: 'Design' },
			{ key: 'e', kind: 'rect', box: box(240, 144), text: 'Engineering' },
			{ key: 'o', kind: 'rect', box: box(480, 144), text: 'Operations' },
			{
				key: 'ld',
				kind: 'line',
				box: box(0, 0, 0, 0),
				from: 'lead',
				to: 'd',
				style: { route: 'elbow' }
			},
			{
				key: 'le',
				kind: 'line',
				box: box(0, 0, 0, 0),
				from: 'lead',
				to: 'e',
				style: { route: 'elbow' }
			},
			{
				key: 'lo',
				kind: 'line',
				box: box(0, 0, 0, 0),
				from: 'lead',
				to: 'o',
				style: { route: 'elbow' }
			}
		]
	},
	{
		id: 'architecture',
		label: 'Architecture',
		detail: 'Services and how they connect',
		name: 'Architecture',
		shapes: [
			{ key: 'u', kind: 'ellipse', box: box(0, 8, 128, 56), text: 'People' },
			{
				key: 'w',
				kind: 'rect',
				box: box(208, 0, 160, 72),
				text: 'Web app',
				style: { rounded: true }
			},
			{ key: 'a', kind: 'rect', box: box(448, 0, 160, 72), text: 'API', style: { rounded: true } },
			{ key: 'db', kind: 'cylinder', box: box(448, 152, 160, 96), text: 'Database' },
			{ key: 'q', kind: 'sticky', box: box(208, 152, 160, 96), text: 'Notes about the setup' },
			{
				key: 'uw',
				kind: 'arrow',
				box: box(0, 0, 0, 0),
				from: 'u',
				to: 'w',
				style: { route: 'straight' }
			},
			{
				key: 'wa',
				kind: 'arrow',
				box: box(0, 0, 0, 0),
				from: 'w',
				to: 'a',
				style: { route: 'straight' }
			},
			{
				key: 'adb',
				kind: 'arrow',
				box: box(0, 0, 0, 0),
				from: 'a',
				to: 'db',
				style: { route: 'straight' }
			}
		]
	}
];
