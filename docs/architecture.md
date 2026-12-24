# Architecture

Preston is one Go program with the web app inside it. The web app keeps a copy of everything a person can see on their device, so writing works offline and syncs later. The desktop app is the same program in a window, with a database of its own or connected to a server.

## Names

| In the app                     | In the code                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| Notebook                       | `notebook`: what people belong to, and what invitations and roles are for            |
| My Notebook                    | a `notebook` with `is_personal`: one for each person, never shared                   |
| Subnotebook                    | `subnotebook`: what notes and files are filed in                                     |
| Note                           | `note`: a live document with notes under it                                          |
| Unfiled                        | the notes whose `subnotebook_id` is null: each person has their own in each notebook |
| Quick note                     | nothing of its own: it makes an ordinary note, at the first letter                   |
| Template (Meeting, Recipe)     | `note_template`: what a new note can start from                                      |
| Field on a note (Date, Serves) | `note_field`                                                                         |
| Dictionary                     | `dictionary_word`: a word the spell checker accepts                                  |
| Saved search                   | `saved_search`: words and filters to search by, under a name                         |
| Favorite                       | `favorite`: a note or a subnotebook that someone keeps at hand                       |

## Synced rows

Every synced row is described in `server/internal/syncer/entities.go`, in the migrations, and in `web/src/lib/sync/entities.ts`. The three must agree. Changing them is what a new feature starts with. The REST endpoints for rows are written from `entities.go` (`make generate`).

A migration that has been in a build never changes: a database that ran it doesn't run it again. Every change after that is a new migration, for SQLite and for Postgres. `internal/db/released_test.go` holds the released ones to what they said, and opens a database of each earlier build to see that every row of it is kept.

`subnotebook`: `name`, `description`, `color`, `icon`, `language` (for the spell checker), `sort_by`, `sort_key`, `archived_at`, `owner_id`, `private`, `deleted_at`. The server alone sets `owner_id` and `private` (`syncer/ownership.go`).

