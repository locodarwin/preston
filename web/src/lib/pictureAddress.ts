// The addresses the app makes for files it holds itself, to show them as pictures or save
// them. A blob: address is one of the app's own: what is opened at it is a page of this
// Preston, held only to the app's rules, and it may ask for whatever the person may see.
// That is well for a photo. An SVG, or whatever else might be read as a page, gets a data:
// address, which has no origin and which no page can open in a tab.

/** An address to show a picture at. Give it back with letGoOf. */
export async function pictureAddress(picture: Blob): Promise<string> {
	// A photo's kind is one word: not svg+xml, nor anything else of XML, nor none at all.
	if (/^image\/(?!svg|xml)[a-z0-9.-]+$/i.test(picture.type)) return URL.createObjectURL(picture);
	return new Promise((done, failed) => {
		const reader = new FileReader();
		reader.onload = () => done(reader.result as string);
		reader.onerror = () => failed(reader.error);
		reader.readAsDataURL(picture);
	});
}

/** Forgets an address of pictureAddress's: the browser keeps a blob: one until then. */
export function letGoOf(address: string | null | undefined) {
	if (address?.startsWith('blob:')) URL.revokeObjectURL(address);
}

/** Saves a file of the app's own making, or one it holds, as a download. */
export function saveBlob(file: Blob, name: string) {
	// As bytes, which nothing opens as a page, whatever is done with the address.
	const url = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
