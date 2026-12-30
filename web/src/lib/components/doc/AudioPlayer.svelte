<script lang="ts">
	// A sound in a note: play, a place in it, how fast, and what to say while its file is not
	// here. The whole file is read before it plays, so that one that waits on this device, or
	// was heard here before, plays with no connection too.
	import Captions from '@lucide/svelte/icons/captions';
	import Download from '@lucide/svelte/icons/download';
	import Mic from '@lucide/svelte/icons/mic';
	import Pause from '@lucide/svelte/icons/pause';
	import Play from '@lucide/svelte/icons/play';
	import X from '@lucide/svelte/icons/x';
	import { onDestroy, tick, untrack } from 'svelte';
	import { about } from '../../recording/about.svelte';
	import { keptAt } from '../../attachmentUrl';
	import { saveBlob } from '../../pictureAddress';
	import { recording } from '../../recording/now.svelte';
	import { player } from '../../recording/playing.svelte';
	import { toWrite } from '../../recording/toWrite';
	import { writing } from '../../recording/writing.svelte';
	import { clockOf } from '../../recording/sound';
	import { blobOf, local } from '../../sync/db';
	import { engine } from '../../sync/engine.svelte';
	import { waiting } from '../../sync/waiting.svelte';
	import { madeAt } from '../../uuid';

	interface Props {
		src: string;
		name: string;
		editable: boolean;
		onremove: () => void;
		/** Puts what was said in it under it. */
		onwords: (text: string) => boolean;
	}
	let { src, name, editable, onremove, onwords }: Props = $props();

	/** One of this size is read as it comes into sight, a longer one when it is played. */
	const SMALL = 3 * 1024 * 1024;
	/** How long one may be recorded and on its way before it is said not to have come. */
	const LATE = 2 * 60 * 60_000;
	const SPEEDS = [1, 1.25, 1.5, 2, 0.75];

	const kept = $derived(keptAt(src));
	const row = $derived(kept && engine.replica(kept.ws)?.get(kept.entity, kept.id));
	const isHere = $derived(!row && !!kept && waiting.has(kept.id));
	const isNow = $derived(!!kept && recording.now?.id === kept.id);
	const age = $derived(kept ? Date.now() - (madeAt(kept.id) ?? 0) : 0);

	let frame = $state<HTMLElement>();
	let audio = $state<HTMLAudioElement>();
	let sound = $state.raw<
		| { is: 'not read' | 'reading' }
		| { is: 'not to be had'; why: string }
		| { is: 'here'; file: Blob; url: string }
		/** This browser can't play it. */
		| { is: 'unplayable'; file: Blob; url: string; why: string }
	>({ is: 'not read' });
	const url = $derived('url' in sound ? sound.url : null);
	const wrong = $derived('why' in sound ? sound.why : '');
	let length = $state(0);
	let at = $state(0);
	let isPaused = $state(true);
	let isNear = $state(false);

	const said = $derived(
		isNow
			? 'Being recorded'
			: wrong ||
					(row || isHere || url
						? ''
						: age < LATE
							? 'On its way'
							: 'Not here. It may still be on the device it was added on.')
	);

	// Turned into text once it is on the server, where the admin set that up and the notebook's
	// owner turned it on.
	const mayWrite = $derived(
		editable &&
			!!row &&
			kept?.entity === 'note_attachment' &&
			about.now.speech &&
			about.isOn(kept.ws) &&
			!writing.isWritten(src)
	);
	const isWriting = $derived(!!kept && writing.isBusy(kept.id));
	const notWritten = $derived(kept && mayWrite ? writing.wrong(kept.id) : '');
	$effect(() => (kept ? writing.shown(kept.id) : undefined));
	const write = () => writing.start(kept!.ws, kept!.id, onwords);
	$effect(() => {
		if (!mayWrite || isWriting || notWritten || !toWrite.has(kept!.id)) return;
		const { id } = kept!;
		// One window does it.
		if (!navigator.locks) return void write();
		void navigator.locks.request(`preston-writing/${id}`, { ifAvailable: true }, async (mine) => {
			if (mine && toWrite.has(id)) await write();
		});
	});

	/** Reads the file, and gives the player its address. False when it can't be had. */
	async function load(): Promise<boolean> {
		if ('url' in sound) return true;
		if (!kept || sound.is === 'reading') return false;
		sound = { is: 'reading' };
		let file: Blob;
		try {
			const here = await local.pictures.get(kept.id).catch(() => undefined);
			if (here && here.user === (engine.user ?? '')) file = blobOf(here);
			else {
				const answer = await fetch(src);
				if (!answer.ok) {
					sound = { is: 'not to be had', why: 'This recording could not be loaded' };
					return false;
				}
				file = await answer.blob();
			}
		} catch {
			sound = { is: 'not to be had', why: 'This recording needs a connection' };
			return false;
		}
		if (gone) return false;
		// A sound and nothing else: at an address of the app's own, nothing may be read as a page.
		const mime = String(row?.values.mime ?? file.type);
		const type = /^audio\/(?!.*xml)[\w.+-]+$/i.test(mime) ? mime : 'audio/mpeg';
		sound = { is: 'here', file, url: URL.createObjectURL(new Blob([file], { type })) };
		await tick();
		return true;
	}
	let gone = false;
	onDestroy(() => {
		gone = true;
		if (audio) player.over(audio);
		if (url) URL.revokeObjectURL(url);
	});

	$effect(() => {
		if (!frame || isNear) return;
		const seen = new IntersectionObserver(
			(all) => {
				if (all.some((e) => e.isIntersecting)) isNear = true;
			},
			{ rootMargin: '200px' }
		);
		seen.observe(frame);
		return () => seen.disconnect();
	});
	$effect(() => {
		if (isNear && !isNow && (isHere || (row && Number(row.values.size) <= SMALL)))
			// Once: one that can't be had is asked for again by the person, not by this.
			untrack(() => void load());
	});

	async function toggle() {
		if (!(await load()) || !audio) return;
		if (!audio.paused) return audio.pause();
		player.begin(audio);
		await audio.play().catch(() => {});
	}

	/** Some recorders leave out how long a sound is: going to its end tells. */
	function measured() {
		if (!audio) return;
		audio.playbackRate = player.speed;
		if (audio.duration === Infinity) {
			audio.currentTime = 1e9;
			audio.addEventListener('timeupdate', () => audio && (audio.currentTime = 0), { once: true });
		} else if (Number.isFinite(audio.duration)) length = audio.duration;
	}
	function go(to: number) {
		if (!audio) return;
		audio.currentTime = to;
		at = to;
	}
	function faster() {
		player.speed = SPEEDS[(SPEEDS.indexOf(player.speed) + 1) % SPEEDS.length];
	}
	$effect(() => {
		if (audio) audio.playbackRate = player.speed;
	});
	async function save() {
		if ((await load()) && 'file' in sound)
			saveBlob(sound.file, String(row?.values.filename ?? row?.values.name ?? name));
	}
