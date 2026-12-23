// Gives the person a file made on this device. The desktop app takes a
// download as a browser does: it puts it in the downloads folder and says so
// (desktop/src-tauri/src/main.rs, on_download).

/** How long the file is held for the browser to take, in milliseconds. A large one is slow to write. */
const HOLD = 60_000;

export function download(
	file: { name: string } & ({ mime: string; bytes: Uint8Array } | { file: Blob })
): void {
	const url = URL.createObjectURL(
		'file' in file
			? file.file
			: new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.mime })
	);
	const link = document.createElement('a');
	link.href = url;
	link.download = file.name;
	// Firefox follows only a link that is in the page.
	link.hidden = true;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), HOLD);
}

/** Lets go of a file on disk once the browser has had time to take it. */
export const later = (drop: () => unknown) => void setTimeout(drop, HOLD);
