// Colors as files write them, as the #rrggbb or #rrggbbaa that shapes hold.
const NAMED =
	'aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32';
let names: Map<string, string> | undefined;
function byName(name: string): string | undefined {
	if (!names) {
		const list = NAMED.split(' ');
		names = new Map();
		for (let i = 0; i < list.length; i += 2) names.set(list[i], `#${list[i + 1]}`);
	}
	return names.get(name);
}

const hex2 = (n: number) =>
	Math.round(Math.min(255, Math.max(0, n)))
		.toString(16)
		.padStart(2, '0');
const written = (rgb: number[], alpha: number) =>
	`#${rgb.map((n) => hex2(n)).join('')}${alpha < 1 ? hex2(alpha * 255) : ''}`;

/** A part of a color: a number, or a share of `whole`. */
function part(v: string | undefined, whole: number): number {
	if (v === undefined || v === 'none') return 0;
	const n = Number.parseFloat(v);
	if (!Number.isFinite(n)) return Number.NaN;
	return v.endsWith('%') ? (n / 100) * whole : n;
}

function fromHsl(h: number, s: number, l: number): number[] {
	const a = s * Math.min(l, 1 - l);
	return [0, 8, 4].map((n) => {
		const k = (((n + h / 30) % 12) + 12) % 12;
		return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
	});
}

function fromOklch(l: number, c: number, h: number): number[] {
	const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
	const [L, M, S] = [
		(l + 0.3963377774 * a + 0.2158037573 * b) ** 3,
		(l - 0.1055613458 * a - 0.0638541728 * b) ** 3,
		(l - 0.0894841775 * a - 1.291485548 * b) ** 3
	];
	return [
		4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
		-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
		-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S
	].map((x) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
}

/** What SVG has where a file names none, and other colors that are not the theme's but a drawing's own. */
export const [BLACK, WHITE, CLEAR] = ['#000000', '#ffffff', '#00000000'];

/** Where choosing a color of one's own starts. */
export const FIRST = '#3b82f6';

/** A color as #rrggbb, or #rrggbbaa for one that is see-through. Null for what is none. */
export function colorIn(v: string): string | null {
	const s = v.trim().toLowerCase();
	if (s === 'transparent') return CLEAR;
	if (s[0] === '#') {
		if (/^#[0-9a-f]{3,4}$/.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join('')}`;
		return /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/.test(s) ? s : null;
	}
	const call = /^(rgb|hsl|oklch)a?\(([^()]{1,100})\)$/.exec(s);
	if (!call) return byName(s) ?? null;
	const [a, b, c, d] = call[2].split(/[\s,/]+/).filter(Boolean);
	if (c === undefined) return null;
	const alpha = d === undefined ? 1 : Math.min(1, Math.max(0, part(d, 1)));
	const rgb =
		call[1] === 'rgb'
			? [part(a, 255), part(b, 255), part(c, 255)]
			: call[1] === 'hsl'
				? fromHsl(part(a, 360), part(b, 1), part(c, 1))
				: fromOklch(part(a, 1), part(b, 0.4), part(c, 360));
	return [...rgb, alpha].every(Number.isFinite) ? written(rgb, alpha) : null;
}

/** A color made more see-through. */
export function fainter(color: string, opacity: number): string {
	if (opacity >= 1) return color;
	const alpha = color.length > 7 ? Number.parseInt(color.slice(7), 16) / 255 : 1;
	return `${color.slice(0, 7)}${hex2(Math.max(0, opacity) * alpha * 255)}`;
}
