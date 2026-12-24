/** Whether this browser can hold passkeys and security keys. Apart from passkeys.ts, which brings its library. */
export const browserSupportsPasskeys = () => typeof globalThis.PublicKeyCredential === 'function';
