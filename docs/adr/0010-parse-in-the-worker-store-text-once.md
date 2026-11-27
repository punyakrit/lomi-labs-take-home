# 0010. Parse in the worker; store parsed text once per version

Date: 2026-11-27 · Status: Accepted

## Context

Evidence validation and the review UI for version N must always work against version N's text. Parsing could happen at upload (synchronous) or in the worker. The brief requires parse errors to leave the document `failed` and retryable, and uploads to be instant.

## Decision

- The API validates only what is cheap and certain: size limit and the `%PDF-` magic bytes. It stores the bytes.
- The worker parses as the first step of a run and writes `parsed_text` (plus parser name and version) with `WHERE parsed_text IS NULL`, so it is written once. Later attempts and the UI reuse the stored text; evidence offsets point into it.
- An unreadable PDF or a PDF with no text layer fails the run with `pdf_unreadable` or `no_text`.

## Consequences

- Upload latency does not depend on PDF size or complexity.
- The text a reviewer sees is exactly the text the model saw and the validator checked.
- A parser upgrade does not change existing versions' text; re-parsing would be an explicit migration.
