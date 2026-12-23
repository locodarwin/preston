// A plain editor with the spelling plugin, for trial.pw.ts. The address says
// how long a text to open (?words=) and whether to check it (?spelling=off).
import { baseKeymap } from '@tiptap/pm/commands';
import { history, redo, undo } from '@tiptap/pm/history';
import { keymap } from '@tiptap/pm/keymap';
import { EditorState } from '@tiptap/pm/state';
import { EditorView } from '@tiptap/pm/view';
import * as spelling from '../index.js';
import { spellingKey } from '../plugin.js';
import '../../styles/tokens.css';
import '../spelling.css';
import { longText, schema } from './longText.js';
import './trial.css';

const asked = new URLSearchParams(location.search);
const text = asked.get('text');
const doc = text
	? schema.nodeFromJSON({
			type: 'doc',
			content: [
				{
					type: 'part',
					content: text
						.split('|')
						.map((one) => ({ type: 'paragraph', content: [{ type: 'text', text: one }] }))
				}
			]
		})
	: longText(Number(asked.get('words') ?? 2000));

const on = asked.get('spelling') !== 'off';
const service = new spelling.Spelling();
service.setLists([{ id: 'subnotebook', words: ['Ysolde', 'Brightwell', 'Mara', 'Elspeth'] }]);
const said: string[] = [];

const view = new EditorView(document.querySelector('#note'), {
	state: EditorState.create({
		doc,
		plugins: [
			history(),
			keymap({ 'Mod-z': undo, 'Mod-y': redo }),
			keymap(baseKeymap),
			...(on
				? [
						spelling.spellingPlugin({
							service,
							announce: (message) => {
								said.push(message);
								document.querySelector('#said')!.textContent = message;
							}
						})
					]
				: [])
		]
	}),
	attributes: { 'aria-label': 'Text', role: 'textbox', 'aria-multiline': 'true' }
});

const trial = {
	view,
	service,
	spelling,
	said,
	undo: () => undo(view.state, view.dispatch),
	/** Whether everything has been looked at. */
	done: () => {
		const state = spellingKey.getState(view.state);
		return (
			service.status === 'ready' &&
			!!state &&
			state.dirty.reduce((sum, { from, to }) => sum + to - from, 0) < 2000
		);
	},
	marks: () => spellingKey.getState(view.state)!.marks.find().length,
	times: { opened: performance.now(), loaded: 0, screen: 0, all: 0 }
};
export type Trial = typeof trial;
(window as unknown as { trial: Trial }).trial = trial;

if (on) {
	const began = performance.now();
	void service.setLanguage(asked.get('language') ?? 'en-US').then(() => {
		trial.times.loaded = performance.now() - began;
	});
	const look = () => {
		if (!trial.times.screen && document.querySelector('.misspelled'))
			trial.times.screen = performance.now() - began;
		if (trial.done()) trial.times.all = performance.now() - began;
		else setTimeout(look, 10);
	};
	look();
}
