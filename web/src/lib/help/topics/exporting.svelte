<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="making" tabindex="-1">Exporting a book</h2>
<p>
	Choose Export in a writing project's menu, pick a format and choose the button at the end. The
	file is made on your device and goes to your downloads. If something could not go in, a list says
	what before you download it.
</p>
<p>
	Export in a section's menu starts with only that section chosen. In the dialog, Include switches
	between the whole book and chosen sections.
</p>
<Tip>Preston remembers your choices for each project on this device.</Tip>

<h2 id="formats" tabindex="-1">Which format to choose</h2>
<ul>
	<li>EPUB is for e-readers and stores. It is the one format with a preview.</li>
	<li>Word is for editors and agents who work in a word processor.</li>
	<li>
		Standard manuscript is a double-spaced Word file for submissions, with your name and contact
		details, the title in the page header and a word count.
	</li>
	<li>Markdown is one file, or a folder with a file for each section.</li>
	<li>HTML is a single web page.</li>
	<li>Plain text is the words only.</li>
	<li>
		Preston book file is the whole manuscript with its pictures and files, to keep or to open in
		Preston.
	</li>
</ul>

<h2 id="options" tabindex="-1">What goes in the file</h2>
<p>
	Front and back matter are included, except in a standard manuscript, where you turn them on.
	Sections with Included in exports cleared are left out of every format but the Preston book file.
	See <HelpLink topic="contents" section="exports">Leaving a section out</HelpLink>.
</p>
<p>
	More options has chapter numbers, titles, the title page, the table of contents, what goes between
	scenes, and for some formats the paragraphs and the paper. Each format shows only the options it
	uses.
</p>

<h2 id="keeping" tabindex="-1">A copy to keep</h2>
<p>
	A Preston book file holds the manuscript exactly as it is, and importing it makes a new writing
	project. It is a zip of Markdown files, so it can be read without Preston. The compendium, notes,
	the trash and page history are not in it.
</p>
<p>
	To put every project in one file, archived ones too, open Search and choose Export the library.
</p>
