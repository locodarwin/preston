<script lang="ts">
	// Someone's daily notes: the days, and the one shown, which is made by the first thing
	// put in it (daily/session.svelte.ts). At midnight a day with nothing in it becomes
	// the new one; one that is written in stays.
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { onMount, untrack } from 'svelte';
	import { noteByItself } from '../../noteWindow';
	import { subnotebookActions, type MenuItem } from '../../contextMenu.svelte';
	import { DAILY_NAME } from '../../daily/ids';
	import { DaySession, dayTemplate } from '../../daily/session.svelte';
	import { addDays, isDay } from '../../daily/days';
	import { today } from '../../daily/today.svelte';
	import { dailyHome, hasHome, keptDaily, noteOfDay } from '../../daily/where';
	import { goesOnIn } from '../../docs/heldCursor';
	import { dayName } from '../../noteName';
	import { noteHref } from '../../notes';
	import { goto } from '$app/navigation';
	import { preferences } from '../../preferences.svelte';
	import { session as account } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { docKey } from '../../sync/liveBody';
	import type { Note } from '../../sync/entities';
	import { restoreNote } from '../../sync/notes';
	import { saveTyping } from '../../sync/openTexts';
	import { restoreSubnotebook } from '../../sync/restoreSubnotebook';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import EmptyState from '../EmptyState.svelte';
	import MoreButton from '../MoreButton.svelte';
	import PlaceHead from '../PlaceHead.svelte';
	import type { Days } from './days';
	import Notes from './Notes.svelte';
	import OnThisDay from './OnThisDay.svelte';

	/** How many of the last days are looked at for one that was left with nothing in it. */
	const LOOKED_AT = 5;

	interface Props {
		ws: string;
		phone: boolean;
		/** The day in the address, or "list" for the days on a phone. */
		asked: string | null;
		noteId: string | null;
		template: string | null;
		go: (to: Record<string, string | null>, replace?: boolean) => Promise<void>;
	}
	let { ws, phone, asked, noteId, template, go }: Props = $props();

	const replica = $derived(engine.replica(ws));
	const home = $derived(dailyHome(ws).home);
	const title = $derived(home?.name || DAILY_NAME);

	/** A note that is not of a day, or a day by its note's address. */
	const other = $derived(noteId ? replica?.note(noteId) : undefined);
	/** The day shown when the address has none: today, as it was when it was last gone to. */
	let held = $state(today.look());
	const day = $derived(isDay(asked) ? asked : (other?.day ?? held));
	const isOther = $derived(!!noteId && !other?.day);
	const listed = $derived(phone && asked === 'list');

	$effect(() => today.follow());
	$effect(() => {
		const now = today.day;
		untrack(() => {
			if (now === held) return;
			const isWrittenIn = !isDay(asked) && !noteId && day === held && shown?.isTouched;
			if (!isWrittenIn) held = now;
			// Nobody's sentence is cut in two: the day written in stays, by its own address, and
			// is the one shown until it has that. Its editor would go and come back otherwise,
			// and what is typed meanwhile would go nowhere.
			else void go({ day: held }, true).then(() => (held = today.day));
		});
	});

	/** Another one once a row that has it can't be written in any more (daily/usedUp.svelte.ts). */
	const id = $derived(noteOfDay(ws, day).id);
	// It goes on in another note while it is written in: so do the cursor and what is typed.
	let last: { ws: string; day: string; id: string } | undefined;
	$effect.pre(() => {
		const now = { ws, day, id };
		const isWriting = !!document.activeElement?.closest('.daily .doc-body');
		if (isWriting && last?.ws === ws && last.day === day && last.id !== id)
			goesOnIn(docKey(last.id), docKey(id));
		last = now;
	});
	let shown = $state.raw<DaySession>();
	$effect(() => {
		if (isOther || listed) return;
		const one = new DaySession(ws, day, id);
		shown = one;
		return () => {
			shown = undefined;
			// Once its editor has gone, and has saved what was typed.
			queueMicrotask(() => {
				saveTyping(true);
				one.leave();
			});
		};
	});
	$effect(() => shown?.follow());
	// A page closed as a day was emptied had no time to let go of it.
	onMount(() => {
		for (const n of keptDaily(ws).list.slice(0, LOOKED_AT))
			if (n.day && n.id !== id) new DaySession(ws, n.day, n.id).leave();
	});
	const how = $derived(shown?.state);

	const kept = $derived(keptDaily(ws));
	const list = $derived(kept.list);

	function open(id: string) {
		const note = list.find((n) => n.id === id);
		// Under a day that was moved elsewhere, and so not among these.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
		if (!note) return goto(noteHref({ id }));
		const to = note.day ? { day: note.day, note: null } : { day: null, note: id };
		return go({ ...to, template: null, thread: null });
	}
	const toDay = (to: string) =>
		go({ day: to === today.look() ? null : to, note: null, template: null, thread: null });
	const showToday = () => {
		held = today.look();
		void toDay(held);
	};
	/** The day after, up to today; from there on only days that have a note already. */
	const next = $derived(
		day < today.day
			? addDays(day, 1)
			: list
					.map((n) => n.day)
					.filter((d): d is string => !!d && d > day)
					.at(-1)
	);

	const chosen = $derived(dayTemplate(ws));
	function choose(id: string | null) {
		const dailyTemplates = { ...preferences.current.dailyTemplates };
		if (id) dailyTemplates[ws] = id;
		else delete dailyTemplates[ws];
		preferences.set({ dailyTemplates });
	}
	/**
	 * How long what is in the trash can surely be restored (syncer.TrashDays). After that the
	 * server may have it no more, and only it knows.
	 */
	const SURE = 30 * 24 * 3600_000;
	const trashed = $derived(
		how === 'trash'
			? shown?.trashed
			: how === 'home in trash'
				? replica?.anySubnotebook(shown!.trashedHome!)?.deletedAt
				: undefined
	);
	const isUnsure = $derived(
		engine.state === 'offline' && !!trashed && Date.now() - Date.parse(trashed) > SURE
	);
	/** Restores it once the server has said that it is there still. */
	async function restore() {
		const [one, was] = [shown, how];
		if (!one) return;
		const home = one.trashedHome;
		await engine.pull(ws);
		if (isUnsure) return;
		const isThere = was === 'trash' ? replica?.note(one.id) : replica?.anySubnotebook(home ?? '');
		if (!isThere) toasts.show("It was deleted for good, so it can't be restored.");
		else if (was === 'trash') await restoreNote(ws, one.id);
		else await restoreSubnotebook(ws, home!);
	}
	const templates = $derived(replica?.templates() ?? []);
	const menu = () => ({
		name: title,
		kind: 'daily notes actions',
		items: [
			{
				id: 'template',
				label: 'Template for new days',
				sub: (): MenuItem[] => [
					{ id: 'none', label: 'None', checked: !chosen, run: () => choose(null) },
					...templates.map((t) => ({
						...{ id: t.id, label: t.name, checked: t.id === chosen?.id },
						run: () => choose(t.id)
					}))
				]
			}
		] as MenuItem[]
	});

	const days = $derived<Days>({
		list,
		under: kept.under,
		note: isOther ? (other?.deletedAt ? undefined : other) : note(),
		unmade:
			shown && how === 'unmade'
				? {
						place: hasHome() ? title : 'Unfiled',
						fields: shown.fields,
						begin: shown.begin,
						why: 'There is nothing in this day yet.'
					}
				: undefined,
		listed,
		menu: templates.length ? menu : undefined,
		open,
		showToday,
		showList: () => void go({ day: 'list', note: null, template: null, thread: null }),
		over: phone ? turn : undefined,
		end: shown ? end : undefined,
		gone
	});
	function note(): Note | undefined {
		return shown && (how === 'there' || how === 'unmade') ? shown.note : undefined;
	}
