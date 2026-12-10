---
name: pdf-to-json
description: Extract one PDF into a JSON record with a summary, key points and word-for-word quotes, each tied to a page, then check it with a validator. Use when asked to extract, index, digest or "turn into JSON" a PDF (treaty, case, UN document, commentary, book chapter, article, memorial) so it can be searched or cited later.
---

# PDF to JSON

Follow `extractor.md` in this folder. It tells you how to read the PDF, how to fill each field of `schema.json`, and how to finish.

Files in this folder. The commands below give bare script names; when your working directory is not this folder (for example when this skill is installed as a plugin), put this folder's full path in front of each script name. Records and text copies belong in the user's working folder, never in this one.

- `extractor.md`: the instructions.
- `schema.json`: the record format.
- `build_text.py`: makes a page-by-page text copy of every PDF in a folder, and marks the pages that are OCR, have no text, or carry text a reader cannot see. Needs Python 3 and poppler. Run it first: `python3 build_text.py <folder with PDFs>`. It writes to `text/` and lists every copy in `text/INDEX.md`.
- `find.py`: full-text search of those copies, returning file and PDF page: `python3 find.py "a phrase"`.
- `todo.mjs`: lists the PDFs in a folder that have no record yet, so nothing is extracted twice: `node todo.mjs <folder with PDFs>`.
- `search.mjs`: keyword search of the extracted records, including scans that have no text copy: `node search.mjs "a phrase" another-term`.
- `validate.mjs`: checks a record against the schema and, with `--text <text copy>`, checks every quote against the page it cites. Run it with Node 18 or later: `node validate.mjs <record.json> --text <text copy>`. It needs no packages and no network.

What the validator can and cannot tell you: with a text copy it shows that the words of a quote stand, in order, in the text of the page it cites. It cannot tell whether an omission marked `...` changes the meaning, it cannot check a key point, a summary, a printed page number or a date, and it cannot check quotes from pages without text; on OCR pages it compares against text that can itself be wrong. `OK` means "nothing provably wrong", not "correct". Its warnings say which quotes still need a look at the page.

If Node is not available, check the record against `schema.json` yourself, field by field, compare every quote with its page, and tell the user the validator was not run.
