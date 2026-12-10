#!/usr/bin/env python3
"""Build page-by-page text copies of the PDFs (and Word or HTML files) in a folder.

    python3 skills/pdf-to-json/build_text.py <folder with PDFs> [--out text]

The copies are for searching and for checking quotes. They are not sources: quote
and cite from the PDF. Re-run after adding, moving, renaming or deleting files:
every copy is rebuilt, and copies whose original has gone are deleted. It only
reads the originals and only writes inside the output folder.

Needs poppler (pdfinfo, pdftotext, pdfimages): `brew install poppler` on macOS,
`apt install poppler-utils` on Linux. Word and HTML files need macOS `textutil`;
elsewhere they are listed as failed and the PDFs still work.
"""
import argparse
import datetime
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = ROOT = None  # output folder and source folder; set in main()
MARK = "# SEARCH COPY, NOT A SOURCE"
OLD_MARKS = (MARK, "SEARCH COPY, NOT A SOURCE.")  # first lines of copies this script wrote
RESERVED = set()  # set in main()
MIN_CHARS = 20    # a page with fewer non-space characters has no usable text
SCAN_COVER = 0.6  # a page at least this much covered by images is a scan
# Producers and creators that mean the text layer came from OCR or a scanner.
OCR_TOOLS = re.compile(
    r"ABBYY|FineReader|OmniPage|Paper Capture|Tesseract|OCRmyPDF|Internet Archive|"
    r"ClearScan|Readiris|ScanSnap|Canon|Xerox|KONICA|KM_|bizhub|RICOH|Kyocera|"
    r"LuraDocument|LuraTech|ZyIMAGE|Tiff2Pdf|DuXiu|SuperStar|makeClean", re.I)
FIXES = str.maketrans({"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi",
                       "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st", "­": "-"})
LEADER = re.compile(r"[\x08 ]*�(?:[�\x08 ]*�){2,}[\x08 ]*")
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
TAG = {"text": "", "ocr": " · OCR", "scan": " · scan without text", "none": " · no text"}
LAYER = {
    "text": "digital text taken from the PDF (no OCR).",
    "mixed": "digital text, except the pages marked OCR, which are scans: their text "
             "can misread words, numbers and diacritics.",
    "mostly-ocr": "OCR of a scanned PDF (the pages not marked OCR carry digital text). "
                  "OCR misreads words, numbers and diacritics (e.g. \"NCONF\" for "
                  "\"A/CONF\"): quote only from the page image.",
    "ocr": "OCR of a scanned PDF. OCR misreads words, numbers and diacritics "
           "(e.g. \"NCONF\" for \"A/CONF\"): quote only from the page image.",
}
LABEL = {"text": "Digital", "mixed": "Digital + some OCR pages", "mostly-ocr": "OCR (mostly)",
         "ocr": "OCR", "none": "None (image only)", "word": "Word/HTML text"}
DOC_TYPES = {".doc", ".docx", ".rtf", ".html", ".htm"}  # converted with macOS textutil


def run(args):
    r = subprocess.run(args, capture_output=True)
    return r.returncode, r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace")


def clean(text):
    text = CONTROL.sub("", LEADER.sub(" ... ", text.translate(FIXES)))
    text = "\n".join(line.rstrip() for line in text.splitlines())
    return re.sub(r"\n{3,}", "\n\n", text).strip("\n")


def nonspace(text):
    return len(re.sub(r"\s", "", text))


def ranges(numbers):
    out, start = [], None
    for i, n in enumerate(numbers):
        if start is None:
            start = n
        if i + 1 == len(numbers) or numbers[i + 1] != n + 1:
            out.append(str(start) if start == n else f"{start}-{n}")
            start = None
    return ", ".join(out)


