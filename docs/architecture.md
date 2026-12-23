# Architecture

Preston is one Go program with the web app inside it. The web app keeps a copy of everything a person can see on their device, so writing works offline and syncs later. The desktop app is the same program in a window, with a database of its own or connected to a server.

## Names

| In the app | In the code |
| --- | --- |
| Library | `library`: what people belong to, and what invitations and roles are for |
| Series | `series`: an optional group of projects in a library |
| Project | `project`: one piece of work, with a type chosen when it is made |
| Part, chapter, scene, front and back matter | `section`: one tree in each project |
| Project compendium, series compendium, notes | `space`: a tree of pages that one project or one series has, of the kind `bible` or `notes` |
| Page | `page`: free-form text in a space, with pages under it |
| Another book uses this compendium | `space_link` |
| Template (Character, Place) | `page_template`: what a new page can start from |
| Field on a page (Born, Home) | `page_field` |
| Quick note | `jot`: private to whoever wrote it |
| Dictionary | `dictionary_word`: a word the spell checker accepts |

## Synced rows

Every synced row is described in `server/internal/syncer/entities.go`, in the migrations, and in `web/src/lib/sync/entities.ts`. The three must agree. Changing them is what a new feature starts with.

A migration that has been in a build never changes: a database that ran it doesn't run it again. Every change after that is a new migration, for SQLite and for Postgres. `internal/db/released_test.go` holds the released ones to what they said, and opens a database of each earlier build to see that every row of it is kept.

`project`: `name`, `subtitle`, `author_name`, `type`, `status`, `language`, `description`, `color`, `series_id` (may be null), `series_number` (text, so "2.5" works), `sort_key`, `archived_at`, `owner_id`, `private`, `deleted_at`. The server alone sets `owner_id` and `private` (`syncer/ownership.go`).

- `type` is one of `novel`, `novella`, `short_story`, `collection`, `memoir`, `nonfiction`, `essay`, `poetry`, `screenplay`, `stage_play`, `comic`, `other`. It is required.
- `status` is one of `idea`, `planning`, `drafting`, `revising`, `finished`, `published`. The default is `drafting`.

`series`: `name`, `description`, `sort_key`, `deleted_at`. Guests never receive series rows, so a project a guest can see may name a series they do not have. The app shows it without one.

`section`: `project_id` (fixed when made), `parent_id`, `kind` (`part`, `chapter`, `scene`, `matter`), `role`, `title`, `synopsis`, `body`, `numbered`, `included`, `sort_key`, `deleted_at`. `body` is Markdown the server writes from the live document. Sections nest up to six deep.

`section_update`: `section_id`, `data`, `deleted_at`. One Yjs update to a section's body, as `page_update` is for a page.

`space`: `kind` (`bible` or `notes`), `project_id` or `series_id` (exactly one), `name`, `moved_to_id`, `deleted_at`. All but the last three are fixed when it is made.

