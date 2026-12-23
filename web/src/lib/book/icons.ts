// The icon each type of project has, in the sidebar, lists and the new
// project dialog.
import BookOpen from '@lucide/svelte/icons/book-open';
import Clapperboard from '@lucide/svelte/icons/clapperboard';
import Drama from '@lucide/svelte/icons/drama';
import Feather from '@lucide/svelte/icons/feather';
import File from '@lucide/svelte/icons/file';
import FileText from '@lucide/svelte/icons/file-text';
import Library from '@lucide/svelte/icons/library';
import Newspaper from '@lucide/svelte/icons/newspaper';
import NotebookPen from '@lucide/svelte/icons/notebook-pen';
import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
import Quote from '@lucide/svelte/icons/quote';
import ScrollText from '@lucide/svelte/icons/scroll-text';
import type { Component } from 'svelte';
import type { ProjectType } from '../sync/entities';

export const TYPE_ICONS: Record<ProjectType, Component<{ size?: number }>> = {
	novel: Feather,
	novella: BookOpen,
	short_story: ScrollText,
	collection: Library,
	memoir: NotebookPen,
	nonfiction: FileText,
	essay: Newspaper,
	poetry: Quote,
	screenplay: Clapperboard,
	stage_play: Drama,
	comic: PanelsTopLeft,
	other: File
};
