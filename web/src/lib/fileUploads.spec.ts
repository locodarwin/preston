// The queue of uploads, over a server and a notebook that are stand-ins.
import { expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => [] as string[]);
vi.mock('./sync/engine.svelte', () => ({
	engine: {
		pull: async () => {},
		replica: () => ({
			folders: () => [],
			files: () => ['a.txt', 'b.txt'].map((name) => ({ id: name, name }))
		})
	}
}));
vi.mock('./sync/files', () => ({
	FilesError: class extends Error {},
	filesUsage: async () => null,
	uploadVersion: async (_ws: string, _of: string, _file: File, name: string) => sent.push(name),
	uploadToFiles: async () => ({ fileId: 'new' })
}));
vi.mock('./forgetting', () => ({ onSignOut: () => {} }));
const { uploads } = await import('./fileUploads.svelte');

const place = { subnotebookId: null, folderId: null };
const add = (...names: string[]) =>
	uploads.add(
		'ws',
		place,
		names.map((name) => ({ file: new File(['x'], name), dirs: [] }))
	);
const states = () => uploads.jobs.map((j) => j.state);
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

it('asks nothing more once the batch is stopped, and asks again for the next', async () => {
	for (const stop of [() => uploads.cancel(), () => uploads.answer('cancel')]) {
		add('a.txt', 'b.txt');
		await vi.waitFor(() => expect(states()).toEqual(['taken', 'taken']));
		expect(uploads.question?.job.name).toBe('a.txt');
		stop();
		await wait(250);
		expect(uploads.question).toBeNull();
		expect(states()).toEqual(['skipped', 'skipped']);
		uploads.clear();
	}
	add('a.txt', 'b.txt');
	await vi.waitFor(() => expect(uploads.question?.job.name).toBe('a.txt'));
	uploads.answer('version');
	await vi.waitFor(() => expect(uploads.question?.job.name).toBe('b.txt'));
	uploads.answer('version');
	await vi.waitFor(() => expect(states()).toEqual(['done', 'done']));
	expect(sent).toEqual(['a.txt', 'b.txt']);
});
