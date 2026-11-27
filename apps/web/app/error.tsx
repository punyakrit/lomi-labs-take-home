'use client';

import { Button } from '../src/components/ui.tsx';

/** Last resort for an unexpected rendering error; data errors are handled where they happen. */
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-failed-stripe/40 bg-failed-tint px-5 py-6"
    >
      <h1 className="font-medium text-failed">This page could not be shown.</h1>
      <p className="mt-1 text-muted">
        Something unexpected went wrong. Reloading usually fixes it.
      </p>
      <div className="mt-4">
        <Button variant="secondary" onClick={reset}>
          Try again
        </Button>
      </div>
    </div>
  );
}
