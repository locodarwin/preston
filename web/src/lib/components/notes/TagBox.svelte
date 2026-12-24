<script lang="ts">
	// The tags of one note, or those that several notes picked in a list have in common:
	// each can be taken off, and a field under them puts more on, with those there are to
	// choose from, the most used first. What is typed is a tag only once it is ended with
	// Enter or a comma, as it was typed: one like it is taken by choosing it. So closing the
	// box, leaving the note or losing the page drops it. It says what it did once it closes,
	// with one Undo for all of it. The same box is for what is no note in a list: a template,
	// or a quick note that may not be made yet.
	import Plus from '@lucide/svelte/icons/plus';
	import Tag from '@lucide/svelte/icons/tag';
	import X from '@lucide/svelte/icons/x';
	import { onDestroy, tick, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { noteTitle } from '../../notes';
	import { score } from '../../search';
	import { engine } from '../../sync/engine.svelte';
	import type { Note } from '../../sync/entities';
	import { asWritten, setTag, type Retagged } from '../../sync/tags';
	import { hasTag, MAX_TAGS, sameTag, tagKey } from '../../tags';
	import { cleanTag, listTags } from '../../tagWords';
	import { toasts } from '../../toasts.svelte';
	import Announcer from '../Announcer.svelte';
	import Button from '../Button.svelte';

	interface Props {
		ws: string;
		/** The notes it is about, by their IDs. */
		ids?: string[];
		/** Or the one thing it is about, and how a tag is put on it or taken off. */
		own?: { name: string; tags: string[]; set: (tag: string, on: boolean) => Retagged };
		/** Says nothing when it closes: what it did shows, and has no undo. */
		quiet?: boolean;
		/** What it opens beside: a button, a row or the bar about those picked. */
		by?: Element | null;
		onclose: () => void;
	}
	let { ws, ids = [], own, quiet = false, by, onclose }: Props = $props();
	const uid = $props.id();
	const replica = $derived(engine.replica(ws));
	const notes = $derived(ids.map((id) => replica?.note(id)).filter((n): n is Note => !!n));
	/** As it opened, for whoever opened it has let go of it by the time this closes. */
	const beside = untrack(() => by);
	const several = untrack(() => ids.length > 1);
	const plural = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'note' : 'notes'}`;

	/** Those that all of the notes have. */
	const shared = $derived(
		own?.tags ?? (notes[0]?.tags ?? []).filter((t) => notes.every((n) => hasTag(n.tags, t)))
	);

	let words = $state('');
	const typed = $derived(cleanTag(words));
	/** How many choices are shown: more of them are found by typing. */
	const MOST = 50;
	const byUse = $derived(
		[...(replica?.tags().values() ?? [])].sort(
			(a, b) => b.own - a.own || b.notes - a.notes || a.tag.localeCompare(b.tag, 'en-US')
		)
	);
	const typedKey = $derived(tagKey(typed));
	const hasTyped = $derived(!!typed && hasTag(shared, typed));
	/** What is typed, first, whether or not there is such a tag, and then those like it. */
	const choices = $derived.by(() => {
		const here = new Set(shared.map(tagKey));
		const q = typedKey;
		const others = byUse.filter((t) => !here.has(t.key) && t.key !== q);
		const like = q
			? others
					.map((t) => ({ t, s: score(t.key, q) }))
					.filter((f) => f.s > 0)
					.sort((a, b) => b.s - a.s)
					.map((f) => f.t)
			: words.trim()
				? []
				: others;
		const out = like.slice(0, MOST).map((t) => ({ key: t.key, tag: t.tag, isNew: false }));
		if (q && !hasTyped)
			out.unshift({ key: q, tag: asWritten(ws, typed), isNew: !replica?.tags().has(q) });
		return out;
	});
	/** The one the arrow keys went to, by its key, until something else is typed. */
	let gone = $derived.by<string | null>(() => {
		void words;
		return null;
	});
	/** The choice Enter takes: what is typed, unless the arrow keys chose another. */
	const active = $derived.by(() => {
		const at = gone === null ? -1 : choices.findIndex((c) => c.key === gone);
		return at < 0 && typed && !hasTyped ? 0 : at;
	});
	$effect(() => {
		if (typed) announce(`${choices.filter((c) => !c.isNew).length} found`, 500);
	});

	/** Why something was not done, shown under the field. */
	let problem = $state('');
	const steps: { tag: string; on: boolean; did: Retagged }[] = [];
	function change(tag: string, on: boolean) {
		const did = own ? own.set(tag, on) : setTag(ws, ids, tag, on);
		problem = [
			did.kept ? `${plural(did.kept)} stayed as before: locked, or only for you to read` : '',
			!did.full
				? ''
				: own
					? `It has ${MAX_TAGS} tags already, the most there can be`
					: `${plural(did.full)} already with ${MAX_TAGS} tags, the most there can be`
		]
			.filter(Boolean)
			.join('. ');
		if (did.changed) steps.push({ tag, on, did });
		const said = on ? `Added #${tag}` : `Took off #${tag}`;
		announce([did.changed ? said : '', problem].filter(Boolean).join('. '));
	}
	function add(tag: string) {
		if (tag && !hasTag(shared, tag)) change(tag, true);
		words = '';
		input?.focus();
	}
	/** A comma ends a tag, also in what is pasted, and on a phone, where no key is heard. */
	function typing(e: Event) {
		problem = '';
		if ((e as InputEvent).isComposing || !/[,，、\n]/.test(words)) return;
		const parts = words.split(/[,，、\n]/);
		const rest = parts.pop()!;
		for (const part of parts) {
			const tag = cleanTag(part);
			if (tag) add(asWritten(ws, tag));
		}
		words = rest;
	}

	/** What was done, as one message with one Undo. One note's new tags are seen on it, and need none. */
	function tell() {
		const last = steps.filter((s, i) => !steps.slice(i + 1).some((t) => sameTag(t.tag, s.tag)));
		const [on, off] = [true, false].map((w) => last.filter((s) => s.on === w).map((s) => s.tag));
		if (!several && !off.length) return;
		const count = plural(Math.max(...last.map((s) => s.did.changed)));
		const said = !several
			? `Took off ${listTags(off)}`
			: !off.length
				? `Added ${listTags(on)} to ${count}`
				: !on.length
					? `Took ${listTags(off)} off ${count}`
					: `Added ${listTags(on)} and took off ${listTags(off)}`;
		const back = several ? steps : steps.filter((s) => off.some((t) => sameTag(t, s.tag)));
		toasts.show([said, problem].filter(Boolean).join('. '), {
			onundo: async () => {
				for (const s of [...back].reverse()) await s.did.undo();
			}
		});
	}
	onDestroy(() => steps.length && !quiet && tell());

	// All of them went, by someone else's hand.
	$effect(() => {
		if (!own && !notes.length) onclose();
	});

	let dialog = $state<HTMLDialogElement>();
	let input = $state<HTMLInputElement>();
	let at = $state<{ left: number; top?: number; bottom?: number } | null>(null);
	/** The most room it takes. */
	const [WIDE, HIGH] = [290, 400];
	$effect(() => {
		if (!dialog || dialog.open) return;
		const opener = document.activeElement;
		const box = by?.getBoundingClientRect();
		if (box?.width && !matchMedia('(max-width: 720px)').matches) {
			const left = Math.max(12, Math.min(box.left, innerWidth - WIDE - 12));
			// Under what asked, or over it where there is more room.
			at =
				innerHeight - box.bottom >= HIGH || box.top < HIGH
					? { left, top: Math.max(12, Math.min(box.bottom + 4, innerHeight - HIGH)) }
					: { left, bottom: innerHeight - box.top + 4 };
		}
		dialog.showModal();
		input?.focus();
		return () => {
			queueMicrotask(() => {
				const now = document.activeElement;
				if (now && now !== document.body) return;
				// What had the focus, or when nothing had it what this opened beside.
				for (const el of [opener, beside, beside?.querySelector('button')])
					if (el instanceof HTMLElement && el !== document.body && el.isConnected) {
						el.focus();
						if (document.activeElement === el) return;
					}
			});
		};
	});

	function keys(e: KeyboardEvent) {
		if (e.isComposing) return;
		const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (by) {
			e.preventDefault();
			const to = choices[Math.max(0, Math.min(choices.length - 1, active + by))];
			if (!to) return;
			gone = to.key;
			void tick().then(() =>
				document.getElementById(`${uid}-${active}`)?.scrollIntoView({ block: 'nearest' })
			);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const choice = choices[active];
			if (choice) add(choice.tag);
			// Enter with nothing typed ends it.
			else if (!words.trim()) onclose();
			else words = '';
		}
	}
