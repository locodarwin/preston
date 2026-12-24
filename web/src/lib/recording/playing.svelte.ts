// What the players of a page share: how fast they go, and that one plays at a time.
class Player {
	speed = $state(1);
	#now: HTMLAudioElement | null = null;

	/** Has any other stop. */
	begin(audio: HTMLAudioElement) {
		if (this.#now !== audio) this.#now?.pause();
		this.#now = audio;
	}
	over(audio: HTMLAudioElement) {
		audio.pause();
		if (this.#now === audio) this.#now = null;
	}
}

export const player = new Player();
