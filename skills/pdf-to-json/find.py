#!/usr/bin/env python3
"""Full-text search of the text copies; reports the file and PDF page of every hit.

    python3 skills/pdf-to-json/find.py "render assistance"
    python3 skills/pdf-to-json/find.py "innocent passage" --in cases       (only files whose path contains "cases")
    python3 skills/pdf-to-json/find.py "distress" "territorial sea"        (both on the same page)
    python3 skills/pdf-to-json/find.py "distress" --text other-folder      (copies somewhere other than ./text)

Matching ignores case, accents, line breaks and hyphens at line ends.
A Word or HTML copy has no pages: its hits say "Whole document".
A hit is a pointer, not a quotation: open the PDF at that page and quote from there.
"""
import argparse
import re
import unicodedata
from pathlib import Path

MARK = "# SEARCH COPY, NOT A SOURCE"
PDF_LINE = re.compile(r"^- \*\*(?:PDF|File):\*\* `(.+)`$", re.M)
SECTION = re.compile(r"^## (PDF p\. \d+.*|Whole document)$", re.M)
FENCE = re.compile(r"^~{4,}(?:text)?$", re.M)
COMBINING = re.compile(r"[̀-ͯ]")


def fold(text):
    return COMBINING.sub("", unicodedata.normalize("NFKD", text)).lower()


def variants(page):
    joined = re.sub(r"(\w)-[ \t]*\n\s*(\w)", r"\1\2", page)  # "assist-\nance" -> "assistance"
    return [re.sub(r"\s+", " ", page).strip(), re.sub(r"\s+", " ", joined).strip()]


def snippet(text, phrase, width=110):
    folded, index = [], []
    for i, ch in enumerate(text):
        f = fold(ch)
        folded.append(f)
        index.extend([i] * len(f))
    pos = "".join(folded).find(phrase)
    if pos < 0:
        return ""
    start, end = index[pos], index[pos + len(phrase) - 1] + 1
    left = max(0, start - width)
    return ("..." if left else "") + text[left:end + width].strip() + "..."


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("phrases", nargs="+", help="every phrase must appear on the same page")
    ap.add_argument("--in", dest="where", default="", help="only files whose path contains this text")
    ap.add_argument("--text", dest="text_dir", default="text", help="folder with the copies (default: text)")
    ap.add_argument("--max", type=int, default=40, help="hits to show (default 40)")
    args = ap.parse_args()
    HERE = Path(args.text_dir).resolve()
    if not HERE.is_dir():
        raise SystemExit(f"no text copies at {HERE}: run skills/pdf-to-json/build_text.py first")
    phrases = [fold(" ".join(p.split())) for p in args.phrases]
    hits = []
    for path in sorted(HERE.rglob("*.md")):
        text = path.read_text(encoding="utf-8", errors="replace")
        if not text.startswith(MARK):
            continue
        m = PDF_LINE.search(text)
        pdf = m.group(1) if m else str(path.relative_to(HERE))
        if args.where.lower() not in pdf.lower():
            continue
        parts = SECTION.split(text)
        for i in range(1, len(parts) - 1, 2):
            body = FENCE.sub("", parts[i + 1])
            for v in variants(body):
                fv = fold(v)
                if all(p in fv for p in phrases):
                    hits.append((pdf, parts[i].strip(), snippet(v, phrases[0])))
                    break
    print(f"{len(hits)} pages match. Hits are pointers: quote only from the PDF page or the original file.")
    for pdf, label, snip in hits[:args.max]:
        print(f"\n{pdf} · {label}")
        if snip:
            print("    " + snip)
    if len(hits) > args.max:
        print(f"\n... {len(hits) - args.max} more (use --max or --in).")


if __name__ == "__main__":
    main()