</script>

<!-- A click beside it closes it, as it does a menu; Escape does the same from the keyboard. -->
<dialog
	bind:this={dialog}
	aria-label={several
		? `Tags of ${plural(ids.length)}`
		: `Tags of ${own ? own.name : notes[0] ? noteTitle(notes[0]) : ''}`}
	class:placed={at}
	style:left={at ? `${at.left}px` : null}
	style:top={at?.top === undefined ? null : `${at.top}px`}
	style:bottom={at?.bottom === undefined ? null : `${at.bottom}px`}
	oncancel={(e) => {
		e.preventDefault();
		onclose();
	}}
	onclose={(e) => !e.currentTarget.open && onclose()}
	onclick={(e) => e.target === e.currentTarget && onclose()}
>
	<div class="inside">
		{#if several}<p class="head">
				{shared.length
					? `On all ${plural(notes.length)}`
					: `No tag is on all ${plural(notes.length)}`}
			</p>{/if}
		{#if shared.length}
			<ul class="on" aria-label={several ? 'Tags they all have' : 'Tags it has'}>
				{#each shared as tag (tag)}
					<li>
						<span>#{tag}</span><button
							type="button"
							aria-label={`Take off #${tag}`}
							title={several ? 'Take off all of them' : 'Take off'}
							onclick={() => {
								change(tag, false);
								input?.focus();
							}}><X size={12} /></button
						>
					</li>
				{/each}
			</ul>
		{/if}
		<input
			type="text"
			autocomplete="off"
			autocapitalize="none"
			spellcheck="false"
			enterkeyhint="enter"
			maxlength="400"
			aria-label="Add a tag"
			placeholder="Add a tag"
			role="combobox"
			aria-expanded={choices.length > 0}
			aria-controls="{uid}-list"
			aria-autocomplete="list"
			aria-activedescendant={choices[active] ? `${uid}-${active}` : undefined}
			aria-describedby={problem ? `${uid}-problem` : undefined}
			bind:this={input}
			bind:value={words}
			oninput={typing}
			onkeydown={keys}
		/>
		{#if problem}<p id="{uid}-problem" class="problem">{problem}.</p>{/if}
		{#if hasTyped}<p>{several ? 'They all have' : 'It has'} that tag already.</p>{/if}
		<ul class="choices" id="{uid}-list" role="listbox" aria-label="Tags">
			{#each choices as c, i (c.key)}
				<!-- The field has the keys. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id="{uid}-{i}"
					role="option"
					aria-selected={i === active}
					class:new={c.isNew}
					onclick={() => add(c.tag)}
				>
					{#if c.isNew}<Plus size={16} />{:else}<Tag size={14} />{/if}
					<span>{c.isNew ? `New tag “${c.tag}”` : c.tag}</span>
				</li>
			{/each}
		</ul>
		{#if !typed && !choices.length}
			<p>
				{words.trim()
					? 'A tag has letters, digits, - and _.'
					: 'Type a tag, such as house, or house/roof for one inside it.'}
			</p>
		{/if}
		<div class="foot"><Button size="sm" onclick={onclose}>Done</Button></div>
	</div>
	<Announcer inDialog />
</dialog>

<style>
	dialog {
		width: 290px;
		max-width: none;
		max-height: calc(100vh - 24px);
		padding: 0;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
	}
	.placed {
		position: fixed;
		inset: auto;
		margin: 0;
	}
	dialog::backdrop {
		background: none;
	}
	.inside {
		display: grid;
		gap: var(--space-2);
		padding: var(--space-2);
	}
	ul {
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	.on {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		max-height: min(120px, 20vh);
	}
	.on li {
		display: inline-flex;
		align-items: center;
		max-width: 100%;
		border-radius: var(--radius-full);
		background: var(--surface-2);
		font-size: var(--text-xs);
		font-weight: 550;
	}
	.on span {
		padding-left: var(--space-2);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.on button {
		display: grid;
		flex: none;
		place-items: center;
		width: max(var(--tap-min), 24px);
		height: max(var(--tap-min), 24px);
		padding: 0;
		border: none;
		border-radius: var(--radius-full);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.on button:hover {
		color: var(--text-primary);
	}
	input {
		width: 100%;
		min-width: 0;
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.choices {
		max-height: min(220px, 35vh);
	}
	.choices:empty {
		display: none;
	}
	.choices li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 32px;
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	@media (hover: hover) {
		.choices li:hover {
			background: var(--surface-2);
		}
	}
	.choices li[aria-selected='true'] {
		background: var(--accent-soft);
	}
	.choices li.new {
		color: var(--text-secondary);
	}
	.choices li :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	.choices span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	p {
		margin: 0;
		padding: 0 var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.head {
		font-size: var(--text-xs);
	}
	.problem {
		color: var(--danger);
	}
	.foot {
		display: flex;
		justify-content: flex-end;
	}
	@media (max-width: 720px) {
		dialog,
		.placed {
			inset: 0 0 auto;
			width: calc(100% - 2 * var(--space-3));
			margin: calc(env(safe-area-inset-top) + var(--space-3)) var(--space-3) auto;
		}
		dialog::backdrop {
			background: var(--scrim, oklch(0 0 0 / 0.25));
		}
		.inside {
			padding: var(--space-3);
		}
		.on li {
			font-size: var(--text-md);
		}
		input {
			height: var(--touch-target);
			font-size: var(--text-lg);
		}
		.choices {
			max-height: 30vh;
		}
		.choices li {
			min-height: 48px;
			font-size: var(--text-lg);
		}
		.foot > :global(.button) {
			height: var(--touch-target);
			font-size: var(--text-md);
		}
	}
</style>