</script>

<section class="sound" aria-label={name} bind:this={frame}>
	{#if said}
		<span class="mark" class:now={isNow}><Mic size={16} /></span>
	{:else}
		<button
			type="button"
			class="play"
			aria-label={isPaused ? 'Play' : 'Pause'}
			title={isPaused ? 'Play' : 'Pause'}
			aria-busy={sound.is === 'reading'}
			onclick={() => void toggle()}
			>{#if isPaused}<Play size={16} />{:else}<Pause size={16} />{/if}</button
		>
	{/if}
	<div class="middle">
		<span class="name">{name}</span>
		{#if said}
			<span class="said" role="status">{said}</span>
		{:else}
			<input
				type="range"
				min="0"
				max={length || 1}
				step="0.1"
				aria-label="Place in the recording"
				aria-valuetext={`${clockOf(at)} of ${clockOf(length)}`}
				disabled={!length}
				value={at}
				oninput={(e) => go(e.currentTarget.valueAsNumber)}
			/>
		{/if}
	</div>
	{#if !said}
		<span class="time">{clockOf(at)}{length ? ` / ${clockOf(length)}` : ''}</span>
		<button
			type="button"
			class="speed"
			aria-label={`Speed: ${player.speed}`}
			title="Speed"
			onclick={faster}>{player.speed}×</button
		>
		{#if mayWrite && !isWriting}
			<button
				type="button"
				aria-label="Turn into text"
				title={`Turn into text, by the server for speech at ${about.now.to}`}
				onclick={() => void write()}><Captions size={14} /></button
			>
		{/if}
		<button type="button" aria-label="Download" title="Download" onclick={() => void save()}
			><Download size={14} /></button
		>
	{:else if sound.is === 'unplayable' && !isNow}
		<button type="button" class="speed" onclick={() => void save()}>Download</button>
	{:else if wrong}
		<button type="button" class="speed" onclick={() => void load()}>Try again</button>
	{/if}
	{#if editable && !isNow}
		<button
			type="button"
			aria-label="Take it out of the note"
			title="Take it out of the note"
			onclick={onremove}><X size={14} /></button
		>
	{/if}
	{#if isWriting}
		<p class="writing" role="status">
			Turning it into text. It can take as long as the recording is.
			<button type="button" class="speed" onclick={() => writing.stop(kept!.id)}>Stop</button>
		</p>
	{:else if notWritten}
		<p class="writing" role="alert">{notWritten}</p>
	{/if}
	{#if url}
		<audio
			src={url}
			preload="metadata"
			bind:this={audio}
			onloadedmetadata={measured}
			ondurationchange={measured}
			ontimeupdate={() => audio && audio.currentTime < 1e8 && (at = audio.currentTime)}
			onplay={() => (isPaused = false)}
			onpause={() => (isPaused = true)}
			onerror={() => {
				if (sound.is === 'here')
					sound = {
						...sound,
						is: 'unplayable',
						why: 'This browser can’t play this kind of sound. Download it to hear it elsewhere'
					};
			}}
		></audio>
	{/if}
</section>

<style>
	.sound {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		max-width: 560px;
		margin: 0.4em 0;
		padding: var(--space-2);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
		font-family: var(--font-ui);
		font-size: var(--text-sm);
		line-height: 1.4;
	}
	button,
	.mark {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: max(var(--tap-min), 26px);
		min-height: max(var(--tap-min), 26px);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-secondary);
	}
	button {
		cursor: pointer;
	}
	button:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.play {
		min-width: max(var(--tap-min), 32px);
		min-height: max(var(--tap-min), 32px);
		border-radius: 50%;
		background: var(--accent-soft, var(--surface-2));
		color: var(--text-primary);
	}
	.now {
		color: var(--danger);
	}
	.middle {
		display: grid;
		flex: 1;
		gap: 2px;
		min-width: 0;
	}
	.name {
		overflow: hidden;
		color: var(--text-primary);
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.said,
	.time {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.time,
	.speed {
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.speed {
		padding: 0 6px;
		font-size: var(--text-xs);
	}
	.writing {
		display: flex;
		flex-basis: 100%;
		align-items: center;
		gap: var(--space-2);
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	input {
		width: 100%;
		min-width: 0;
		height: 24px;
		margin: 0;
		accent-color: var(--accent);
	}
	audio {
		display: none;
	}
	@media (max-width: 720px) {
		.middle {
			flex-basis: 60%;
		}
	}
</style>
