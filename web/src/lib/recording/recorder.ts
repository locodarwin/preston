// Records one voice note at a time, through the browser's own recorder.
import { announce } from '../announce.svelte';
import { onSignOut } from '../forgetting';
import { saveBlob } from '../pictureAddress';
import { makeNote } from '../sync/blankNotes';
import type { Piece, Recording } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import { toasts } from '../toasts.svelte';
import { timedUuid } from '../uuid';
import { recording } from './now.svelte';
import {
	BITS_PER_SECOND,
	MOST_BYTES,
	MOST_MINUTES,
	PIECE,
	pickKind,
	plainKind,
	soundName
} from './sound';
import { toWrite } from './toWrite';
import { add, begin, drop, finish, lockOf, whole } from './store';

/** Why nothing can be recorded, in words for people. */
export class CantRecord extends Error {}

/** Why nothing can be recorded here, or '' when it can. */
export function whyNot(): string {
	if (!window.isSecureContext)
		return 'Browsers only let a page record at an address that starts with https, or at localhost. This one is neither, so voice notes can’t be recorded here.';
	if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined')
		return 'This browser can’t record sound.';
	return '';
}

const REFUSED: Record<string, string> = {
	NotAllowedError:
		'Preston may not use the microphone. Allow it for this site in the browser’s settings, then try again.',
	NotFoundError: 'No microphone was found.',
	NotReadableError: 'The microphone is in use by something else.'
};

interface Running {
	of: Recording;
	recorder: MediaRecorder;
	begun: number;
	pieces: Piece[];
	/** What is still being put on the device. */
	writing: Promise<unknown>;
	timer: ReturnType<typeof setInterval>;
	/** Set when nothing of it is to be kept. */
	thrown: boolean;
	/** Lets go of the lock. */
	free: () => void;
	over: Promise<void>;
}
let running: Running | null = null;
let isAsking = false;

/** Begins one in a note, once the person lets the page use the microphone. */
export async function start(ws: string, note: string): Promise<Recording> {
	const why = whyNot();
	if (why) throw new CantRecord(why);
	if (running || isAsking) throw new CantRecord('A voice note is being recorded already.');
	isAsking = true;
	try {
		const stream = await navigator.mediaDevices
			.getUserMedia({ audio: { channelCount: 1 } })
			.catch((err: Error) => {
				console.warn('Preston: no microphone:', err);
				throw new CantRecord(REFUSED[err.name] ?? 'The microphone could not be started.');
			});
		try {
			return await record(stream, ws, note);
		} catch (err) {
			for (const track of stream.getTracks()) track.stop();
			console.warn('Preston: recording did not begin:', err);
			throw new CantRecord('Recording could not be started.');
		}
	} finally {
		isAsking = false;
	}
}

async function record(stream: MediaStream, ws: string, note: string): Promise<Recording> {
	const kind = pickKind((k) => MediaRecorder.isTypeSupported(k));
	const recorder = new MediaRecorder(stream, {
		...(kind ? { mimeType: kind } : {}),
		audioBitsPerSecond: BITS_PER_SECOND
	});
	const mime = plainKind(recorder.mimeType || kind || 'audio/webm');
	const id = timedUuid();
	const of = { id, ws, note, mime, user: engine.user ?? '', name: soundName(mime, new Date()) };
	const free = await holdLock(id);
	makeNote(note);
	toWrite.begun(id);
	try {
		await begin(of);
	} catch (err) {
		// It is kept in the page until it is over, and goes to the server then.
		console.warn('Preston: a recording is not kept as it goes:', err);
	}
	let ended = () => {};
	const mine: Running = {
		of,
		recorder,
		begun: performance.now(),
		pieces: [],
		writing: Promise.resolve(),
		thrown: false,
		free,
		timer: setInterval(tick, 250),
		over: new Promise((done) => (ended = done))
	};
	let size = 0;
	recorder.ondataavailable = ({ data }) => {
		if (!data.size) return;
		const [n, ms] = [mine.pieces.length, performance.now() - mine.begun];
		mine.writing = mine.writing.then(async () => {
			const piece = { of: id, n, ms, bytes: await data.arrayBuffer() };
			mine.pieces[n] = piece;
			if (!mine.thrown) await add(piece).catch(() => noRoom(mine));
		});
		// Its place is taken at once, so that the next has the next number.
		mine.pieces.length = n + 1;
		size += data.size;
		if (size > MOST_BYTES) end(mine, 'The voice note is as large as one can be. It is kept.');
	};
	// Stopped here, by the browser, or because the microphone was taken away.
	recorder.onstop = () => void close(mine).finally(ended);
	recorder.start(PIECE);
	mine.begun = performance.now();
	running = mine;
	recording.now = { id, note, seconds: 0 };
	announce(`Recording. A voice note can be ${MOST_MINUTES} minutes long.`);
	return of;
}

/** Holds a recording's lock until what this gives is called. */
function holdLock(id: string): Promise<() => void> {
	if (!navigator.locks) return Promise.resolve(() => {});
	return new Promise((got, failed) => {
		navigator.locks.request(lockOf(id), () => new Promise<void>((free) => got(free))).catch(failed);
	});
}

function tick() {
	if (!running || !recording.now) return;
	const seconds = (performance.now() - running.begun) / 1000;
	recording.now.seconds = seconds;
	if (seconds >= MOST_MINUTES * 60)
		end(
			running,
			`The voice note is ${MOST_MINUTES} minutes long, the most one can be. It is kept.`
		);
}

function end(mine: Running, why: string) {
	if (mine.recorder.state === 'inactive') return;
	toasts.show(why, { sticky: true, closable: true });
	mine.recorder.stop();
}

let isSaid = false;
function noRoom(mine: Running) {
	if (isSaid) return;
	isSaid = true;
	end(mine, 'This device has no room for more of the voice note. What was recorded is kept.');
}

/** After the last piece has come. */
async function close(mine: Running): Promise<void> {
	clearInterval(mine.timer);
	for (const track of mine.recorder.stream.getTracks()) track.stop();
	if (running === mine) {
		running = null;
		isSaid = false;
	}
	const { of } = mine;
	try {
		await mine.writing;
		if (mine.thrown) {
			toWrite.done(of.id);
			await drop(of.id);
		} else await finish(of, mine.pieces);
	} catch (err) {
		console.warn('Preston: a voice note could not be kept:', err);
		const file = whole(of, mine.pieces);
		if (file && !mine.thrown) {
			saveBlob(file, of.name);
			toasts.error('The voice note could not be kept in Preston, so it was saved as a download.');
		}
	} finally {
		if (recording.now?.id === of.id) recording.now = null;
		mine.free();
	}
}

/** Ends the recording and keeps it as a file of its note. */
export async function stop(): Promise<void> {
	const mine = running;
	if (!mine) return;
	if (mine.recorder.state !== 'inactive') mine.recorder.stop();
	await mine.over;
}

/** Ends the recording, and keeps nothing of it. */
export async function discard(): Promise<void> {
	if (running) running.thrown = true;
	await stop();
}

// Signed out: what is on the device stays or goes as the rest of what was not sent does.
onSignOut(() => {
	if (!running) return;
	const mine = running;
	running = null;
	recording.now = null;
	mine.recorder.onstop = null;
	mine.recorder.ondataavailable = null;
	clearInterval(mine.timer);
	for (const track of mine.recorder.stream.getTracks()) track.stop();
	mine.free();
});
