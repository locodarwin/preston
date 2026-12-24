/** Whether this browser can hold passkeys and security keys. Apart from passkeys.ts, which brings a package with it. */
export const browserSupportsPasskeys = () => typeof globalThis.PublicKeyCredential === 'function';
