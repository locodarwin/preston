// The one recording there can be, over a recorder and a store that are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ add: vi.fn(), begin: vi.fn(), drop: vi.fn(), finish: vi.fn() }));
const said = vi.hoisted(() => ({ show: vi.fn(), error: vi.fn() }));
const out = vi.hoisted(() => ({ run: () => {} }));
vi.mock('./store', () => ({ ...store, lockOf: (id: string) => id, whole: () => null }));
vi.mock('../toasts.svelte', () => ({ toasts: said }));
vi.mock('../forgetting', () => ({ onSignOut: (f: () => void) => (out.run = f) }));
vi.mock('../announce.svelte', () => ({ announce: () => {} }));
vi.mock('../pictureAddress', () => ({ saveBlob: () => {} }));
vi.mock('../sync/blankNotes', () => ({ makeNote: () => {} }));
vi.mock('../sync/engine.svelte', () => ({ engine: { user: 'me' } }));
vi.mock('./toWrite', () => ({ toWrite: { begun: () => {}, done: () => {} } }));

const stopped = vi.fn();
const stream = { getTracks: () => [{ stop: stopped }] };
let last: Recorder;
class Recorder {
	static isTypeSupported = () => true;
	state = 'inactive';
	mimeType = 'audio/webm';
	stream = stream;
	ondataavailable: ((e: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	constructor() {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- the test speaks for it
		last = this;
	}
	start() {
		this.state = 'recording';
	}
	stop() {
		this.state = 'inactive';
		queueMicrotask(() => this.onstop?.());
	}
}
let ask: () => Promise<unknown>;
const { discard, start, stop } = await import('./recorder');
const { recording } = await import('./now.svelte');
const piece = () => last.ondataavailable?.({ data: new Blob(['sound']) });
const settle = () => new Promise((done) => setTimeout(done, 5));

beforeEach(() => {
	for (const f of [...Object.values(store), ...Object.values(said), stopped]) f.mockReset();
	for (const f of Object.values(store)) f.mockResolvedValue(undefined);
	ask = async () => stream;
	vi.stubGlobal('window', { isSecureContext: true });
	vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => ask() } });
	vi.stubGlobal('MediaRecorder', Recorder);
});
afterEach(async () => {
	await stop();
	vi.unstubAllGlobals();
});

describe('a recording', () => {
	it('is the only one, also while the microphone is asked for', async () => {
		const first = start('ws', 'note');
		await expect(start('ws', 'note')).rejects.toThrow('already');
		await first;
		await expect(start('ws', 'note')).rejects.toThrow('already');
		await stop();
		expect(store.finish).toHaveBeenCalledOnce();
		expect(recording.now).toBeNull();
	});

	it('is thrown away whole', async () => {
		await start('ws', 'note');
		await discard();
		expect(store.finish).not.toHaveBeenCalled();
		expect(store.drop).toHaveBeenCalledOnce();
	});

	it('can be begun again after the microphone was refused', async () => {
		ask = () => Promise.reject(new Error('no'));
		await expect(start('ws', 'note')).rejects.toThrow('could not be started');
		ask = async () => stream;
		await start('ws', 'note');
		expect(recording.now).not.toBeNull();
	});

	it('does not begin once the person has signed out', async () => {
		let answer: (s: unknown) => void = () => {};
		ask = () => new Promise((done) => (answer = done));
		const begun = start('ws', 'note');
		out.run();
		answer(stream);
		await expect(begun).rejects.toThrow();
		expect(stopped).toHaveBeenCalled();
		expect(recording.now).toBeNull();
	});

	it('ends and says so when the device is full, and so does the next one', async () => {
		for (const times of [1, 2]) {
			await start('ws', 'note');
			store.add.mockRejectedValue(new Error('full'));
			piece();
			// One more piece comes as the recorder ends.
			piece();
			await settle();
			expect(said.show).toHaveBeenCalledTimes(times);
			expect(last.state).toBe('inactive');
			expect(store.finish).toHaveBeenCalledTimes(times);
		}
	});
});