`page`: `space_id`, `parent_id`, `template_id`, `title`, `body`, `aliases`, `recognized` (null goes by its template), `picture_id` (one of the page's own files), `sort_key`, `deleted_at`, `locked_by`, `locked_at`.

`page_field`: `page_id`, `field_id` (the template's field, or null for one of the page's own), `name`, `kind`, `value`, `sort_key`, `deleted_at`. Each is a row, so two people filling in different ones both keep their words. A field has its name and kind itself: changing a template changes no page.

`page_template`: `name`, `color`, `recognized`, `fields`, `body`, `sort_key`, `deleted_at`. A library gets the built-in ones (`server/internal/pagetemplates`) in the transaction that makes it, and never again.

`space_link`: `space_id`, `project_id` or `series_id`, `deleted_at`. It says where the app shows a bible. It never decides who sees one.

`jot`: `body`, `project_id`, `created_by`, `sort_key`, `deleted_at`.

`draft`: `project_id`, `name`, `note`, `created_by`, `made_at`, `words`, `sections`, `book` (title, subtitle and author as they were), `automatic`, `deleted_at`. The server makes the row, and only `name`, `note` and `deleted_at` change. What is in a draft does not sync: see [Drafts](#drafts).

`dictionary_word`: `word`, `ignored`, `user_id`, `project_id` or `series_id` (exactly one), `deleted_at`. All but `ignored` and `deleted_at` are fixed.

Comments, drawings and files on a page, the folders and files of a project, and library themes keep the shapes they have.

## Who sees a row

Each row has a scope, read from the row or from the one it hangs off (`syncer/scope.go`), and every change is logged under it.

| Scope | Rows | Seen by |
| --- | --- | --- |
| A part of a project | see the next table | whoever's role in the project has that part |
| The library | series, their spaces, pages and words; templates; space links | members |
| One person | jots, their own words | that person, and no owner or admin |
| Everyone | library themes | members and guests |

A project's rows are in parts, and a role is what someone may do with each part. Both are tables in `authz/book.go`, and nothing else decides it:

| Part | Rows | Owner, co-author | Editor | Commenter | Reader |
| --- | --- | --- | --- | --- | --- |
| Text | the project, its sections, the pictures in their text | all | change the words | read | read |
| Talk | who is in a section now | all | see | see | |
| Desk | history, drafts | all | read | | |
| Bible | the bible and its pages, the project's words | all | read, comment | | |
| Notes | the notes, and the other files | all | | | |
| Series | its series, and which bibles it uses | all | read | | |

- **Series** is for the library's members, whatever a guest's role in the project.
- **The owner** is whoever made the project, until they hand it over. Only the owner, and in a project that is not private the library's owners and admins, may delete it, invite people to it, change their roles, and delete its drafts.
- **In a project that is not private,** the library's members are co-authors, and its owners and admins have the owner's role. A guest has the role they were given.
- **In a private one,** everyone but the owner has the role they were given, or none. That goes for the library's owners and admins too. They see how many private books there are and how much room those take, and nothing else.
- **When a private project's owner leaves the library,** it goes to a co-author who is a member, and the owner gets a copy in their personal library. Without such a co-author it moves there itself. A project that is not private goes to the library's first owner.

A row someone may not see answers as a row that does not exist does, in the same words: a hidden project's, someone else's jot or word. `httpapi/hidden_test.go` asks every endpoint about each. When what someone may see changes, their devices load the library again. A push from before that is refused whole, and the device sends it again once it has loaded.

## IDs worked out

Two devices that are offline may make the same row: a project's bible, a word, a template's field on a page. The ID of such a row is a hash of what it stands for (`syncer/workedids.go`), so they make one. The server refuses any other ID for it, and refuses an ID of that shape (a version 8 UUID) for anything else. `shared/id-vectors.json` holds the cases both sides are tested against.

## Moving pages

- A page under another is always in its parent's space. Moving a page takes everything under it along, in one transaction on the server. A device sends `space_id` and `parent_id` together.
- A space never changes owner. When a story bible becomes the series bible, the app makes the series' space if there is none and sets `moved_to_id` on the project's. The server moves every page, those in the trash too, and carries the links to it over. Pages that arrive for the old space later follow.
- `moved_to_id` is cleared when the project leaves the series. The pages stay with the series, and the server links the project to the bible its own became part of, so its writer still has them. The link is an ordinary `space_link` that can be taken off. While a project is in a series the app shows its own bible and then the series' once, link or not. A page put in its own by name after the move clears `moved_to_id` first, so the book starts a new one. In these notes, as in the code, a bible is what the app calls a compendium.
- While the space named by `moved_to_id` is in the trash, pages sent for the old one stay in it. They follow when the other is restored.

## Writing whose place is gone

What a device sends is not refused because of what others did meanwhile (`syncer/place.go`, `syncer/landing.go`). A new section, page or folder whose parent is gone or too deep goes under the nearest one above it with room, or to the top. A move that can no longer be made leaves the row where it was, and what else was written with it is kept. A page for a purged bible has the bible made again. If the project or series is gone too, it goes to the notes of a project named "Recovered pages". A reference to something gone is cleared. A word for a list that is gone goes to the person's own list, and the op is answered with the code `placed_elsewhere`. The REST API refuses all of these instead.

## Taking turns

Every write to a library locks the library's row first, so on Postgres the writes to one library run one after another, as they do on SQLite. Whatever a write reads stays true until it commits, and two writes never wait on each other. New code that writes synced rows goes through `inLibrary`. Its function may run more than once, so it starts over whatever it sets outside itself.

## Trash

What was deleted stays 30 days. Some of it stays longer (`heldInTrash` in `syncer/trash.go`), and the trash lists it until it goes:

- A section, page or folder stays while anything under it is live, or was deleted less than 30 days ago. A page also stays for 30 days after a field on it was written.
- A project, series or space stays for 30 days after the last write to anything in it.
- A series and its bible and notes stay while a book of the series is live, if they have any pages. A bible with pages stays while another live project or series is linked to it, and so does the project or series it belongs to. A book, a link and what it is from count until 30 days after they were deleted.
- A picture of a project's text stays, with its file, while a draft of that project shows it. Whoever may read the draft can see it there. A draft that names any other file, a private one of the notes or one of another project, neither shows it nor keeps it (`showDrawn` in `syncer/drafts.go`).

When a purge clears a reference in a row that remains (a project's series, a page's template), that is logged as a change, so every device hears of it. So is the end of a link to a bible that went.

## Live documents

Each section and each page is its own Yjs document. The whole book is shown in one editor, with every scene bound to its own document. The server merges updates in Go and writes the result as Markdown beside them. A document's rows are read in the order of their IDs or of when they came, which need not be the order they were written in. `shared/row-vectors.json` holds the app and the server to the same text whatever the order. The server merges a document's rows into one only if that one says all that they do.

## History and drafts

`web/src/lib/components/history` compares two texts of a scene (`compare.ts`): paragraphs first, then words within a pair of paragraphs. What is put back goes through the manuscript (`replaceBlocks` in `web/src/lib/manuscript/manuscript.ts`), which writes only the paragraphs that differ. The others keep their place in the scene's document, so what a co-author types in them meanwhile stays, and undo has the restore as one step. It is saved apart from the typing before it, as an edit marked `restore`, and the server ends the typing's version for it: what the restore replaced is in the scene's history, even when it was typed a minute earlier. A text is only put back when all of its words were read from its Markdown (`readsWhole` in `read.ts`). Otherwise nothing is written, and the person is told. In the history the undo keys take back only the last thing done from it (`BookHistory.undo`), a restore or a draft put in the trash, and a restore waits for nothing without checking afterward that the same scene is still open: the text may be out of sight behind it. A version is drawn by `draw.ts`, which loads no picture from elsewhere and makes no link that can be followed: its text may have come from an import.

Two whole books are compared section by section, with the words of each counted in slices of a few milliseconds. Only the section that is opened is drawn word by word.

## Drafts

A draft is the whole book as it was at one moment. Its sections are in `draft_sections`, and its texts and their synopses in `draft_texts`, each kept once for a project however many drafts have it, by its SHA-256. Nothing updates either table. They go when the last draft that has them does.

**Making one.** A device freezes what it has, offline or not (`web/src/lib/drafts`), and keeps it until the server has it. It sends the draft after the edits that were made before it: first the list of sections with their hashes, then the texts the server says it lacks, then the list again. The draft appears with the last step, whole. A draft sent twice under one ID is one draft. A text that no draft came for goes after a day. The server only finds texts of the same project, so a hash tells nothing about another. It counts the words itself, and `shared/word-vectors.json` holds the two counts together. Through the API a draft can also be made without a list: the server then freezes the book as it has it. A server older than drafts answers that there is no such endpoint. The device asks it for the project then, and while the project is there the draft waits.

**Restoring one.** The server puts the whole book back in one transaction (`syncer/draftrestore.go`). It first makes a draft of the book as it is, marked `automatic`. That draft also holds the sections in the trash that the restore brings back, marked `trashed`, since their text and synopsis are replaced too. Each section gets the place, details and text it has in the draft. Sections the draft lacks go to the trash, all with one time. The title, subtitle and author stay as they are. Undo is a restore of the automatic draft, which puts the `trashed` ones back in the trash as they were there.

- A text is changed as any edit made through the API is: only the blocks that differ are replaced in the live document. Typing that comes later, from a device that was offline, merges into what is there. Words in a paragraph the restore replaced go to Recovered text on the device they were typed on. Typing in a section that went to the trash stays in it there.
- A section that is gone for good is made again under the same ID. A device may still hold its old document, so everyone in the book loads the library again.
- An ID that is another book's now is left alone, and the section gets a new one.
- A device sends what it has before it asks for a restore, and names the automatic draft's ID. Asked again after a lost answer, the restore is not done twice. The device forgets the ID once that draft arrives or the book changes, so that a later restore is a new one.
- When the last automatic draft is the same person's and the book is just as it has it, no other is made, and the restore answers with that one. The ID that was asked for is noted on it (`asked`).
- Files stay as they are. A restore takes no picture out of the trash and makes no file part of the text.
- A document that is full is merged and the restore made again, for each one it meets.
- What a restore writes counts against a budget of its own, 32 MB an hour for each person. One that is larger is let through, and the next waits until it is made up for.

Restoring one scene is an edit on the device (`drafts/restore.ts`), marked `restore` like one from the scene's history.

**Moving and leaving.** Drafts go with their project when it changes library. The copy that an owner who leaves gets has copies of them, with the IDs of the copy. They are in the server's backups with everything else. They are not in a book file.

## Files in and out

`web/src/lib/book/types.ts` is the shape a book has outside the database. Exports read it and imports make it, inside the app, so both work offline.

## Starting

The build gathers what the app starts with into a few files (`web/scripts/startup-chunks.mjs`) and has `index.html` ask for them at once (`web/scripts/first-paint.mjs`). What only some people open loads when it is asked for. `web/scripts/size-budget.mjs` holds each page to 200 KB in 30 files.

A server that is updated no longer has the files of the build before. An app left open says that a new version is ready. Going to another page, or to a tab of a project (`web/src/lib/pagePart.ts`), starts it again there in the new build.

## Limits

The numbers are for a 200,000 word book: 50 ms for a key press on a slow machine, 1.5 seconds to open the book, half a second to replace a name everywhere. The server stays under 100 MB while idle.

Pages go 64 deep. A page has at most 200 fields and 50 other names. A library has at most 200 templates. A project has at most 200 drafts, not counting automatic ones and those in the trash. A draft has at most 5,000 sections and 50 MB of text, but for the one that a restore makes, so that a book of any size can be restored.