def read_pdf(pdf):
    rec = {"rel": pdf.relative_to(ROOT)}
    rc, out, err = run(["pdfinfo", str(pdf)])
    if rc:
        rec["error"] = (err.strip().splitlines() or ["pdfinfo failed"])[-1]
        return rec
    meta = {}
    for line in out.splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            meta[key.strip()] = value.strip()
    n = int(meta.get("Pages", "0") or 0)
    ocr_tool = bool(OCR_TOOLS.search(meta.get("Producer", "") + " " + meta.get("Creator", "")))
    _, out, _ = run(["pdfinfo", "-f", "1", "-l", str(max(n, 1)), str(pdf)])
    area = {int(m[1]): float(m[2]) * float(m[3]) for m in
            re.finditer(r"Page\s+(\d+) size:\s+([\d.]+) x ([\d.]+) pts", out)}
    cover = [0.0] * n
    _, out, _ = run(["pdfimages", "-list", str(pdf)])
    for line in out.splitlines()[2:]:
        f = line.split()
        if len(f) < 14 or f[2] != "image":
            continue
        try:
            pg, w, h, xppi, yppi = int(f[0]), int(f[3]), int(f[4]), float(f[12]), float(f[13])
        except ValueError:
            continue
        if 1 <= pg <= n and xppi > 0 and yppi > 0:
            page_area = area.get(pg) or area.get(1) or 595.0 * 842.0
            cover[pg - 1] = min(1.0, cover[pg - 1] + (w / xppi * 72) * (h / yppi * 72) / page_area)
    rc, out, err = run(["pdftotext", "-enc", "UTF-8", str(pdf), "-"])
    if rc:
        rec["error"] = (err.strip().splitlines() or ["pdftotext failed"])[-1]
        return rec
    pages = [clean(p) for p in out.split("\f")[:n]]
    pages += [""] * (n - len(pages))
    kinds = []
    for text, cov in zip(pages, cover):
        if nonspace(text) < MIN_CHARS:
            kinds.append("scan" if cov >= SCAN_COVER else "none")
        else:
            kinds.append("ocr" if cov >= SCAN_COVER or ocr_tool else "text")
    rec.update(n=n, pages=pages, kinds=kinds)
    return rec


def read_doc(path):
    rec = {"rel": path.relative_to(ROOT), "doc": True}
    rc, out, err = run(["textutil", "-convert", "txt", "-stdout", str(path)])
    if rc:
        rec["error"] = (err.strip().splitlines() or ["textutil failed"])[-1]
        return rec
    rec.update(n=0, pages=[clean(out)], kinds=["text"])
    return rec


def classify(kinds):
    t, o = kinds.count("text"), kinds.count("ocr")
    if t + o == 0:
        return "none"
    if o == 0:
        return "text"
    if t == 0:
        return "ocr"
    return "mostly-ocr" if o >= t else "mixed"


def target(rel, ocr, taken):
    parts = rel.parent.parts
    folder = HERE.joinpath(*[part.strip() for part in parts])
    stem, ext = rel.stem.strip(), (".ocr.md" if ocr else ".md")
    out, i = folder / (stem + ext), 2
    while out in taken:
        out, i = folder / f"{stem} ({i}){ext}", i + 1
    return out


def render(rec, cls, version, today):
    n, kinds = rec["n"], rec["kinds"]
    empty = [i + 1 for i, k in enumerate(kinds) if k in ("scan", "none")]
    head = [
        f"{MARK}: `{rec['rel'].name}`", "",
        "Use this copy to find a passage; quote and cite only from the PDF.", "",
        f"- **PDF:** `{rec['rel'].as_posix()}`",
        f"- **PDF pages:** {n}. Page headings give PDF page numbers, not printed page "
        "numbers.",
        f"- **Text layer:** {LAYER[cls]}",
        f"- **Pages without usable text:** {ranges(empty) if empty else 'none'}.",
        f"- **Built:** {today} by `skills/pdf-to-json/build_text.py` (pdftotext {version}). Each page's "
        "text sits in a plain block, exactly as extracted: line breaks follow the PDF; "
        "ligatures are expanded and dot leaders shortened to \"...\".",
    ]
    body = []
    for i, (text, kind) in enumerate(zip(rec["pages"], kinds), 1):
        body.append(f"\n## PDF p. {i}{TAG[kind]}\n")
        if text:
            tildes = max((len(m) for m in re.findall(r"^~+", text, re.M)), default=0)
            fence = "~" * max(4, tildes + 1)
            body.append(f"\n{fence}text\n{text}\n{fence}\n")
    return "\n".join(head) + "\n" + "".join(body)


