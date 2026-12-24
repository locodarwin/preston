<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
</script>

<h2 id="pin" tabindex="-1">Locking Preston with a PIN</h2>
<p>
	On a phone or a computer that others use too, a PIN can cover Preston when you leave it. In
	Settings, Security, under Lock on this device, choose Set a PIN and give 4 to 12 digits twice. It
	is off until you do, and it is for that device and browser only.
</p>
<p>
	Say after how many minutes without use it locks: any whole number. Or uncheck Lock by itself when
	unused, and it locks only when you ask. To do that, choose Lock Preston in the sidebar or in the
	command palette, or Lock now in Settings, Security. All windows of Preston in that browser lock
	and unlock together.
</p>
<p>
	What you were writing stays as it was behind the lock, and is saved and sent as always. After five
	wrong PINs in a row, each further one has to wait half a minute.
</p>

<h2 id="hides" tabindex="-1">What it does not do</h2>
<p>
	The lock hides Preston. It doesn't encrypt anything. Your notes are still on the device, and
	someone who knows their way around a browser can get past it. Against that, use the device's own
	screen lock, a separate account on the computer, or sign out.
</p>

<h2 id="fingerprint" tabindex="-1">Fingerprint or face</h2>
<p>
	Once there is a PIN, Unlock with this device's fingerprint, face or screen lock too is offered
	where the browser allows it. That needs a device that has one, and an address that starts with
	https://. At a plain http:// address, or one that is only numbers, there is just the PIN. The
	device may list it as a passkey called Preston lock. It can't sign you in.
</p>

<h2 id="forgotten" tabindex="-1">If you forget the PIN</h2>
<p>
	Choose Forgot your PIN? on the lock, then Sign out, and
	<HelpLink topic="signing-in">sign in</HelpLink> again. That takes the PIN away. Changes that were not
	sent yet wait on the device, and are sent once you have signed in as the same person. Signing out needs
	a connection.
</p>
<p>
	In the desktop app, a place kept on this computer has no sign-in to fall back on, so it can't be
	locked this way.
</p>