</script>

<!-- A page that goes for good with nothing in it leaves nothing either. -->
<svelte:window
	onpagehide={() => {
		saveTyping(true);
		shown?.leave();
	}}
/>

<svelte:head
	><title>{day === today.day && !isOther && !listed ? 'Today' : title} · Preston</title
	></svelte:head
>

{#snippet turn()}
	<div class="turn" role="group" aria-label="Go to another day">
		<button type="button" onclick={() => void toDay(addDays(day, -1))}
			><ChevronLeft size={16} />Earlier</button
		>
		<button
			type="button"
			aria-current={day === today.day && !isOther ? 'date' : undefined}
			onclick={showToday}>Today</button
		>
		<button type="button" disabled={!next} onclick={() => next && void toDay(next)}
			>Next<ChevronRight size={16} /></button
		>
	</div>
{/snippet}
{#snippet end()}
	<OnThisDay {ws} {day} except={shown?.id ?? ''} />
{/snippet}
{#snippet back(title: string, hint: string)}
	<EmptyState
		page={phone}
		{title}
		hint={isUnsure
			? 'It was deleted more than 30 days ago, so it may be gone for good. Connect to find out.'
			: hint}
	/>
	{#if !isUnsure}
		<p class="restore"><Button onclick={() => void restore()}>Restore</Button></p>
	{/if}
{/snippet}
{#snippet gone()}
	{#if shown && how === 'trash'}
		{@render back(`The note for ${dayName(day)} is in the trash`, 'Restore it to open it again.')}
	{:else if shown && how === 'home in trash'}
		{@render back(
			`${replica?.anySubnotebook(shown.trashedHome!)?.name || DAILY_NAME} is in the trash`,
			'Your daily notes are kept in it. Restore it to write in them again.'
		)}
	{/if}
{/snippet}

<div class="daily" data-screen>
	{#if (!phone || listed) && !noteByItself()}
		<PlaceHead
			{title}
			{phone}
			only={account.local ? '' : 'Only you'}
			menuOf={home && !home.deletedAt ? subnotebookActions(ws, home.id) : undefined}
			end={turn}
		>
			{#snippet tools()}
				{#if home && !home.deletedAt}
					<MoreButton
						class="more"
						label="More for this subnotebook"
						menu={subnotebookActions(ws, home.id)}
						omit={['open', 'up', 'down']}
					/>
				{/if}
			{/snippet}
		</PlaceHead>
	{/if}
	<div class="body">
		<Notes
			{ws}
			subnotebookId={home && !home.deletedAt ? home.id : null}
			noteId={isOther ? noteId : null}
			{template}
			heading={(phone && !listed) || noteByItself() ? 'h1' : 'h2'}
			{days}
			go={(to, replace) => go({ ...to }, replace)}
		/>
	</div>
</div>

<style>
	/* One screen tall, less what the layout puts over it. */
	.daily {
		display: flex;
		flex-direction: column;
		height: calc(100% - var(--above, 0px));
		min-height: 0;
	}
	.body {
		display: flex;
		flex: 1;
		min-height: 0;
	}
	.body > :global(*) {
		flex: 1;
		min-width: 0;
	}
	.turn {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}
	.turn button {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-height: max(var(--tap-min), 28px);
		padding: 0 var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.turn button:hover:not(:disabled) {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.turn button[aria-current] {
		color: var(--text-primary);
		font-weight: 600;
	}
	.turn button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.restore {
		display: flex;
		justify-content: center;
		margin-top: -18vh;
	}
	@media (max-width: 720px) {
		.turn {
			margin: 0 calc(-1 * var(--space-2)) var(--space-2);
		}
	}
</style>
