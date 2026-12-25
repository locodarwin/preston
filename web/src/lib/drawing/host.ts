// All that the drawing editor knows of the app it is in. An app that wants the editor gives it
// one of these (README.md); nothing else in this folder reaches outside it.
import type { Font, Shape, ShapeStyle } from './model';
import type { Paint } from './paint';

/** What changes in a shape's style: each part named takes the value given, or goes with null. */
export type StyleChange = { [K in keyof ShapeStyle]?: ShapeStyle[K] | null };

export type Fields = Partial<Omit<Shape, 'id' | 'kind' | 'style'>> & { style?: StyleChange };

/**
 * One change to one shape: it is made whole (`shape`), has some of its fields set (`set`),
 * or goes or comes back (`gone`). Fields and parts of its style that are not named stay as
 * they are now, whoever changed them since.
 */
export type Edit = { id: string } & (
	| { shape: Shape; set?: undefined; gone?: undefined }
	| {
			set: Fields;
			/** What the words were that `set.text` was made of: what else came to them since stays. */
			from?: string;
			shape?: undefined;
			gone?: undefined;
	  }
	| { gone: boolean; shape?: undefined; set?: undefined }
);

export interface DrawingHost {
	/** The drawing itself. Read again whenever it changes: these are reactive. */
	readonly name: string;
	readonly grid: boolean;
	readonly snap: boolean;
	/** Its shapes, in any order. */
	readonly shapes: Shape[];

	/** Saves changes: all of them or none. */
	write(edits: Edit[]): Promise<void>;
	setOption(option: 'grid' | 'snap', on: boolean): void;

	newId(): string;
	/** A sort key after one and before the other. Null is the start or the end. */
	keyBetween(before: string | null, after: string | null): string;

	/** How it is drawn in the app, in the theme's colors. `font` is the one around the editor. */
	paint(font: string): Paint;
	/**
	 * How it is drawn in a file: the colors written out, and the pictures in it as data. Calls
	 * `use` with it, and lets go of what it needed for it after.
	 */
	filePaint<T>(shapes: Shape[], use: (paint: Paint, background: string) => T): Promise<T>;
	/** The names of the fonts words can be in. */
	readonly fonts: readonly { id: Font; name: string }[];
	/** A theme color, as CSS. */
	color(token: string): string;

	/** Asks for a picture to put in; null when none was chosen. Shown over the editor. */
	choosePicture(): Promise<string | null>;
	/** Where a picture is, to see its size. */
	pictureUrl(id: string): string;
	/** Puts picture files with the drawing, and gives their IDs. It says so itself when it can't. */
	addPictures(files: File[]): Promise<string[] | null>;

	/** Takes words that were being typed in a shape which someone else deleted. */
	lost(words: string): void;

	/** Gives a file to the person. */
	saveFile(name: string, blob: Blob): void;

	/** Says something to a screen reader. */
	announce(words: string): void;
	/** Says that something could not be done. */
	fail(words: string): void;
	/**
	 * Words are being typed: `save` puts them in the shape, and is called if the app closes
	 * before they are done. Returns what ends that.
	 */
	typing(save: () => void): () => void;
}
