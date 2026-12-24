// The icons a subnotebook or a note can have, by the names they are stored under. Loaded the
// first time one shows (NameIcon.svelte).
import type { Component } from 'svelte';
import Notebook from '@lucide/svelte/icons/notebook';
import BookOpen from '@lucide/svelte/icons/book-open';
import Star from '@lucide/svelte/icons/star';
import Heart from '@lucide/svelte/icons/heart';
import Flag from '@lucide/svelte/icons/flag';
import Bookmark from '@lucide/svelte/icons/bookmark';
import Lightbulb from '@lucide/svelte/icons/lightbulb';
import House from '@lucide/svelte/icons/house';
import Wrench from '@lucide/svelte/icons/wrench';
import Hammer from '@lucide/svelte/icons/hammer';
import KeyRound from '@lucide/svelte/icons/key-round';
import Car from '@lucide/svelte/icons/car';
import Bike from '@lucide/svelte/icons/bike';
import Plane from '@lucide/svelte/icons/plane';
import MapPin from '@lucide/svelte/icons/map-pin';
import Tent from '@lucide/svelte/icons/tent';
import TreePine from '@lucide/svelte/icons/tree-pine';
import Flower from '@lucide/svelte/icons/flower';
import Leaf from '@lucide/svelte/icons/leaf';
import Sun from '@lucide/svelte/icons/sun';
import Cloud from '@lucide/svelte/icons/cloud';
import Mountain from '@lucide/svelte/icons/mountain';
import Waves from '@lucide/svelte/icons/waves';
import Briefcase from '@lucide/svelte/icons/briefcase';
import Building2 from '@lucide/svelte/icons/building-2';
import GraduationCap from '@lucide/svelte/icons/graduation-cap';
import Calculator from '@lucide/svelte/icons/calculator';
import ChartColumn from '@lucide/svelte/icons/chart-column';
import Wallet from '@lucide/svelte/icons/wallet';
import CreditCard from '@lucide/svelte/icons/credit-card';
import ShoppingCart from '@lucide/svelte/icons/shopping-cart';
import Gift from '@lucide/svelte/icons/gift';
import Calendar from '@lucide/svelte/icons/calendar';
import Clock from '@lucide/svelte/icons/clock';
import Bell from '@lucide/svelte/icons/bell';
import Users from '@lucide/svelte/icons/users';
import User from '@lucide/svelte/icons/user';
import Baby from '@lucide/svelte/icons/baby';
import Dog from '@lucide/svelte/icons/dog';
import Cat from '@lucide/svelte/icons/cat';
import Utensils from '@lucide/svelte/icons/utensils';
import Coffee from '@lucide/svelte/icons/coffee';
import Pill from '@lucide/svelte/icons/pill';
import Stethoscope from '@lucide/svelte/icons/stethoscope';
import Dumbbell from '@lucide/svelte/icons/dumbbell';
import Music from '@lucide/svelte/icons/music';
import Camera from '@lucide/svelte/icons/camera';
import Film from '@lucide/svelte/icons/film';
import Gamepad2 from '@lucide/svelte/icons/gamepad-2';
import Palette from '@lucide/svelte/icons/palette';
import CodeXml from '@lucide/svelte/icons/code-xml';
import Server from '@lucide/svelte/icons/server';
import Globe from '@lucide/svelte/icons/globe';
import Mail from '@lucide/svelte/icons/mail';
import Phone from '@lucide/svelte/icons/phone';
import Shield from '@lucide/svelte/icons/shield';
import Archive from '@lucide/svelte/icons/archive';

export const ICONS: Record<string, Component<{ size?: number | string; color?: string }>> = {
	notebook: Notebook,
	'book-open': BookOpen,
	star: Star,
	heart: Heart,
	flag: Flag,
	bookmark: Bookmark,
	lightbulb: Lightbulb,
	house: House,
	wrench: Wrench,
	hammer: Hammer,
	'key-round': KeyRound,
	car: Car,
	bike: Bike,
	plane: Plane,
	'map-pin': MapPin,
	tent: Tent,
	'tree-pine': TreePine,
	flower: Flower,
	leaf: Leaf,
	sun: Sun,
	cloud: Cloud,
	mountain: Mountain,
	waves: Waves,
	briefcase: Briefcase,
	'building-2': Building2,
	'graduation-cap': GraduationCap,
	calculator: Calculator,
	'chart-column': ChartColumn,
	wallet: Wallet,
	'credit-card': CreditCard,
	'shopping-cart': ShoppingCart,
	gift: Gift,
	calendar: Calendar,
	clock: Clock,
	bell: Bell,
	users: Users,
	user: User,
	baby: Baby,
	dog: Dog,
	cat: Cat,
	utensils: Utensils,
	coffee: Coffee,
	pill: Pill,
	stethoscope: Stethoscope,
	dumbbell: Dumbbell,
	music: Music,
	camera: Camera,
	film: Film,
	'gamepad-2': Gamepad2,
	palette: Palette,
	'code-xml': CodeXml,
	server: Server,
	globe: Globe,
	mail: Mail,
	phone: Phone,
	shield: Shield,
	archive: Archive
};
