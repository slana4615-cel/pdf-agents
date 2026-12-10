---
name: pdf-to-json
description: Extract one PDF into a JSON record with a summary, key points and word-for-word quotes, each tied to a page, then check it with a validator. Use when asked to extract, index, digest or "turn into JSON" a PDF (treaty, case, UN document, commentary, book chapter, article, memorial) so it can be searched or cited later.
---

# PDF to JSON

Follow `extractor.md` in this folder. It tells you how to read the PDF, how to fill each field of `schema.json`, and how to finish.

Files in this folder:

- `extractor.md`: the instructions.
- `schema.json`: the record format.
- `build_text.py`: makes a page-by-page text copy of every PDF in a folder and marks OCR pages. Needs Python 3 and poppler. Run it first: `python3 build_text.py <folder with PDFs>`.
- `find.py`: full-text search of those copies, returning file and PDF page: `python3 find.py "a phrase"`.
- `todo.mjs`: lists the PDFs in a folder that have no record yet, so nothing is extracted twice: `node todo.mjs <folder with PDFs>`.
- `search.mjs`: keyword search of the extracted records, including scans that have no text copy: `node search.mjs "a phrase" another-term`.
- `validate.mjs`: checks a record against the schema. Run it with Node 18 or later: `node validate.mjs <record.json>`. It needs no packages and no network.

If Node is not available, check the record against `schema.json` yourself, field by field, and tell the user the validator was not run.
