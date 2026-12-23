# The Preston book file

A Preston book file holds everything of one project, or of a whole library, in one file. It is an ordinary zip named `<title>.preston.zip`, so any computer can open it without Preston. This page describes version 1.

There are two readings of it. The Markdown files are for people and other programs. The JSON beside them is for getting the project back exactly as it was.

## What is inside

```
High Ground.preston.zip
  README.txt                      what this is, in a few lines
  preston.json                     what the file holds
  High Ground/                    one folder for each project
    book.md                       title, author, series and description
    book.json                     details and structure
    Manuscript/
      01 The Tide/
        00 The Tide.md            a part's or chapter's own words
        01 The harbor.md          a scene
    images/                       pictures in the text that are not among the files
    Files/                        the project's files, in their folders
    data/text/<id>.json           each text with every mark
```

A library's file has one folder for each project, archived ones too, and lists its series in `preston.json`. The library's own files are in a `Files/` folder at the top. A picture in the text is most often one of the project's files; it is in the zip once, under `Files/`, and the text leads to it there. Those with no name of their own are `images/picture.png`, `images/picture (2).png` and so on.

## preston.json

| Field | Meaning |
| --- | --- |
| `format` | Always `preston-book` |
| `version` | `1` |
| `kind` | `book` or `library` |
| `made`, `app` | When it was made, and by which version of Preston |
| `name` | The project's or library's name |
| `books` | For each project, its `id`, `name` and `folder` |
| `series` | `id`, `name` and `description`, in the library's order |
| `folders`, `files` | The library's own, as in `book.json` |
| `missing` | What could not be put in, each with `where` and `why` |

## book.json

`project` has the details as [architecture.md](architecture.md) lists them. `sections` lists every part, chapter, scene and page of front or back matter in reading order: `id`, `parent`, `kind`, `role`, `title`, `synopsis`, `numbered`, `included`, `markdown` and `text` (the paths of its two files, with `text` null when the section has no words), and `sha256` of the Markdown file. `pictures` gives the path of each picture by the address the text uses. `folders` and `files` list the project's files, and `path` says where each file's bytes are.

A path is written from the folder `book.json` is in, with `/` between its parts.

## The text

- **Markdown:** CommonMark with tables, strikethrough and checklists. What Markdown has no sign for (color, font, alignment) is written as the editor writes it, or left to the JSON. The lines between the `---` at the top are YAML. Links to other scenes lead to their files.
- **JSON:** the editor's document, a tree of nodes with `type`, `attrs`, `marks`, `content` and `text`. A reader that does not know a type keeps the text inside it.

If a Markdown file no longer matches its `sha256`, somebody has edited it. Preston then reads the Markdown, and not the JSON.

## Getting it back

Restoring makes new projects beside those there are. Nothing is replaced. Everything gets new IDs, and links inside the file are pointed at them. The whole restore is one undo. A project whose name is taken gets " (restored)" after it. A series that is there already, by ID or by name, is used again. A library's own files go into a new folder with the library's name.

A file you add to the zip by hand is passed over: only what the JSON lists is read.

A book file may come from anyone, so it is read as a stranger's. No path in it leads out of it, there are limits on how many files it has, how large each is and how far they unpack, and its text goes through the same checks as any import.

## Not in the file

History, named drafts, the trash, people, roles and settings. A backup of the server has the drafts. A picture or file that was not on the device and could not be fetched is listed under `missing`, and the person is told.

## Later parts

These are named now so that nothing else takes their place: `Compendium/`, `Notes/` and `pages.json` for the compendium and notes, `Series/<name>/` for a series' own, `templates.json`, `comments.json`, and `Drafts/<name>/` with a `draft.json` for named drafts.

## Changes to the format

A reader passes over files and fields it does not know. An addition of that kind keeps the version. A change that an older reader would get wrong raises it, and Preston refuses a file of a version newer than it knows, saying so.
