# 0013. PDF text extraction with unpdf

Date: 2026-11-27 · Status: Accepted

## Context

Evidence is matched against parsed text, so the parser's output shape matters: line breaks, column padding, character fidelity. Candidates: `unpdf` 2.2.3 (bundled serverless pdf.js build), `pdf-parse` 2.4.5 (also pdf.js), `pdfjs-dist` directly.

## Decision

Use `unpdf` (`getDocumentProxy` + `extractText` with `mergePages: true`), pinned at 2.2.3. The pdf.js build it bundles has no code-evaluation path at all (the `isEvalSupported` option no longer exists; the bundle contains no `eval(` or `new Function`), which a parser test asserts so an upgrade cannot reintroduce it.

A spike on all four fixtures (2026-11-27) showed: one line per visual line, column padding collapsed to single spaces (`Total Due: $5,230.29`), no runtime dependencies. `pdf-parse` failed in the same process with a pdf.js API/worker version mismatch.

## Consequences

- Scanned PDFs produce no text and fail with `no_text`; OCR is out of scope.
- Multi-column layouts may interleave lines; whitespace-normalised matching tolerates reflow but not reordering. Page-aware extraction is a scale-up item.
