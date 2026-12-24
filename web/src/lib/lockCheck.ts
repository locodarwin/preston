// Opening the lock with the device's own fingerprint, face or screen lock. The browser asks
// for it by a key made on the device, which no server hears of: it signs nobody in. Browsers
// have this on https and localhost only.

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const random = () => crypto.getRandomValues(new Uint8Array(32));

/** Whether this browser, at this address, has a check of its own to offer. */
export async function canCheck(): Promise<boolean> {
	if (!isSecureContext || typeof PublicKeyCredential !== 'function') return false;
	// An address by number can have no such key.
	if (/^[\d.]+$|:/.test(location.hostname)) return false;
	return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
}

/** Makes the key, which the device asks its owner for. Null when they said no. */
export async function makeKey(): Promise<string | null> {
	const made = (await navigator.credentials
		.create({
			publicKey: {
				rp: { name: 'Preston' },
				user: { id: random(), name: 'Preston lock', displayName: 'Preston lock' },
				challenge: random(),
				pubKeyCredParams: [
					{ type: 'public-key', alg: -7 },
					{ type: 'public-key', alg: -257 }
				],
				authenticatorSelection: {
					authenticatorAttachment: 'platform',
					residentKey: 'discouraged',
					userVerification: 'required'
				}
			}
		})
		.catch(() => null)) as PublicKeyCredential | null;
	return made && btoa(String.fromCharCode(...new Uint8Array(made.rawId)));
}

/** Has the device check that it is its owner. */
export async function check(key: string): Promise<boolean> {
	const said = (await navigator.credentials
		.get({
			publicKey: {
				challenge: random(),
				allowCredentials: [{ type: 'public-key', id: bytes(key), transports: ['internal'] }],
				userVerification: 'required'
			}
		})
		.catch(() => null)) as PublicKeyCredential | null;
	if (!said) return false;
	const flags = new Uint8Array((said.response as AuthenticatorAssertionResponse).authenticatorData);
	// The bit that says that the owner was checked, and not only there.
	return (flags[32] & 4) !== 0;
}
