// The icon each kind of shape has in the toolbar and the list.
import Circle from '@lucide/svelte/icons/circle';
import Cloud from '@lucide/svelte/icons/cloud';
import Cylinder from '@lucide/svelte/icons/cylinder';
import Diamond from '@lucide/svelte/icons/diamond';
import Group from '@lucide/svelte/icons/group';
import Hexagon from '@lucide/svelte/icons/hexagon';
import ImageIcon from '@lucide/svelte/icons/image';
import Layers from '@lucide/svelte/icons/layers';
import MessageSquare from '@lucide/svelte/icons/message-square';
import MoveUpRight from '@lucide/svelte/icons/move-up-right';
import Octagon from '@lucide/svelte/icons/octagon';
import PenLine from '@lucide/svelte/icons/pen-line';
import Pentagon from '@lucide/svelte/icons/pentagon';
import Plus from '@lucide/svelte/icons/plus';
import ArrowBigRight from '@lucide/svelte/icons/arrow-big-right';
import Shapes from '@lucide/svelte/icons/shapes';
import Slash from '@lucide/svelte/icons/slash';
import Spline from '@lucide/svelte/icons/spline';
import Square from '@lucide/svelte/icons/square';
import Star from '@lucide/svelte/icons/star';
import StickyNote from '@lucide/svelte/icons/sticky-note';
import Triangle from '@lucide/svelte/icons/triangle';
import Type from '@lucide/svelte/icons/type';
import type { Component } from 'svelte';
import type { ShapeKind } from './model';

type Icon = Component<{ size?: number; 'aria-hidden'?: 'true' }>;

export const ICONS = {
	rect: Square,
	ellipse: Circle,
	diamond: Diamond,
	cylinder: Cylinder,
	triangle: Triangle,
	parallelogram: Shapes,
	trapezoid: Shapes,
	pentagon: Pentagon,
	hexagon: Hexagon,
	octagon: Octagon,
	star: Star,
	cross: Plus,
	cloud: Cloud,
	bubble: MessageSquare,
	'arrow-block': ArrowBigRight,
	text: Type,
	sticky: StickyNote,
	arrow: MoveUpRight,
	line: Slash,
	pen: PenLine,
	path: Spline,
	image: ImageIcon,
	group: Group,
	layer: Layers
} as unknown as Record<ShapeKind, Icon>;