def render_doc(rec, today):
    text = rec["pages"][0]
    tildes = max((len(m) for m in re.findall(r"^~+", text, re.M)), default=0)
    fence = "~" * max(4, tildes + 1)
    head = [
        f"{MARK}: `{rec['rel'].name}`", "",
        "Use this copy to find a passage; quote and cite only from the original file or an official text.", "",
        f"- **File:** `{rec['rel'].as_posix()}`",
        "- **Pages:** none. A Word or HTML file has no fixed pages: cite by article or paragraph, "
        "from an official text where one exists.",
        "- **Text layer:** text converted from the file by macOS `textutil` (no OCR).",
        f"- **Built:** {today} by `skills/pdf-to-json/build_text.py`. Ligatures are expanded; "
        "otherwise the text is as converted.",
    ]
    return "\n".join(head) + f"\n\n## Whole document\n\n{fence}text\n{text}\n{fence}\n"


def cell(text):
    return text.replace("|", "\\|")


def write_index(rows, skipped, today, version):
    counts = {}
    for row in rows:
        counts[row["cls"]] = counts.get(row["cls"], 0) + 1
    total_pages = sum(row.get("n", 0) for row in rows)
    n_docs = sum(1 for row in rows if row.get("doc"))
    lines = [
        "# Search copies: index", "",
        f"Generated {today} by `skills/pdf-to-json/build_text.py` (pdftotext {version}) from {len(rows) - n_docs} PDFs "
        f"({total_pages:,} pages) and {n_docs} Word or HTML files. Don't edit: re-run `skills/pdf-to-json/build_text.py`."
        "",
        "| Text layer | Files | Copy |", "|---|---|---|",
    ]
    for cls, note in [("text", "`.md`"), ("mixed", "`.md`; scanned pages marked `OCR`"),
                      ("mostly-ocr", "`.ocr.md`"), ("ocr", "`.ocr.md`"),
                      ("word", "`.md`; one section, no page numbers"),
                      ("none", "no copy: read the PDF"), ("error", "no copy: extraction failed")]:
        if counts.get(cls):
            lines.append(f"| {LABEL.get(cls, 'Failed')} | {counts[cls]} | {note} |")
    no_copy = [r for r in rows if r["cls"] in ("none", "error")]
    lines += ["", "## Files without a copy", ""]
    for r in no_copy:
        why = r.get("error") or ("no text could be converted" if r.get("doc")
                                 else f"no text layer ({r['n']} scanned pages)")
        lines.append(f"- `{r['rel'].as_posix()}`: {why}.")
    for rel, why in skipped:
        lines.append(f"- `{rel.as_posix()}`: {why}.")
    lines += ["", "## By folder"]
    groups = {}
    for r in rows:
        parts = r["rel"].parts
        depth = 1
        top = "/".join(parts[:depth]) if len(parts) > 1 else "(project root)"
        groups.setdefault(top, []).append(r)
    for top in sorted(groups):
        count = len(groups[top])
        lines += ["", f"### {top.strip()} ({count} file{'' if count == 1 else 's'})", "",
                  "| File | Pages | Text layer | Copy |", "|---|---:|---|---|"]
        skip = 0 if top == "(project root)" else len(Path(top).parts)
        for r in sorted(groups[top], key=lambda r: r["rel"].as_posix()):
            name = Path(*r["rel"].parts[skip:]).as_posix()
            layer = LABEL.get(r["cls"], "Failed")
            if r.get("empty") and r["cls"] != "none":
                layer += f"; no text on {len(r['empty'])} p."
            copy = f"[copy](<{r['out'].relative_to(HERE).as_posix()}>)" if r.get("out") else "none"
            pages = "–" if r.get("doc") else r.get("n", "?")
            lines.append(f"| {cell(name)} | {pages} | {layer} | {copy} |")
    (HERE / "INDEX.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    global HERE, ROOT, RESERVED
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("source", help="folder with the PDFs")
    ap.add_argument("--out", default="text", help="folder for the copies (default: text)")
    args = ap.parse_args()
    ROOT, HERE = Path(args.source).resolve(), Path(args.out).resolve()
    if not ROOT.is_dir():
        sys.exit(f"not a folder: {ROOT}")
    if HERE == ROOT or HERE in ROOT.parents:
        sys.exit("--out must not be the source folder or a folder that contains it")
    for tool in ("pdfinfo", "pdftotext", "pdfimages"):
        if run(["which", tool])[0]:
            sys.exit(f"{tool} not found: install poppler (macOS: brew install poppler; Linux: apt install poppler-utils)")
    HERE.mkdir(parents=True, exist_ok=True)
    RESERVED = {HERE / "INDEX.md"}
    today = datetime.date.today().isoformat()
    _, _, verr = run(["pdftotext", "-v"])
    m = re.search(r"version ([\d.]+)", verr)
    version = m.group(1) if m else "?"
    pdfs, docs, skipped = [], [], []
    for p in sorted(ROOT.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(ROOT)
        if HERE in p.parents or any(part.startswith(".") for part in rel.parts):
            continue
        suffix = p.suffix.lower()
        if suffix == ".pdf":
            pdfs.append(p)
        elif suffix in DOC_TYPES:
            docs.append(p)
    with ThreadPoolExecutor(max_workers=6) as pool:
        records = list(pool.map(read_pdf, pdfs)) + list(pool.map(read_doc, docs))
    written, rows = set(), []
    for rec in records:
        row = {"rel": rec["rel"], "doc": rec.get("doc", False)}
        rows.append(row)
        if "error" in rec:
            row.update(cls="error", error=rec["error"])
            continue
        if rec.get("doc"):
            cls = "word" if nonspace(rec["pages"][0]) else "none"
            row.update(cls=cls, n=0, empty=[])
        else:
            cls = classify(rec["kinds"])
            row.update(cls=cls, n=rec["n"],
                       empty=[i + 1 for i, k in enumerate(rec["kinds"]) if k in ("scan", "none")])
        if cls == "none":
            continue
        out = target(rec["rel"], cls in ("ocr", "mostly-ocr"), written | RESERVED)
        out.parent.mkdir(parents=True, exist_ok=True)
        content = render_doc(rec, today) if cls == "word" else render(rec, cls, version, today)
        out.write_text(content, encoding="utf-8")
        written.add(out)
        row["out"] = out
    removed = 0
    for f in [*HERE.rglob("*.md"), *HERE.rglob("*.txt")]:
        if f in written or f in RESERVED:
            continue
        try:
            with f.open(encoding="utf-8") as fh:
                first = fh.readline()
        except (OSError, UnicodeDecodeError):
            continue
        if first.startswith(OLD_MARKS):
            f.unlink()
            removed += 1
    for d in sorted((d for d in HERE.rglob("*") if d.is_dir()), key=lambda d: -len(d.parts)):
        entries = list(d.iterdir())
        if all(e.name == ".DS_Store" for e in entries):
            for e in entries:
                e.unlink()
            d.rmdir()
    write_index(rows, skipped, today, version)
    size = sum(f.stat().st_size for f in written)
    print(f"{len(written)} copies written ({size / 1e6:.0f} MB), {removed} stale copies removed, "
          f"{sum(1 for r in rows if r['cls'] in ('none', 'error'))} files without a copy, "
          f"{len(skipped)} skipped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