`note`: `subnotebook_id`, `unfiled_by`, `parent_id`, `created_by`, `template_id`, `title`, `body`, `aliases`, `tags`, `icon`, `picture_id` (one of the note's own files), `sort_key`, `deleted_at`, `pinned_at`, `archived_at`, `locked_by`, `locked_at`, `changed_by`. `body` is Markdown the server writes from the live document.

- `subnotebook_id` and `unfiled_by` say where the note is. Exactly one of them is set, and the database holds them to it. `unfiled_by` is whose Unfiled it is in.
- A note with a `parent_id` is always in the same place as that note.
- `created_by` never changes, whoever the note goes to.

`note_update`: `note_id`, `data`, `deleted_at`. One Yjs update to a note's body.

`note_field`: `note_id`, `field_id` (the template's field, or null for one of the note's own), `name`, `kind`, `value`, `sort_key`, `deleted_at`. Each is a row, so two people filling in different ones both keep their words. A field has its name and kind itself: changing a template changes no note.

`note_template`: `name`, `color`, `fields`, `body`, `tags`, `sort_key`, `deleted_at`. A notebook gets the built-in ones (`server/internal/notetemplates`) in the transaction that makes it, and never again.

`dictionary_word`: `word`, `ignored`, `user_id`, `subnotebook_id`, `deleted_at`. It has one of the two IDs, or neither for a word of the notebook's own list. All but `ignored` and `deleted_at` are fixed.

`saved_search`: `user_id`, `name`, `query`, `filters`, `sort_key`, `deleted_at`.

`note_thread`, `note_comment`, `note_attachment`, `note_drawing`, `drawing_shape` and `note_file` (a file in Files that a note links to) each name their note in `note_id`. `folder`, `file` and `file_version` are Files: a subnotebook's, or the notebook's own with `subnotebook_id` null. `notebook_theme` is a theme the notebook offers.

Every row that hangs off a note names it in `note_id`, also where it hangs off something else on it, as a shape does off a drawing. That is what lets a note come and go whole.

## The name of a note without a title

`title` stays empty until someone types one. What the note is called meanwhile is worked out from the first line of its text that has words in it (`server/internal/notename`, `web/src/lib/noteName.ts`). It reads as the text does: no Markdown marks, a link as its words, no pictures, no code blocks. It is 80 characters at most and ends at a word. A note with no words is shown as "Untitled note".

The name is never stored and never synced, so it cannot be out of date or merge badly. `shared/name-vectors.json` holds the server and the app to the same answers. The tree, search, links, notifications, history, the trash and the API (`name` on a note, read only) all use it.

## Who sees a row

Each row has a scope, read from the row or from the one it hangs off (`syncer/scope.go`), and every change is logged under it.

| Scope         | Rows                                                            | Seen by                            |
| ------------- | --------------------------------------------------------------- | ---------------------------------- |
| A subnotebook | it, its notes and what is on them, its files, its words         | whoever has a role in it           |
| One person    | the notes in their Unfiled and what is on them, their own words | that person, and no owner or admin |
| The notebook  | templates, the notebook's words and its own files               | members, not guests                |
| Everyone      | notebook themes                                                 | members and guests                 |

The scope of a note is its subnotebook, or the person in `unfiled_by`. Everything on a note has the note's scope and none of its own.

What a role in a subnotebook may do is one table in `authz/subnotebook.go`, and nothing else decides it:

|                                                                                                                    | Owner | Editor | Commenter | Reader |
| ------------------------------------------------------------------------------------------------------------------ | ----- | ------ | --------- | ------ |
| Read notes, comments and files                                                                                     | yes   | yes    | yes       | yes    |
| Comment                                                                                                            | yes   | yes    | yes       |        |
| Change, move and delete notes and files, change the subnotebook's name and look, archive it                        | yes   | yes    |           |        |
| Read the history of notes and of the subnotebook                                                                   | yes   | yes    |           |        |
| Delete it, invite people, change their roles, delete others' comments, release a file, move it to another notebook | yes   |        |           |        |

- **The owner** is whoever made the subnotebook, until they hand it over.
- **In a subnotebook that is not private,** the notebook's members are editors, and its owners and admins have the owner's role. A guest has the role they were given.
- **In a private one,** everyone but the owner has the role they were given, or none. That goes for the notebook's owners and admins too. They see how many private subnotebooks there are and how much room those take, and nothing else.
- **Commenters and readers** know of the owner, editors and commenters in it, whose names are on comments, but not of its readers.
- **When a private subnotebook's owner leaves the notebook,** it goes to the editor who is a member and has been in it the longest, and the owner gets a copy in their own My Notebook. Without such an editor it moves there itself. One that is not private goes to the notebook's first owner.

A row someone may not see answers as a row that does not exist does, in the same words: a hidden subnotebook's, or a note in someone else's Unfiled. `httpapi/hidden_test.go` asks every endpoint about each.

There are two ways a device hears that what it may see has changed. When a person's role changes, a subnotebook is made private, or it moves to another notebook, the devices of whoever it is about load the notebook again. A push from before that is refused whole, and the device sends it again once it has loaded. When a note moves, only that note comes or goes. See [Moving notes](#moving-notes).

## Unfiled

Each person has an Unfiled in each notebook they are in, guests too, whatever their role in its subnotebooks. It is not a row: it is the notes with their ID in `unfiled_by`. So there is nothing to make, nothing that two devices could make twice, and nothing that tells others it is there.

- Nobody else is told that a note in it exists. No list, count, name of a person, notification, error or presence message of anyone else's says so. Whoever runs the server can read its database, as they can everything in it.
- A comment there can mention people, but nobody is notified. Nor are they when the note is filed later.
- What is shared of a person's work elsewhere (who was in a subnotebook, who has left the notebook) leaves out what they did in an Unfiled.
- It is shown newest first, by when each note was made. Notes under a note are in `sort_key` order, as everywhere.

**My Notebook** refuses invitations, guests, people on its subnotebooks and private subnotebooks, on the server, whatever is asked (the code `personal_notebook`). To share one of its subnotebooks, its owner moves it to another notebook.

## IDs worked out

Two devices that are offline may make the same row: a word, a template's field on a note, a link to a file. The ID of such a row is a hash of what it stands for (`syncer/workedids.go`), so they make one. The server refuses any other ID for it, and refuses an ID of that shape (a version 8 UUID) for anything else. `shared/id-vectors.json` holds the cases both sides are tested against.

What each of the two says of the new row is only how it starts: an empty field, with the name the template gives it. The app sends that under a clock older than any edit's (`startOf` in `sync/hlc.ts`), and an ordinary edit beside it that says the row is there. So whatever a person wrote in the row, on either device, stays, whichever of the two is heard of first. The server treats the making of a template's field by an older app the same way (`startsField` in `syncer/notes.go`). When a note goes by another template, the empty fields of the last one are taken off with `ifBlank`: one that someone filled in elsewhere stays, and comes back when its words arrive later.

## Moving notes

Moving a note is setting `subnotebook_id`, `unfiled_by` and `parent_id`. A move takes every note under it along, at any depth and those in the trash too, and everything on each. A move within what a person sees is an ordinary change. One between a subnotebook and an Unfiled, or between two subnotebooks, can also change who sees the note, and that is the part of Preston most able to lose words or show them to the wrong person. Four rules keep it safe:

1. **The server decides where a note is**, in one transaction for the note and all under it. A device never has to be believed.
2. **Where a note is decides who sees it, and nothing else does.** Its history, comments, pictures and live document have no scope of their own that could be left behind.
3. **What a device is sent is checked against where the note is now**, after it was read, not only against where it was when the change was logged.
4. **A device never drops words it has not sent.** They go to Recovered text.

### Rights

- To take a note out of a subnotebook you need what deleting it there needs: to be an editor. The people left behind lose it, so the app asks first when a note goes from a shared subnotebook to your Unfiled.
- To put it in a subnotebook you need to be an editor there.
- The only Unfiled a note can be put in is your own. `unfiled_by` naming anyone else is refused.
- A locked note does not move, and neither does one with a locked note under it.

### What the device sends

The app sends a move as ordinary changes, all in one undo step: for each note picked, `subnotebook_id`, `unfiled_by`, `parent_id` and `sort_key` together, and for each note under it the first two. A note picked together with one it is under goes along with that one. Several notes moved at once are several such changes, so one that cannot move does not hold back the rest, and the app says which stayed. Undo sends them back.

The server doesn't rely on the device knowing every note under one: it takes along what it has itself, with the clock of the move. It works out `unfiled_by` from the other two and corrects a device that got it wrong.

A script moves notes with `POST /notebooks/{notebookId}/note-moves`, where all move or none does.

### What the change log says

Each entry of the change log has a scope, and for a note and what is on it the note's ID. When a note goes from one scope to another, three entries are written for it, in this order:

1. a **marker** under the scope it left,
2. a marker under the scope it came to,
3. the change itself, under the scope it came to.

A marker names the note and the other scope, and is only for the server to read. What was logged before the move stays under the old scope, and what is written afterward goes under the new one.

### How a device hears of it

When a device pulls, the server reads the log after the device's last change number, and then, after that, where each note named in it is now.

- **A change to a note the person does not see now** is left out, though its scope is one they see.
- **A marker, when the person sees both scopes:** nothing. The change itself says it all.
- **A marker, when they see the note now but not both scopes:** the note has come into sight. The server sends it whole: the note first, then every row on it, deleted ones too, as ordinary changes. The device needs no code for it, and it doesn't matter what it had before. After reading the rows the server looks again at where the note is, and if it has gone meanwhile it says that instead.
- **A marker, when they do not see it now:** the note is out of sight. The device gets one entry, with the note's ID and `gone`, and nothing on where it went, or whether it was moved or deleted for good.

A note sent whole is not sent again in the same answer. An answer is about 4 MB at most, and more when a single note is larger: it ends after the entry it reached and the device asks for the rest. Both sides of a move are told at once that there is something to pull, since both scopes are in the log. Nobody's device loads the notebook again for it.

### What a device does with `gone`

1. Changes to that note and what is on it that were not sent yet, and words typed in the open editor that were not written down yet, are put in Recovered text, which says that the note was moved to where the person can't see it, or deleted for good.
2. Those changes leave the outbox.
3. The note and every row with its `note_id` leave the device, with the pictures kept for it.
4. If the note was open, it closes.

All of that happens under the same lock as sending, so a change is either sent or recovered. A push that was on its way is refused by the server, and what it held goes to Recovered text by the same path as every refused change. A change that is in both is recovered once, by its ID.

### When a device can't write

What the server sent is taken in on the page first, and then written to IndexedDB in one transaction with the change number it goes to. If that write fails, for want of room or because the browser cut it off, the number stays where it was. The page has the rows already, though, or has let go of them, so the next answer alone would not make up for it. What is still to be written is therefore remembered (`#owed` in `sync/engine.svelte.ts`): rows, which are written as they are by then or taken out, and edits that are done with, which are not sent again. All of it goes with the next write, and the number moves only with that.

What someone writes goes into a queue on the page (`#queue`), in the order made, and from there into IndexedDB in one write. If that fails, it stays in the queue with all that comes after it, so nothing overtakes it, and is tried again: after half a second, then ever later, up to half a minute, and whenever there is more to write. The journal in localStorage has it for the next start. A window that is closed or killed loses nothing of that. The whole browser killed, or the power gone, can: Chromium keeps localStorage in memory, and puts it on the disk five seconds after the first write, then about once a minute, or as the last window of Preston closes. Until it is written or sent, the app counts it and says that it is not saved yet. With a connection it is sent from the queue, after all that waits in the outbox, and its rows are written once they can be.

When the server answers a pull with a fault of its own (5xx) or that it is too busy, it is asked again after a second, then ever later, up to a minute (`#notPulled`). The connection is there, so nothing else would bring the news until someone's next change.

When the journal has no room either, the edit is in the page and nowhere else. The journal remembers it there (`onPage`), so that signing out counts it, and tries to keep it again with each try to write. The person is told at once (`sync/noRoom.ts`): that their words go straight to the server, or, if that takes more than two seconds or there is no connection, that they are not being saved, and what to do. The sync dot says so as well, and the browser asks before the page closes. A comment being written (`sync/commentDrafts.ts`) and typing on its way into Recovered text (`keepTyping`) are kept in the page and told of in the same way. If the person is signed out meanwhile, the page shows all of it, to copy or save as a file, until they say they have it (`recovered/unkept.ts`, `LeftOnPage.svelte`). Before a sign-out the other windows are asked to save and send what they can, and what only they have is in the warning too (`otherWindows.ts`).

`web/e2e/troubleRandom.e2e.ts` has people write without a pause on devices where all of this happens at random, together with wrong clocks, two windows and no connection, and looks for every word at the end. `PRESTON_SEEDS=1-100` runs more of it than the suite does.

### Two windows on one device

Every window has the notes in memory for itself, as far as it has heard. IndexedDB and the outbox are shared. So an edit writes only the fields it changed into the stored row, and only where they are newer (`#putParts`), and what a window hears from the server goes into the stored rows field by field too (`#store`). If the stored copy goes further than what the window has heard, its change number stays, and a row that is not in it is not put back. If another window put an older copy there, the window asks again for what came after that one. If another deleted it, the changes alone would be part of a copy, so it is made again whole. A window that opens shows the stored rows with the edits of the outbox over them, as another one may have written a whole copy just after an edit.

In the journal each edit has a key of its own, `preston.journal/` and its ID. Windows are processes of their own, and hear of what another one put in localStorage a moment later. Of one list that all of them read, add to and write back, as versions before had it under `preston.journal`, they would undo what another just did. The time in each edit puts them in order (`at`), and never goes back, even if the device's clock does. What is still in the old list comes first, and is cleared one by one, as a window of that version may be open beside.

A window can close, or crash, with edits it has not sent. The windows that are left send them (`sync/left.ts`):

- As its page goes, a window with something unsent takes its name off its entries in the journal and says that it is closing (`journal.sayLeft`, which the others hear as a storage event). Within half a second one of them puts those entries in its own queue, shows them, and sends all that waits. A page the browser had only put away takes back the entries that are left when it is shown again.
- A window that crashed says nothing. Its edits in the outbox go when the oldest has waited eight seconds, longer than typing waits for a pause, so nobody's typing is sent letter by letter by another window.
- What is only in the journal belongs to the window named in it, which may be slow, frozen or on a full disk, and may still put a later edit in its place. It holds a lock with its name for as long as it has any, and another window waits for that lock. The browser frees it when the window crashes.
- On plain HTTP the browser has no locks. Nothing there tells a window that crashed from a slow one, so what only the journal has waits for the next window that opens. All the rest is the same.

Two windows may both take the same edit over, or send it, where there are no locks: it has the same ID, and the server takes it once. If nothing can be sent, that goes with the next try, as ever.

The windows share one clock too (`sync/deviceClock.ts`): each edit is later than all that any window made before it, and has the name of its window in it, so no two edits have the same clock. A refusal is known by the edit's ID.

One window sends what all of them wrote. So a window can be refused an edit that another one made. It keeps the words in Recovered text, puts the stored row right whether it had the edit or not, and notes in the same write that the edit was taken back (`takenBack`: which fields, and what the server has in them). Every window hears of that at once, and looks again before it pulls or sends and as it opens. It undoes the edit in what it holds, and an editor that had the refused words builds its text again. A window that did not have them is left alone, with whatever is being typed in it. The entries go after 90 days, when the note goes, and when the server takes the edit after all.

An editor goes and comes back as its note is built again after a refusal, or is locked and unlocked. Someone may be writing in it right then. `web/src/lib/docs/heldCursor.ts` keeps where the cursor was and hears the keys until the editor is back. After a refusal they are typed into the new one, by the same words. While a note is locked they do nothing, and are never taken for shortcuts. The cursor is let go of when the person clicks or moves the focus elsewhere.

### When a device's clock is wrong

The newest edit of a field stays, so the clock on an edit matters. A device can't know that its own is wrong, but every answer of the API has the server's time in it (`Preston-Time`). The device's clock is held against that and put right (`learn` in `sync/deviceClock.ts`), and the correction is kept for the next start, also one with no connection.

- **Sure or not.** An answer of the server makes the clock sure, until the app is opened again or the clock jumps (the time of day is held against how long the page has been open, which nobody can set). After that the server is asked for the time before anything is sent. Each edit made while the clock isn't sure says so, on the device only.
- **Written while it wasn't sure.** As such an edit is sent, its clock is moved by as much as the clock turned out to be wrong (`asSent`). All edits of that time move by the same, so they keep their order. The note's stored copy gets the clock that was sent, in every window. What was written while the clock was sure stays as it is dated, whatever the clock does later.
- **The clock is set back while the app is open.** Time goes on from where it was, so what is written next is still later than what was written before.
- **The clock is set ahead while the app is open.** That looks like a device that was asleep, so it is believed until the server says better. What is written once it has is dated by the right time, also in a field that was changed meanwhile.
- **An edit from the future.** The server takes nothing more than a minute ahead of it, or one device would win every conflict. It refuses the whole push with the code `clock_ahead` and none of its edits. The app has the time from that answer and sends them again. If that fails too, the edits wait on the device and the person is told to set the clock.
- **The server's own clock was ahead.** What was written then is dated in the future, and once the clock is put right every edit would lose to it. So an edit of a field dated more than 45 seconds ahead is taken, and gets a clock just after the one it replaces, which every device takes too. The end of that clock says when the edit was really made (`-at` and the time), and the edits after it are held against that, so an older one that arrives late still loses (`overAhead` in `syncer/hlc.go`). If that time is itself more than 45 seconds ahead, the clock was wrong twice, and any edit is taken. The answer to the push says which clock it got.

What the server says when it refuses an edit is shown to a person. A message that names a field, an ID or a format is for scripts, so `Result.ForApp` in `syncer/plain.go` puts it in plain words for the app and the log has the first one.

### Lists that two people change

A note's other names (`aliases`), its `tags`, and a template's `fields` and `tags` are each one field that holds a list. If the newest edit simply won, one of two people who each add a name while apart would lose theirs. So an edit of a list also says what the list was before it (`was` in the edit), and the server does to the list it has what the edit did to that (`syncer/lists.go`):

- What the edit put in is put in, and what it took out is taken out, also when the list has a newer clock.
- A template's fields are known by `id`. Of one that both changed, each part (its name, its choices) is changed by whoever changed it, and the choices are a list too. If one takes a field out and the other changes it, it stays, as changed: what someone wrote is not thrown away.
- Tags are the same whatever their capitals. If two people each put one on and write it otherwise, the one that is there stays.
- The order is the one the server has, unless the edit changed it. What is new goes to the end, or after what it was put after.
- If what comes of it is not what the edit said, it gets a newer clock than both, so every device takes it with its next pull, the one that sent the edit too.
- A list that would be too long is refused, and what was added goes to Recovered text.

An undo is such a change: from what the list was after the step to what it was before, so it takes out nothing that others put in since. A write through the API that has no `was` replaces the list.

### Words that two people write

The words of a note's title, a subnotebook's name and description, or a note's field with text (`words` in `syncer/entities.go`, `isWords` in `sync/entities.ts`) go together in the same way. An edit says what the field was before it, and the server puts what the edit did to that together with what others have done since, word by word (`syncer/words.go`, which does what `mergeWords.ts` does). So the words of both are kept, whoever's edit arrives first, and also after one of them has left the field.

- What either took out is out, and what either put in is in. Where both wrote in one place, what came first is first.
- In a title, a name or a field of one line, if both put other words in the place of the same ones, the newest edit is the whole value: "Blue Green boat" is nobody's title. Someone who is still in the field sees their words beside it until they leave, and if they type on, both are saved.
- A number, a date or a choice is one value, and so are words that together would be too long for the field: the newest stays.
- A save takes the place of the one before it only while that has not been sent and is not being written or sent just now, and is then a change to what that one was a change to (`goesFor` in `sync/outbox.ts`). One that was sent may be on the server though no answer came (`sent` in the outbox), so it goes again as it was, and the next is a change to it. After a try with no connection the server is asked for first, so that typing offline does not leave an edit with each try.
- A server that was put back from a backup may not have what an edit was a change to. The edits that wait are then the whole value (`wholeWords`).
- A field that is open shows what comes at once, with what was typed here in it (`components/notes/draft.svelte.ts`). What was saved here and is not in what came is on its way to the server, which puts the two together itself, so it is only shown, and the next save is a change to what is shown. Once the server has answered all that was made here (`settled` in `sync/engine.svelte.ts`), words that are still not there are saved again.

### Hard cases

**Filing while others are offline.** Their devices get the note whole on the next pull, however long after, up to the 30 days the log is kept. After that they load the notebook, with the note in it.

**Words typed meanwhile, on the note you file.** You see both places, so nothing leaves your devices. Your phone, offline, still thinks the note is in Unfiled. What it sends is an update to the note's document, which names the note and no place, so it lands in the document where the note is now.

**Words typed offline on a note that was moved out of your sight.** The server refuses them with `not_allowed`, in the same words as for a note that never existed. The device keeps them in Recovered text, whether the refusal or `gone` comes first.

**A drawing made or changed offline on such a note.** Recovered text has a picture of it, as an SVG file to save, and its words (`recovered/drawings.ts`). A drawing this person began is kept whole. Of someone else's it has the shapes that this person changed.

**An old change of place that arrives after a newer one.** Each field keeps its newest value by clock, so an older place is ignored. The words sent with it are kept.

**Two people move one note to two places, offline.** While both still see it, the newer move wins, on every device. If the first to arrive took the note out of the other's sight (to an Unfiled, or a subnotebook the other isn't in), the other's move is refused, even when it is newer: someone who cannot see a note cannot fetch it back. Their device then gets `gone`. Either way the note is in one place everywhere, and words are in the note or in Recovered text.

