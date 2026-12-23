// The person is going from this device: the page has gone from the screen, so what
// was open in it is saved and nothing more can be written (signout.ts). The root
// layout shows this in its place until another page has come.
export const leaving = $state({ on: false });
