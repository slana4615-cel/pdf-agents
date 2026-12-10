# Instructions for AI agents

This folder is a toolkit for turning PDFs into searchable JSON records and for answering research questions from them. The user will ask for one of two things.

## "Extract this PDF" or "extract this folder"

For a folder, first build the text copies (no AI, a few seconds per hundred PDFs) and list what is left to do.

```
python3 skills/pdf-to-json/build_text.py <folder with PDFs>
```

Then: PDFs that already have a record are skipped:

```
node skills/pdf-to-json/todo.mjs <folder with PDFs>
```

Extract only the files it lists, one at a time. To redo a file, delete its record first.

Follow `skills/pdf-to-json/extractor.md`. Write the record to `library/<pdf name>.json`, then run:

```
node skills/pdf-to-json/validate.mjs library/<pdf name>.json --text "text/<pdf name>.md"
```

Leave out `--text` when the PDF has no text copy (a scan without a text layer).

Fix what it reports and run it again until it prints `OK`.

## "Research this question"

Narrow down before reading anything in full, in two passes:

```
python3 skills/pdf-to-json/find.py "place of safety" rescue
```

searches every page of every PDF that has a text copy and returns file and PDF page. Then

```
node skills/pdf-to-json/search.mjs "place of safety" rescue
```

searches the extracted records, which also cover scans that have no text copy. Neither uses AI. Read only the pages and records they point to.

Then follow `prompts/researcher.md`. Write the report to `reports/<short-topic>.md`.

## Rules for this folder

- Never fill a field from guesswork. Empty is correct when the document does not say.
- Do not edit `schema.json` to make a record pass. If the schema seems wrong for a document, tell the user.
- PDFs, `library/` and `reports/` stay on the user's machine. Do not add them to git or upload them anywhere the user has not asked for.
- Run the tests after changing `validate.mjs` or `schema.json`: `node --test tests/*.test.mjs`