**A move to a place that is gone.** When the subnotebook or the note above was deleted, purged or hidden meanwhile, the note stays where it was. What else was written with it is kept.

**A new note for a place that is gone.** If the note it was to go under is gone, it goes to the top of its subnotebook. If the subnotebook is gone or hidden from its maker, or they may no longer write in it, the note goes to its maker's own Unfiled. The three are not told apart. It is never refused, so an offline day's notes all arrive. In a subnotebook that is only in the trash the note stays, and holds it there for 30 days more.

**A move that would make a loop or go too deep.** Two people put two notes under each other. The one that arrives second stays where it was.

**Notes in the trash.** Those under a note that moves go along and stay in the trash with the time they had. A note picked from the trash can be moved without restoring it. A purge doesn't start over because of a move.

**A purge.** When the log names a note that has been purged, the device gets `gone` for it, once, whatever the entry was. When a purge clears a reference in a row that stays (a note's template or picture, a folder's or file's folder), that is logged as a change.

**A device that loads the notebook during a move.** Loading reads the change number first, then who the person is there, then the rows, kind by kind, notes first. What is on a note is sent only when the note itself was sent, and after each batch is read, where its notes are is read again. So a note that comes or goes while it loads is left out rather than sent in part. The move has a later number than the one loading began with, so the next pull finds the marker and settles it.

**The end of the log.** Markers are kept as long as other changes are, 30 days. A device that is further behind loads the notebook, and sends what it held first in its outbox afterward, by the rules above. What it no longer finds in the notebook it lets go of the same way as `gone`.

**A merged document.** The server merges a document's old updates into one row and deletes the rest. A device that missed that while it could not see the note may keep a few of the old rows. They say nothing the merged one doesn't, and go when the device next loads the notebook.

**What is on a note.** Comments, fields, drawings, pictures and attached files go along because they name the note. So does its history.

- History goes along whole. Whoever may read the note's history sees what it said before it was shared, and Help says so.
- A file in Files that the note links to stays where it is. The link goes along. Whoever does not see the file is not told its name, and sees that there is a file they can't open.
- A link to another note works for whoever sees that note. For others it is words that lead nowhere. Links in notes follow a new name only where everyone who reads the note with the link sees the note it leads to. The name of a note without a title counts: when its first line changes, so do the links that were its name.
- Notifications about a note someone no longer sees are hidden, not deleted, and return if the note does.
- Someone reading the note with the others when it leaves their sight is taken out of the room at once: no cursors in or out.

**Someone leaves a notebook, or is taken out.** What is in their Unfiled there, the trash included, moves to the Unfiled of their My Notebook with the same IDs, text, history and pictures. Its templates and its links to files left behind are taken off. The notebook's owners are told nothing of it, and its log forgets it. It is done right after they leave, and by the daily purge if that was interrupted. Nobody sees the notes in between. Changes their device had not sent go to Recovered text.

**Someone's account is deleted.** What is in their Unfiled in shared notebooks is deleted. The app says how many notes that is beforehand.

**A notebook is deleted.** In the same transaction, everyone's Unfiled in it moves to their own My Notebook, and private subnotebooks to their owners', as when each of them leaves.

**A subnotebook moves to another notebook.** Its owner may do that, to a notebook they are a member of (`PUT /notebooks/{id}/subnotebooks/{id}/notebook`). Everything in it goes along with its history: notes, those in the trash, comments, files and words. The people named in it and open invitations stay behind, since who sees it is decided in the other notebook from then on. Its owner stays its owner if they are a member there, and otherwise it is whoever moved it. Notes lose their template, which belongs to the old notebook. Files that were checked out are released. Notes elsewhere lose their links to its files. This changes what whole groups of people see, so the devices of everyone who saw it before or sees it afterward load their notebook again. The app sends what it has before it asks. Later changes from someone who doesn't see it any more go to their Recovered text. Addresses of pictures that name the old notebook still work for whoever sees the note.

## Writing whose place is gone

What a device sends is not refused because of what others did meanwhile (`syncer/place.go`, `syncer/landing.go`). A new note or folder whose parent is gone or too deep goes under the nearest one above it with room, or to the top. A new note whose subnotebook is gone goes to its maker's Unfiled. A move that can no longer be made leaves the row where it was, and what else was written with it is kept. A reference to something gone is cleared. A word for a list that is gone goes to the person's own list, and the op is answered with the code `placed_elsewhere`. The REST API refuses all of these instead.

## Taking turns

Every write to a notebook locks the notebook's row first, so on Postgres the writes to one notebook run one after another, as they do on SQLite. Whatever a write reads stays true until it commits, and two writes never wait on each other. New code that writes synced rows goes through `inNotebook`, and through `inNotebooks` for more than one, which locks them in one order. Its function may run more than once, so it starts over whatever it sets outside itself.

## Trash

What was deleted stays 30 days. Some of it stays longer (`heldInTrash` in `syncer/trash.go`), and the trash lists it until it goes:

- A note or folder stays while anything under it is live, or was deleted less than 30 days ago. A note also stays for 30 days after a field on it was written.
- A subnotebook stays for 30 days after the last write to anything in it.

A picture is a file on one note, and a copy of that note's text in another note shows it from there. When the note goes for good while the text of something that stays still shows one of its pictures, everything it said goes, and the note itself stays in the database, deleted, empty and in its old place, with that picture on it (`syncer/keptpictures.go`). So does the subnotebook it was in, with its people, where that goes as well. So exactly the people who got the picture before still get it, wherever it is shown. To the trash, the API and every device these rows are gone (`loadRow` finds none), and what a device still has to send for them is refused or placed as for any other that is gone. A device is given the picture's row alone, since it lets go of the files it has no row of. What the change log says of a private subnotebook goes as it is emptied, as it does for one that goes whole, and its people load the notebook afresh. A day whose note was emptied goes on under its next ID. Each purge looks again, and once nothing shows the picture they go too.

What shows it can be a note in any notebook, in the trash or not, or a template. It is found by the picture's ID alone, as a subnotebook that moved to another notebook still names the old one in its texts. One run of the purge reads the texts of other notebooks once, and again only those of a notebook whose change number has moved. A picture in an older version of a note, in its history, doesn't count.

The trash shows a person what they can see: what is in the subnotebooks they are in, and in their own Unfiled.

## Quick notes

The Quick note's window writes in the note's own live document (`components/notes/QuickNote.svelte`, `quickSession.svelte.ts`). The note has its ID from the start and is made when there is something in it: a letter, a title, a picture (`sync/blankNotes.ts`). Until the editor has loaded, a plain field stands in for it, and what is typed there becomes Yjs updates without Yjs (`sync/plainDoc.ts`). The editor then takes them in and goes on as the same person, with the cursor where it was.

One that is emptied again is deleted with an op that says `ifBlank`. The server may have had words, a picture or a note under it from elsewhere, so it looks again (`syncer/blank.go`): a note with anything in it is kept and the device is told, and a blank one goes with its history. The trash leaves out notes with nothing in them, now or in their history. If something is written in one after it went, on a device that had not heard, it comes back.

What a phone shares arrives at `/share?title=&text=&url=` and opens as a quick note (`lib/shared.ts`). The service worker answers that address with the page it holds, so the words don't go to the server in a URL.

## Daily notes

A daily note is a note with a `day`, such as 2026-12-22, set as it is made and never changed. Each person has one for a day in a notebook, and two devices that are both offline make the same one.

- **IDs.** The note's ID is worked out from the notebook, the person and the day, and that of the subnotebook "Daily notes" from the notebook and the person (`syncer/daily.go`, `daily/ids.ts`). An ID can't be written to again once its row has moved to another notebook or out of the person's sight, or was deleted for good: `gone_days` keeps the IDs of those, since a device may have the old rows still, and would show them with the new. The server answers `id_used_up`, and the device goes on with the next of nine, taking along what was written there and not sent (`daily/again.ts`). A purge tells every device to let go of a day it took.
- **Two makings of a row can't undo each other.** How the note, the subnotebook and the template's fields start is sent under the earliest clock there is, so whatever a person did to them wins, whichever came first. A second edit, with the usual clock, says only that the row is there. The server knows nothing special of it: it is field by field, newest wins, as everywhere.
- **A template's text is one fixed Yjs update** (`daily/start.ts`), whose client ID is worked out from what it says. Two devices put in the same update, and Yjs takes it once. Such an ID is past 32 bits, where no window and no server types, so nobody's typing is ever taken for it. If the template was changed between the two, both texts stay. `shared/seed-vectors.json` holds what these updates are: a build that made others would double the text between it and the one before.
- **The day is its name** while its title is empty, everywhere a note is named. Nothing writes the date in the title. The app writes it as the person writes dates, the server as "Tuesday, December 22, 2026". The day is the device's local date, by a clock set right by the server's, and is a date, not a time: it reads the same in another time zone.
- **The page is there before the note** (`daily/session.svelte.ts`). The engine makes the note before the first edit of it, or of anything on or under it (`sync/unmade.ts`), so no button can be forgotten. One that is left with nothing in it is let go of. For a daily note that is stricter than for a quick note: nothing but what its template gave, by text, tags and fields. The device asks, and the server has the last word (`untouchedDay`).
- **The subnotebook** is private from the moment it is made, in a notebook that others are in, and can't be handed to anyone. A guest, who makes no subnotebooks, has their days in their Unfiled. While it is in the trash no other is made. A day's note in the trash with something in it isn't brought back by opening the day.
- **An older build** knows no `day`, sends none and leaves it alone: it shows such a note as one without a title.

## Moving several notes

What is picked in a list is kept by `components/notes/picking.svelte.ts`, on this device and for this visit only. Moves and deletions all go through `moveNotes` and `deleteNotes` (`sync/notes.ts`), whether they come from the bar, a key, a menu or a drag. They take the outermost of the notes given, with all that is under them, leave out locked ones and say which, and write in one step, so one Undo takes it all back. A drag to the left pane (`carrying.svelte.ts`) only chooses the place.

## Tags

A tag is only its name, in the list `tags` of the notes and templates that have it. It is there while one of them has it, and there is no table of tags. `house/roof` is inside `house`. The rules for what a tag may hold, which are the same and what renaming one makes of a note's list are in `syncer/tags.go` and again in `web/src/lib/tags.ts` and `tagWords.ts`; `shared/tag-vectors.json` holds the two to each other. A note's text is never read for tags, and no change of a tag writes to it.

Which tags there are, and how many notes have each, is always worked out from notes that the person sees: on the device from its own copy (`Replica.tags`, once for each change of a note's tags), on the server by `GET /notebooks/{id}/tags` from the rows a viewer sees. So a tag that is only in someone's Unfiled or in a private subnotebook is in no list, count or answer of anyone else's. Notes in the trash don't count, nor those of a subnotebook in it. Where notes write a tag otherwise, it is shown as the oldest has it, and a note that gets it takes it so.

Renaming a tag, merging it into another and taking it off all notes are one thing: the list of each note with it is changed (`tagsChangedTo`), those inside it along. The app does it as ordinary edits of the notes on the device, in one step (`sync/tags.ts`), so it works offline and one Undo takes it back. It leaves out notes that the person may only read and locked ones, and says so before. Scripts have `POST /notebooks/{id}/tag-changes`, which does the same in one write.

A note made from a template starts with its tags: in the app as the note is made (`createNote`), over the API when `tags` is left out. A note that comes to use another template gets those it lacks and loses none. Changing a template's tags changes no note. A tag that only templates have is listed with no notes, and guests, who have no templates, are not told of it. Everyone else in the notebook sees all templates and may change them, so a tag changed everywhere is changed on them too, in the same step, and counted apart from the notes.

A quick note keeps its tags in its session until it is made (`QuickSession`). Tags alone are nothing to keep: neither `hasOnlyText` nor the server's `isBlank` looks at them, so a note with only tags goes as a blank one, and has them still if words for it come later.

A device whose copy is from before there were tags reads a note or template without the field as one with none. An edit names only the fields it sets, so an older app, which knows no tags, never takes them off.

## Lists of notes

How a list is shown is in the rows, so it is the same for everyone: a subnotebook's `sort_by` (by hand, unless it says otherwise) and a note's `pinned_at` and `archived_at`. `sort_key` stays as it is under any of them, so By hand always comes back as it was (`noteOrder.ts`). A note goes to the archive with those under it, all with one `archived_at`, and that time says which come back with it.

A favorite (`favorite`) is a row of one person's, like a saved search. It names its note or subnotebook by ID and is no reference, so it stays while that is in the trash, and is passed over meanwhile (`lib/sync/favorites.ts`).

The notes opened last and the way through them (`opened.svelte.ts`), and how a table is sorted (`NoteTable.svelte`), are only on the device.

## Copying, merging and splitting notes

The server does these, each in one transaction, on what it has: the app sends what is waiting first, and none of them can be done without a connection (`onServer.ts`). What hangs off a note goes to another as new rows (`copying` in `duplicate.go`), written without telling anyone, and the texts name the new ones.

- **A copy** has the text, tags, fields, pictures, drawings and files of the note and of those under it. The history, comments, pins and locks stay behind.
- **Merging** (`merge.go`) works on the live document, so the comments in the note that stays keep their places. The others' text comes at its end. Their comments go along with an empty `anchor` and find their words by the quote. A field that both have keeps its value, and the other one is written into the text. Links to them in texts, fields and comments are changed to lead to the note that stays. They go to the trash as they were.
- **Splitting** is at the highest headings, but for one alone at the very top. A comment goes with the part that has its words, unless what stays has them too. The history keeps the whole text.

## Search

Search in the app looks through the device's own copy, so it works offline and can find nothing that the copy no longer has: what was moved out of a person's sight is out of search with the same pull (`Replica.liveNotes`). Nothing about search is stored on the device or sent anywhere.

There is no index of words. Each note is read once as the words it says, without its Markdown, folded (below) and kept in memory beside its row (`find/finder.ts`). A change of the row makes a new row, which is read when it is next searched. 5,000 notes of 2,000 words are read in under half a second and looked through in 3 to 50 ms, where making an index took 2 seconds and more memory than the words. Both are done 8 ms at a time with the page let in between, so typing never waits. The words are let go five minutes after the last search. What was typed on this device and is not in the note's `body` yet, for the server writes that, is read from the live document.

What is typed is read by one small parser (`find/query.ts`): `tag:`, `in:`, `by:`, `after:`, `before:`, `"exact words"`, and `-` before any of them. What it doesn't know is words, never an error. What is picked with the buttons is kept apart from that, by ID, so that a new name changes nothing. `after:` has that day in it and `before:` has not, by the days of the person's own time zone. A note is found when each word is somewhere in it, also inside other words; the ranks are in `find/match.ts`: called just that, called something that begins so, and so on down to words that are only inside others.

Words are compared folded (`find/fold.ts`): without case, and without accents and other marks that a word is the same without. The server has the same parser, reading, folding and order (`server/internal/find`), and `shared/search-vectors.json` holds the two to each other. Both read Markdown with the function that names untitled notes, so a letter written as a code (`&#97;`) is that letter, a line broken with Shift+Enter is one line, and what only the app reads (`<!-- preston:... -->`) is nothing.

Scripts search with `GET /notebooks/{id}/notes` and `q`, `tag`, `by` or the days (`syncer/search.go`). SQL picks the notes the caller sees, as for any list, and each is then read and matched one at a time: about a third of a second for 5,000 notes of 2,000 words. `after` is the last note of the page before in the order of search. The days are those of the time zone that the person's device last reported. Its answers are the device's own but for one thing: a device also finds what was typed on it and not sent yet.

Who last changed a note is `changed_by`. Only the server sets it, with the change itself, and tells devices only when it is someone else than before. For notes from before there was a `changed_by`, the migration takes the last one who wrote in the note or changed its tags, by its history, and sends devices those that someone else than their maker changed last.

A note opened from search goes to the words it was found by (`docs/wordsAt.ts`) and marks them on the page, never in the document. The mark follows the words when the text around them is drawn anew, by the spell checker or by what someone else writes. The palette stays for names and commands. Its last line hands what was typed to search.

Under what links to a note are the places where others name it without a link (`find/unlinked.ts`). Search finds the notes that have one of its names. Their Markdown is then read with links and code set apart, and a name counts where it stands as whole words outside those. Nothing is looked for until the end of the note is on the screen. Linking one (`find/linkNames.ts`) finds the same places in the live document and marks that one as a link: no letter is written. To know it is the one that was shown, the document is written as Markdown and read the same way, before and after: one with other words around it is left, and so are all when their number has changed. A fold's title is set apart too, for it holds no links. All of them are linked one note after another (`find/linking.svelte.ts`), with the page let in between, and that goes on when the note is left. Each note is saved by itself: when Preston is closed halfway, those linked by then stay linked, the rest are still named without a link, and the undo is gone with the page.

A saved search (`saved_search`) is a row of one person's, like their own dictionary words: only they are sent it, and to anyone else the API says there is none. `query` is what was typed, as it was typed, so a parser that learns more reads it anew. `filters` is what was picked, by ID. A kind of filter that an app doesn't know finds nothing rather than too much. Its page and the search box share one way of asking (`find/following.svelte.ts`): the answer is worked out again after the notes change, at most each 0.4 seconds, and what went out of sight is gone at once.

## Asking a language model

Preston has no language model. The instance's admin sets the address of one (`internal/asking/settings.go`), or of two: one that writes, one that says what a text means. `internal/llm` speaks to them, reaches only those addresses and follows no redirect. Their keys are sealed, and one is only ever sent to the server it was saved for. An API token can do none of what is here.

Each time, three things decide what is sent, and `sendable` and `asked` in `syncer/asking.go` ask the database for all of them:

1. The notebook is on (`asking_consents`): one of its owners turned it on. A note in someone's Unfiled needs that person's own word too, and one in a private subnotebook its owner's, since the notebook's owner doesn't see those.
2. It was turned on for where the model is now. The row holds the names of the computers that the person was told of, and with a model on another one it counts for nothing.
3. Whoever asks sees the note, as for any list.

`httpapi/asking_test.go` has a table of who may have what sent.

**Meaning.** `asking/reading.go` reads notes two minutes after they last changed, on its own and not as a job, so that a slow model holds up nothing. `passages.go` cuts a note into passages of about 900 characters, at its headings and between paragraphs, each with the note's name. A passage is kept as a hash of its words and a vector, one byte a number (`note_passages`), and one whose hash is there already is not sent again. `note_readings` says what each note was read as. Both tables hold only what is made again from the notes, and what may no longer be sent is deleted from them, at once when a notebook is turned off and otherwise within the hour. Looking for what is close compares all the vectors of the notes one sees, read a few hundred notes at a time, with plain cosine.

**Summing up.** `summary.go` sends one note, a long one in parts of about 8,000 characters whose summaries are summed up again. The app shows it above the note and changes nothing by itself.

**Asking.** `ask.go` ranks passages by words (BM25) and by meaning, and takes up to 12 of the best of both. Their texts are read last, as whoever asks sees the notes at that moment. `POST /asking/questions` answers in lines of JSON as the model writes. What it writes passes `clean.go`: words get through, and `[n]` as a link to passage n where that was sent. Pictures, links, other numbers and addresses that no passage has are left out. The model has no tools, so a note that tells it to do something can at most make the answer worse. Neither questions, notes nor what the model's server answers are logged.

**Speech.** `hear.go` sends a recording that is a file of a note to the server for speech, by the same three rules, and answers with the text. It writes nothing. The page that asked puts the text under the player, as an ordinary foldable section with plain words in it (`docs/spoken.ts`), so it syncs, exports and is found like the rest of the note. Those that are to be turned into text without asking are listed on the device that recorded them (`recording/toWrite.ts`), and it is done once their player is on the page and the file is on the server.

**Export and import.** An export has the rows that sync knows, and nothing of asking is one: not the passages and vectors, not who turned what on, not the model's address or key. A note that is imported is read for its meaning like one that was written, where that is on.

## Saving what is typed

Everything typed is saved on the device half a second after the first key that is not saved yet, and again each half second for as long as someone types (`Steady` in `sync/openTexts.ts`). A clock that starts anew at each key would save nothing until they paused, and a tab that dies takes all of that along. A comment being written is kept the same way. Leaving a field, a note or the page saves at once.

A field's saves while someone types without a pause are one step of the app's undo (`goesOn` in `sync/steps.ts`). It ends when they pause, leave the field or do something else. A note's text has an undo of its own, which saving has no part in.

A field goes to the server whole, so while someone types in one, each save takes the place of the one before it in the outbox, unless something else was done to the field between them (`#goesOver`). It is sent after a second's pause, when the field is left or the app is put aside, and every five seconds if they go on. Lists are sent save by save, as each says what it changed.

A note's title that is emptied is saved only when the field is left. Without a title a note goes by its first line, and links worded like that on purpose would change along with those to its title.

## Leaving a device

A session ends when someone signs out here, in another tab or from another device, or when it gets too old. The device's copy of the notebooks goes then. What the person wrote and never sent does not go with it unless they said so. The code is `web/src/lib/signout.ts`.

1. The page leaves the screen first. Everything open in it is saved as it goes, and nothing more can be typed that would go nowhere.
2. The edits are read as the copy is deleted, in one step, so what another tab saves at that moment is either among them or still there for that tab to find.
3. What was not sent waits in this browser (`preston.unsent`) for the same person to sign in again, and is sent then. The sign-in page says so. Pictures not sent yet stay where they were, in IndexedDB, for the same.

**Signing out here** sends what it can first. If something is left, or a comment was not posted, Preston says how much and asks. Only what the person was told of is deleted: if more was written since, it asks again.

**Another tab** hears that the device has no owner (`preston.owner`) and does the same with its own last words, after the first tab is done. If the same person is signed in again by then, it only loads again.

**Someone else signs in** before the first person is back. What waited, and what is left in a copy nobody signed out of, goes to the first person's Recovered text. Each edit and each picture on the device says whose it is, and nobody else's is ever sent or shown.

**A comment being written** is in no note until it is posted. The device keeps it as it is typed (`preston.drafts/`, a key for each), and the box shows it again after a reload, a closed tab or signing in again. When its note goes out of sight or in the trash, or the thread or the comment it is on is deleted, it goes to Recovered text right then and the person is told (`keepComments` in the engine). If it can't be written there, it stays where it is and is tried again.

### The PIN lock

`lib/lock.svelte.ts` keeps the PIN's hash, the minutes and when Preston was last used in this device's localStorage. The lock covers the page and encrypts nothing. Signing out removes it, which is also the way past a forgotten PIN: what could not be sent waits for the same person, as at any sign-out. A place kept on this computer has no sign-in to fall back on, so it has no lock.

## After a restore

A server restored from a backup is older than the devices that use it. What was written since the backup is then only on them, and a device that took the server's copy for the newer one would delete it. So a device finds out first, puts what only it has in Recovered text, and takes the server's copy after that.

**How a device finds out.** The server has a sync epoch, a UUID. `preston restore` marks the database it puts in place, and the server gives it a new epoch at the next start (`backup/prepare.go`, `store.NoteRestore`). A device sends the epoch and the change number of its copy with every pull and every push. If the epoch is another one, or the number is higher than the server's, the answer is 410 and nothing of a push is taken. That is so for a device that was open, closed, offline or asleep, and for each of its tabs. A server that only stopped, was updated or can't be reached has the same epoch as before.

**A database file copied back by hand** has the epoch it had. So the server counts its starts, clean stops and backups, in the database and in `database-count.json` beside it (`backup/byhand.go`). A database that is behind the file is an older one, and gets a new epoch. That can't tell when the whole data folder or disk is put back, or when nothing was counted between the copy and a crash. A device then still notices for as long as the server's change number is lower than its own.

**What the device does** (`#bootstrap` in `sync/engine.svelte.ts`, `recovered/restored.ts`):

1. It loads the server's rows, and compares them with its copy, field by field. For a note's text it takes the parts of the live document that the server lacks.
2. It asks what became of the rows the server did not send (`POST /notebooks/{id}/sync/held`, `syncer/held.go`). Such a row was lost with the restore, or it is there and not this person's to see, or it was deleted before the backup was made. The server only answers about rows whose clocks the device names, which shows that it was sent them once.
3. It puts what is lost in Recovered text: names, titles, texts, fields, comments, templates, words, drawings with a picture of how they looked, and pictures that waited to be sent to a note that is gone.
4. It keeps the unsent changes that still have a place, and sends them. Those on something that is gone, and typing that builds on text the server lacks, go to Recovered text with the rest.
5. In one write, the server's copy takes the place of the device's, and what was recovered leaves the outbox. An open editor shows the server's text, with the cursor where it was, and what is typed meanwhile goes on in it.

Nothing is put back into notes. The device can't know what else was lost, or whether the text was replaced on purpose, and two devices would each put back their own. A person can.

Every step can be done again. What is kept is named by the row and its clock, so another tab, a second try after a closed page, or a restore to the same backup keeps nothing twice. If Recovered text can't be written, for want of room, the copy stays as it is, nothing is sent, and a message says so. It is tried again each minute. A large notebook is worked through in short turns, and the app can be used meanwhile.

**Who may see what** is as the restored server has it.

- Of a note, subnotebook or notebook that is closed to a person now, the device keeps their own words only. The message says that what others wrote was left out. In doubt it counts as closed.
- What was deleted before the backup was made is not brought back, except for the person's own words.
- Unsent words are not sent to where more people can read them than when they were typed: a note that is in another subnotebook again, or in a subnotebook that was private and is open again. They go to Recovered text. A note in the person's own Unfiled takes them.
- Someone taken out of a private subnotebook since the backup is in it again. That is for its owner to look at (docs/hosting.md).

**A notebook the backup does not have** is no longer in the person's list. Its copy goes only once the server has answered, so not while offline, and after what was in it is kept.

**A session the server doesn't know.** Someone who signed in after the backup is signed out. The device can't ask what they may see until they are back, so the copy waits for them, for 30 days (`signout.ts`). If someone else signs in here first, what the first person wrote on this device since the backup goes to their Recovered text, and the copy goes. An account that was made after the backup is gone with it. One made again, with the same address too, is another account and can't open what the first one left.

**What goes back as it was in the backup** without being kept: the order of things, where they are, folders, files that were uploaded, names of notebooks, who is in them, and settings.

**What it can't tell.** Something made after the backup and then taken out of a person's sight, on a device that had not heard of that by the restore, looks like something lost, and is kept there. Something a person wrote and deleted for good shortly before the backup may turn up in their own Recovered text.

## Live documents

Each note is its own Yjs document. The server merges updates in Go and writes the result as Markdown beside them. A document's rows are read in the order of their IDs or of when they came, which need not be the order they were written in. `shared/row-vectors.json` holds the app and the server to the same text whatever the order. The server merges a document's rows into one only if that one says all that they do.

People with a note open are in a room together, for their cursors and names. The room goes by who sees the note and by who may know of whom.

Each editor reads Markdown with a parser of its own (`docs/ownMarkdown.ts`), and so does whatever reads a text without one. The one that the package shares keeps every editor it was ever given, with its note, and asks each of them about every line. `editormemory.e2e.ts` opens many notes and counts the editors left.

The app and the server write a note as Markdown in the same words (`docs/writeMarkdown.ts`, `server/internal/ydoc/markdown.go`), and each reads what either wrote as the blocks it was. `shared/doc-vectors.json` holds them to it case by case, and `shared/doc-random.json` with documents made at random; `docRandom.spec.ts` says how to try thousands. What Markdown cannot hold, such as spaces at the end of a line, is listed at `asMarkdownHolds` in `docs/randomDocs.ts`, and no words are among it. Two forms go beyond GitHub's Markdown: a table whose cells hold more than lines of words, or go over several columns or rows, is written with a `<!-- preston:cell -->` line before each cell's blocks, and the caption of an image among words is in the image's own marker. Where bold or italics end inside a word, the letter after them is written by its number (`&#110;`), since Markdown would show the asterisks. Comments are still written by the package.

An empty line has no text in the live document until somebody writes in it, whoever made it: the editor, the Markdown view, a restore from history or the server. Two people who begin in it at once each make one, and the editor makes one of the two by copying, so letters of that line can be there twice, or in another order. None is gone. A text put in with the line would prevent that, but must not be: the editor puts a line break or a picture in the place of an empty text, with what someone else is typing in it.

A line can hold an empty text beside a line break or a picture all the same, when one person takes out its words in the editor while another puts that in. The editor keeps note of where letters go with an Enter, and fails when it comes upon such a line, wherever the Enter was, so it is not asked to while there is one (`docs/liveText.ts`).

The Markdown view and a restore from history write a whole text at a time, through `livetext/`. It finds each line of the new text in the old one by its words, and writes only what differs, by whole words, so comments and what other people are typing stay in the lines they are in. Of a long stretch it pairs the lines that are the same first, and then what is between them. `livetext/ytext.ts` reads a live document, `livetext/write.ts` writes one, and neither knows anything of notes. The empty lines at the end of a note are not in its Markdown, and stay when the Markdown view writes it, as someone may be about to write in one. Where the view takes the words out beside a line break or a picture, it takes their text out too: kept empty, two who write there would have words of it twice, or lose some. What someone was typing in it just then goes to their Recovered text.

While someone types in the Markdown view, what others change shows in it soon after, and the cursor stays by its words (`placeIn` in `docs/markdownCopy.ts`, by lines first and then by words). What was typed may not be as the note writes it: an asterisk for a list, underscores for italics, a word half done. It is left as it was typed, and what others changed is put in beside it, by lines and within a line by words (`takeIn`), as long as all of it then says what the note says. That is read through to be sure, in a long note less often than others type, but always when they put a line in or take one out, since what is typed in a line that has moved would be lost. If it says something else, the lines that others changed and those next to them are shown as the note writes them. If that doesn't do either, as now and then beside two lists in a row, the whole text is, once nobody has typed in the view for two seconds.

### Undo

Undo is each person's own and lives with the open note: it takes back and brings back only what they did there, still works when the note is moved while it is open, and starts anew after a reload. `docs/undo.ts` is Yjs's undo with its faults put right, and every live text uses it.

Two notes side by side may be the same note. Its two editors then share one live document (`sync/openDoc.ts`), so what is typed in one is in the other at once, and words deleted in one are not taken for words lost by the other. Others see one cursor, that of the side being written in. Each editor has an undo of its own, and `writingBy` in `docs/undo.ts` tells whose a change is. A note shown inside another is only read, and has a copy to itself.

Math, a link to one paragraph and a note shown inside another add no kinds of nodes. A formula is code between two dollars or a code block named `math` (`docs/math.ts`), a paragraph is named by its place in the live document and its words (`docs/paragraphLink.ts`), and a shown note is a link alone in its paragraph with the title "Shown here" (`docs/shownIn.ts`). So the server and an app that does not know them keep them as they are.

When nobody else has taken away, moved or written in what a step changed, the step goes back exactly. Otherwise it is looked at first (`docs/undoLook.ts`). What it brings back goes beside the words it stood by, wherever those are now. A step that would put words there twice, take away what somebody else wrote, or leave a list or table the editor would clear away is passed over, and undo goes on to the one before.

### The title of a pasted link

The address goes in as any link. With `linkTitles` on, the page then asks `POST /link-titles` with the address alone, and puts the title in as a step of its own to undo, if the address is still as it was pasted (`docs/linkTitle.ts`). The server reads the page through `linkimage`, which reaches only public addresses. Here it has no exceptions: `PRESTON_IMAGE_LINK_ALLOW` counts for images alone.

### Pictures on their way

A picture in a note's text works with no connection. There is one way for it, with a connection or without (`sync/pictures.ts`), so it shows at once either way:

1. The device checks the kind, by the file's own bytes, and the size, and keeps the file in IndexedDB. If there is no room it goes up now, and with no connection the person is told and the text stays as it was.
2. The device chooses the attachment's ID, so the address is known and goes in the text. The ID is a UUID that begins with the time.
3. The file goes up by itself when the server can be reached and its note is there, whatever page is open. One goes at a time, from one tab at a time where the browser has locks. The server takes the same file with the same ID once, however often it is sent. If the file has arrived and only the news of its row did not come through, the app asks for that and does not send the file again.

`shownPicture.svelte.ts` shows a picture wherever it is. For one that waits here it borrows an address from the browser, and gives it back when nothing shows the picture. For one that is not here, others see that it is on its way. The attachment's row tells them it has come, so nobody asks the server for it before that. After an hour, which the ID tells, the words say that it has not come and may still be on the device it was added on.

An SVG can carry scripts, and ask for other files. The app only ever shows one as an image, in which nothing runs and nothing is loaded. A photo that waits here gets a `blob:` address, which is one of the app's own: what is opened at it is a page of this Preston. So an SVG, and whatever else might be read as a page, gets a `data:` address instead (`pictureAddress.ts`), which has no origin and which a page can't open in a tab. That is so in notes, in Recovered text and in Files. At its own address the server sends an SVG with rules that let nothing in it run or load, and the copy a device keeps of it has the same (`asServed` in `fileCache.ts`).

**A sound goes the same way.** A voice note, or an audio file dropped in, is a file of its note and a link to it, alone in its paragraph with the title "Audio" (`docs/audioLine.ts`), and a player shows in its place. A voice note chooses its ID as it begins, and its link goes into the text then. What is recorded is written to IndexedDB every two seconds (`web/src/lib/recording/store.ts`) under a lock with the recording's name. When its window goes, however it goes, the browser frees the lock, and another window, or the next one that opens, makes a file of the pieces (`left.ts`), which goes up as a picture does. Browsers leave the length out of the WebM they record, so it is put in then (`sound.ts`).

**Who may see a file can change, though the file never does.** A browser keeps each file and picture it fetched, and asks the server each time before it shows it (`no-cache`, with the file's ID as its ETag): a short 304 if this person may still see it, else a 404. The service worker keeps them for when there is no connection (`fileCache.ts`). Those of a note go with the note, and when the whole copy is read again, all that it has no row for go.

**When it can't go**, it is not dropped without a word:

- The connection fails: it waits, the sync dot counts it, and it is tried again after a second, then less and less often, up to ten minutes. A server that answers that it is busy is left alone for half a minute first. How often it failed counts for all that wait together, so many of them don't mean many tries, and it no longer counts once the connection is back or another picture is added. One that fails goes last, so it holds up no other.
- The notebook is full: it stays on the device, the person is told, and it is tried each hour and at each start.
- The note is in the trash or locked: it waits for that to end. If another note has the picture in its text by then, it goes there.
- The note is gone from this device, the notebook was left, or the server refuses it for good: it goes to Recovered text, whole.

**What needs the server first.** A note's own picture, a picture field and a picture in a drawing name a file by its row, and the server refuses one that is not there. Those say that they need a connection. So does an image from a link, which the server fetches.

**Its place in the text.** A picture goes in once it is read and kept, where it was asked for: where the caret was at the paste or when Insert an image opened, or where it was dropped. `docs/place.ts` keeps that place while everybody writes on. It goes by the letter before it in the Yjs document, since the editor is handed whole lines anew when somebody else writes in them. Several asked for at one place go in in that order, whichever is here first. The text is saved as it goes in. A picture that comes when the note is closed stays among the note's images, and the person is told. Closing the dialog doesn't stop one on its way: each opening keeps its own place until nothing more can come.

## Agents, bots and rules

An API token is its person's, and reaches what they do at that moment, narrowed to the places it was given (`agent_places`, `api_token_notebooks`). A bot is a row in `users` with `bot_of` set to its person, so that its name stays with what it did; it has no memberships, and its places are its own rows in `agent_places`. What kind a place is (the package `places`) stands in a column of its own, apart from the subnotebook's ID, and no row may have one of those words as its ID (`checkNewID`), so an ID that somebody chose can never be read as "all" or "unfiled". A token that reaches everything says so (`all_notebooks`); one with no places left reaches nothing. `accounts.tokenReach` puts the two in an `Agent`, which goes with the request's context, and `viewer.narrow` holds the viewer to it. As everything reads and writes through a viewer, there is no second place that has to know. A request with a token reaches only the endpoints that `tokenRefuses` lets through, and `tokenRoutes` in the tests has a line for every endpoint: a new one without a line fails.

**A run** is what an agent did in one go: what one token does with less than ten minutes between, or under one `Preston-Run` header. `applyIn` ends in `remember`, which keeps, for each row, the fields as they were and as the run left them (`agent_changes`). If someone else writes in a text in the middle of a run, what it was before is worked out as it would be without the run.

**Undoing one** goes through the same merge as every other write, as the person, from the last change to the first:

- A field that is as the run left it gets what it was before.
- A list (tags, other names) and words (a text, a title) lose what the run put in and get back what it took out, and keep what others did.
- What the run made goes to the trash, unless someone has changed it or put something in it.
- The place of a note is one thing: all of it goes back, or none.
- What can't go back is listed with the run as kept, and why. So is what the person may no longer change.

Of a row that the person doesn't see, whatever became of it, an undo says one and the same thing, and it is asked before anything else is looked at. `UndoSince` undoes one run and the later ones of the same list, the newest first, some at a time.

Runs are kept as long as the trash, 30 days, and hold the words of notes for that time. An agent chooses its run names, so a token begins at most 20 an hour (`maxNewRuns`), the list is paged, and the bytes kept are taken from the person's write budget once they are known (`Agent.Kept`, `Limiter.Owe`).

**Links and an agent's rename.** `renameLinks` follows a rename into every note that links to the one renamed. When an agent with chosen places renames, it stops at the notes outside them. The names from before are still in `agent_changes`, so the next rename by a person finds the links that show them (`namesBeforeAgents`). What an agent reads is not masked the other way around: the words of a link are part of the text, and an agent that wrote back a text with other words in it would overwrite them.

**A rule** waits for an event that `eventOf` reads from a saved op on a note: a tag it didn't have, a place it wasn't in, a template it wasn't of. After the transaction, `runRules` does what the person's rules say, each in a write of its own as the person, with a run of its own to undo. What an agent sets off goes in the agent's run instead, so that undoing it takes back both. Each rule acts once on a note in a chain, so no two go round. Undoing sets off no rule.

## History

A note's history has a version for each editing session (one person's edits with no gap of more than five minutes, for fifteen minutes at most) and one for each body written whole. It thins with age. One that someone named (`note_versions.name`) is never written over nor thinned out: it goes only with its note. Naming one ends the sessions there are, so what is typed next is a version of its own. `web/src/lib/components/history` compares two of them (`compare.ts`): paragraphs first, then words within a pair of paragraphs.

What is put back is an edit on the device that writes only the paragraphs that differ. The others keep their place in the document, so what someone else types in them meanwhile stays, and undo has the restore as one step. It is saved apart from the typing before it, as an edit marked `restore`, and the server ends the typing's version for it: what the restore replaced is in the history, even when it was typed a minute earlier. A text is only put back when all of its words were read from its Markdown (`readsWhole` in `read.ts`). Otherwise nothing is written, and the person is told. A version is drawn by `draw.ts`, which loads no picture from elsewhere and makes no link that can be followed.

**When the renderer learns something.** A stored text is written again only when its document changes, so what an older renderer left out, or wrote in other words, would stay so in search and in the history until someone types there. `RewriteBodies` (`syncer/rewrite.go`) looks over all notes once as the server starts, and writes those that differ. `bodyRenderer` names the renderer: whoever changes what `ydoc.Markdown` writes makes it one higher. The instance's settings keep the last one that was done, so a backup from before is looked over again when it is put back.

- The live document is only read. The note keeps its times and who last changed it. The body's clock goes up by one count, so every edit made after the one it is from still wins.
- The same text is corrected in place wherever it stands in the note's history. An older wording that is put back would change what nobody has touched.
- The list of links (`note_links`) is brought up to date, also where the text stays as it is.
- A text that can't be read, or that the renderer fails on, stays as it was, and the log names the note. When the database fails instead, all of them are looked over again at the next start.
- The server answers nobody before it is done, or for 20 seconds at most, so that no device keeps something from the middle of it. The rest is done while it answers, and each note is told to the devices as any change is. The jobs wait for all of it, since the purge goes by the texts for the pictures that are still shown. What a stop leaves is done at the next start.
- A device takes the new text as any change. The versions it keeps of a history (below) are those the server had then; a history that is open is fetched again when the server is back.

**With no connection** a device has the newest versions of the notes opened lately (`sync/keptHistory.ts`): 30 of each of 40 notes at most, and no more than 1 MB of one. It asks for them a few seconds after a note is opened, every three minutes while the note's text changes, once more after it is left, and whenever its history is looked at. They are a copy only. They go with the note, with the right to read its history, with the notebook and at sign-out. The dialog says that there is no connection and from when they are, and compares with the note as the device has it, since the server alone writes `body`.

A note's locks and unlocks, and tags put on it or taken off, are rows of `note_versions` with an `event` and no text, the newest 100 of each of the two kept.

A subnotebook has a short history of its own: that it was handed over, made private or opened, or came from another notebook.

## Files in and out

Taking a notebook or subnotebook out whole and bringing it into another notebook, in this Preston or another, comes in a later step. The model leaves room for it. Every row names what it belongs to by ID, so a copy is all rows of a subnotebook with new IDs, as is made already for an owner who leaves. The place of a note is two fields, so a bundle can be brought into a notebook, a subnotebook, under a note or into Unfiled by setting those of its top notes. Templates and files are referred to and can be left out or brought along.

### Word and Excel files

They are anyone's, so nothing in one runs, fetches anything or holds the page up. Both are read in a worker (`web/src/lib/files/worker.ts`) that is ended after 10 seconds, with limits on the file (25 MB), on one part of it (50 MB) and on all parts read (100 MB), counted as they unpack, whatever the zip says. XML with a document type is refused.

- Excel (`sheets.ts`): the worker gives back plain data, and the page draws a table of it, some rows at a time: at most 2,000 rows and 200 columns of a sheet, and 100,000 cells of a workbook.
- Word (`word.ts`, `drawWord.ts`, `WordView.svelte`): docx-preview draws it, in the page, where it can't be interrupted. It never sees the file. The worker writes a new one of only the parts that are drawn, once their elements, letters, depth, styles, lists and pictures are within limits. Every element docx-preview asks for is made by us from a list of allowed ones, and drawing ends past 60,000 of them or 1.5 seconds. Its CSS is read by the browser and only rules for the document's own classes that name no address are kept. The frame it is drawn in runs no scripts, and its own content policy allows only the file's pictures and the app's fonts.

`e2e/office.e2e.ts` opens a file that points at another server in every way we know and expects no request, and files made to be slow, which must not hold the page up for 2 seconds.

### Drawings, and SVG files

The drawing editor is in `web/src/lib/drawing/`, and its README says how it works and how another app can have it. It reaches the app through one object, which `components/drawing/DrawingEditor.svelte` makes. Groups and layers are rows of `drawing_shape` like any shape, and what is in one names it in its style, so an app that does not know them draws the shapes where they are and keeps the rest.

An SVG file that someone opens as a drawing is anyone's. It is read as text by a reader of our own, never by the browser, within limits (10 million letters, 50,000 elements, 100 deep). Limits on what is in the file are not enough, since a few lines can use one large part thousands of times: each use counts again, for reading and for drawing (`svg/budget.ts`). It is all done in a worker that is ended after 5 seconds, so that the page never waits for a file. Shapes are made of what can be one. Parts with gradients, filters or masks are written anew as pictures, from lists of allowed elements and attributes, and may name nothing outside themselves. The pictures in a drawing that is saved as a file go through the same, 10 seconds for all of them together, and one that is too much is left out. The server checks each shape's kind, numbers and colors.

### What takes up room, and Tidy

A device knows its own copy and no more, so `GET /notebooks/{notebookId}/untidy` (`server/internal/syncer/tidy.go`) says what is gone for good and what is empty in its history too. It says nothing of what is there but out of the person's sight, and only looks. Without a connection, `/tidy` lists what the device has in the trash, and `/files/space` its files and old versions by size.

What uses a file is known in one place, `web/src/lib/files/uses.ts`: Files, its Used in, What takes up room and Tidy all ask it. A file is used when it is attached to a note, or when its address or that of one of its versions is in the text of a note, a field, a comment, a template or a subnotebook's description. Of what a note said before, and of notes out of the person's sight, `GET /notebooks/{notebookId}/file-uses` says that a file is used and not where. It is asked again as Delete is pressed; when it can't be reached, the question says that it isn't known.

A note is called empty only when both agree. The server holds it to the rule for a note it lets go of (`leftNothing`), and it must have rested an hour. The device then looks at its own rows, at text still on its way out or in, and at notes under it (`web/src/lib/tidy/tidy.ts`). Moving them to the trash asks the server again first, and each op says `ifBlank`, so the server looks a last time as it does it, and `keepHistory`, so Undo has everything. Words that another device wrote in one meanwhile bring it back.

## Email made into notes

`server/internal/inbound` reads a mailbox over IMAP (`mailbox.go`) and makes notes of the mail to people's private addresses. Everything in an email is a stranger's:

- The headers are read first (`message.go`). Without the address of someone here in them, and a From that this person allows, the rest is never read. The checks that the receiving server wrote on it (`authresults.go`) can turn a message away, and nothing in one can let it in.
- Reading a mail header can cost the square of its length in the mail package, so the long ones count as missing.
- A message, its parts, its files and what one address takes in a day are all limited (`deliver.go`). What is turned away is a line in `inbound_mail` for the person, 20 a day at most. No sender is answered.
- What a message had that could not be read is said at the end of its note, and `inbound_mail.partial` keeps that mail from being deleted. Only mail that is a whole note is.
- `inbound_position` in the instance settings says how far the mailbox is read, which message is being read, and which wait to be tried again and when (`mailbox.go`). Waiting mail comes after new mail. Only the mail server's own answer that it can't give a message counts against that message, or that the server ended while reading it.
- HTML is read into the document's own nodes (`html.go`). Only kinds of node and link that it names come through, so there is nothing to clean out. A picture is one that came along; none is fetched. Pictures other than photos and screenshots, SVG above all, are files to download.
- The note is written through sync as the person, in the Unfiled of their My Notebook, so every rule of notes holds. Its ID and those of its files are worked out from the person, the Message-ID and a secret of the server (`inbound_secret`), so one read twice, or cut short, is one note, and nobody can take its ID first. Without a Message-ID all of its headers and its size stand in for it.
- The address is sealed in `inbound_addresses` as other secrets are, and found by a fingerprint of it.

## Export and import

An export (`server/internal/syncer/exchange*.go`) is a folder, sent as a .zip: a Markdown file for each note, in folders as the notes nest, its pictures and files beside it, and `preston.json`. That one file holds what Markdown can't: every row of the export with its fields and the clocks they were written at, a row to a line. `preston/text` has the live document of each note, so that marks that Markdown has no sign for come back too, and `preston/history` the earlier versions, if they were asked for.

- Web pages, print and Word are made in the browser from that same zip (`web/src/lib/export/`), so exports are written in one place. `source.ts` reads it, `html.ts` and `word.ts` write from the editor's JSON and never copy HTML, and a worker does it. The page draws diagrams and turns pictures into ones Word can show. PDF is the browser's own print of the page with all notes on it, in a frame that runs no scripts.
- Files and exports of other apps are made into that same zip in the browser (`web/src/lib/import/`), so there is one look, one import and one undo for all of them. `index.ts` tells what was picked by what is in it. A reader for each app makes a folder of texts of it, with what the app says of each note beside its text (`folder.ts`); `markdown.ts` makes notes of any such folder, from Markdown, text, HTML and Word; `pack.ts` writes the zip. It all happens in a worker without a DOM. HTML is read by its tags and never copied, SVGs are cleaned, and nothing is fetched.
- `exchanged` in `exchange.go` says for every field of every entity what becomes of it. A new field that is not in it fails `TestAnExportKnowsEveryField`, and `TestAnExportComesBackWhole` compares three rounds of export and import of a notebook with something in every field.
- An export has what the person sees. Rows that are one person's alone (Unfiled, favorites, saved searches) are only in that person's. Nothing from the trash is in it. A token or a bot exports what it reaches, by the same viewer as everything it reads, and a bot or a token for chosen places gets no words, favorites, saved searches or themes (`personalRows`). Tokens, bots' settings, runs and rules are in nobody's export; the name of a bot is, as the author of what it wrote.
- On the way in every row gets a new ID, worked out from the import's own, and every ID inside texts, links and shapes is replaced by the new one. IDs that are worked out from others (see "IDs worked out") are worked out again.
- Clocks come along, so dates and "last changed" stay what they were. People don't: the one who imports is the author of all of it, and a comment by someone else says whose it was.
- A Markdown file that was changed after the export (its hash is in `preston.json`) counts over the live document. That is how notes edited in another program come back.
- "Update what is there" finds a row by the ID it had, or by the one that an earlier import gave it. Field by field the newest clock wins. Texts that share a history are merged as two devices' are; of two that don't, the other is put beside, as "(imported)". An update moves nothing.
- The file is hostile until read: limits on size, on growth, on the number of entries, rows and notes; no path that climbs; every field held to what sync would take; links that would run something are dropped.
- Moving from the desktop app to a server (`desktop/src-tauri/src/moving.rs`) is an export with history and an import with `update` and `mine`, for each notebook. A new notebook gets an ID worked out from the one it is of (`movedFrom`), so nothing keeps track of a move: begun again, it finds what arrived. The import counts in the database what is there of the export, and the app compares that with what `preston.json` lists.
- An import is one transaction. What it did is kept in `imports/` in the data directory for 30 days (`server/internal/exchange`), which is what Undo goes by. It is for a person alone, not for tokens or bots, and sets off no rules.

## Starting

The build gathers what the app starts with into a few files (`web/scripts/startup-chunks.mjs`) and has `index.html` ask for them at once (`web/scripts/first-paint.mjs`). What only some people open loads when it is asked for. `web/scripts/size-budget.mjs` holds each note to 200 KB in 30 files.

A server that is updated no longer has the files of the build before. An app left open says that a new version is ready. Going to another page, or to a tab of a subnotebook (`web/src/lib/pagePart.ts`), starts it again there in the new build.

A new service worker never pushes out the last one (`web/src/service-worker/index.ts`). In the second that would take, Chromium may hand a page that is just opening to the old worker, and then stop that with the page unanswered: it would load forever. The new one waits until every page of Preston is closed. Nobody waits for the new build meanwhile. With a connection, pages come from the server. Without one, the old worker looks in all of the app's caches, and the new one has put its own page into the older ones as it was installed. The parts of the oldest build still open and of the one before the newest stay until then. The app asks the server for its version now and then, and offers a reload when there is another. `web/e2e/newBuild.e2e.ts` opens pages while one build follows another.

What loads later is on the device before it is needed. The service worker keeps all of it but what `web/scripts/later-chunks.mjs` leaves out: Mermaid's large parts, the PDF viewer and the like. At a plain HTTP address there is no service worker. There the page loads the same parts by itself, three seconds after it opens, two at a time and after whatever else loads (`web/src/lib/ahead.ts`): modules into the page, styles and workers into the browser's cache. The build lists them in `_app/parts.json`, with its version. If the list is of another build, none are asked for. Nor are they on a connection that costs money or is slow; there a part loads when it is used.

A part that can't load says "This needs a connection.", in one place for all of them (`web/src/lib/part.ts`). What asked for it is put back, so pressing again asks again. One that belongs to what is on the page comes by itself once it can. It is no longer asked for once what wanted it is gone, or the person has signed out. If not even the first scripts can be had, the frame in `web/src/app.html` says the same, with a button to try again. If the server has a new build by then, the person is offered that instead, and the part is not asked for again.

## Limits

A key press takes 50 ms at most on a slow machine, in a note of any size a person would write. The server stays under 100 MB while idle.

Notes go 64 deep. A note has at most 1,000,000 characters of text, 200 fields, 50 other names, 50 tags of 100 characters and 50 drawings. A template chosen for a note brings as many of its tags as fit. A notebook has at most 200 templates and 10 themes. A push has at most 500 changes, and `note-moves` moves at most 200 notes, with any number under them. `tag-changes` changes at most 200 notes, and says how many are left.
