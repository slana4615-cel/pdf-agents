---
name: research-report
description: Answer a research question with a written report that cites a source for every claim, searching the user's own PDFs first (full-text copies and extracted JSON records) and then the web. Use when asked to research a question, find authority or support for a point, check what the user's sources or library say about a topic, or write a cited report or research memo.
---

# Research report

Follow `researcher.md` in this folder. It tells you where to look, how to read a record, how to check citations, and how the report is laid out.

How to read the paths in `researcher.md`:

- `skills/pdf-to-json/` is the `pdf-to-json` folder that sits beside this skill's folder. Replace it with that folder's full path when you run `find.py` or `search.mjs`. If that folder is missing, this skill was copied without it: tell the user, and search `text/` and `library/` with the search tools you have.
- `text/`, `library/` and `reports/` are in the user's working folder, never in this skill's folder.

Before you start:

1. Check that the user's working folder has `text/` or `library/`. If it has neither, there are no local sources yet. Tell the user, say that the `pdf-to-json` skill builds them, and go on with the web alone only if the user agrees or has no PDFs for this question.
2. Run both local searches before any web search, with several wordings each. A source the user already holds is cited to its page; a web page that repeats it is not a better source.
3. If you have no web search tool, write the report from the local sources and say so under "Confidence and gaps".

`find.py` needs Python 3 and `search.mjs` needs Node 18 or later; neither needs a package or the network. If one cannot run, say which search was not made.

When the report is saved, give the user its path, the answer in two sentences, and the main gap.
