# 0019. Review UI: client data through the proxy, state-only colour, pinned versions

Date: 2026-11-27 · Status: Accepted

## Context

The brief asks that a reviewer understand what needs attention within five seconds, and that nothing they type is lost when the data changes under them (a concurrent review, a new version). The UI polls while work is in progress (ADR 0012) and talks to the API only through the same-origin proxy (ADR 0014).

## Decision

- **Data.** Pages are thin server components that render client components. Client components fetch through `/api` with TanStack Query 5.108.4. Polling, mutations and cache updates from server answers (a review response, a conflict's current value) are client concerns, and one data path keeps them consistent. Every response is parsed with the contract schemas.
- **Attention first.** Each screen leads with one sentence of what needs review, and lists are ordered by attention (pure functions, unit-tested).
- **Colour only for state.** Tailwind CSS 4.3.5 with its default palette removed: the theme holds neutral greys and one text, tint and stripe colour per review state (DESIGN section 13). Every state is also named in words.
- **Pinned version, kept drafts.** The page shows the version that was current when it opened. A newer version is announced, not swapped in. Correction drafts live at page level by field, so a conflict, a refresh or a version switch never loses them.
- **One correction rule.** The form validates with `validateCorrection`, re-exported by the contracts, so the browser and the API cannot disagree on what a valid correction is. The web app still imports only `@lomi/contracts`.
- **Few dependencies.** Radix Dialog 1.3.1 only for the upload dialog (focus trap; jsdom lacks native `<dialog>`). IBM Plex via Fontsource 5.3.0, self-hosted, so builds need no network for fonts.

## Consequences

- No server-side rendering of document data: a first paint shows a loading state for a moment. Acceptable for an internal review tool, and it avoids a second data path.
- The contracts package now exports one function from the domain core. It is pure and is part of the request contract.
- A reviewer must choose to switch to a newer version. That is one click, and it makes the switch visible.
