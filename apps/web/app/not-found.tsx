import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="rounded-lg border border-rule bg-white px-5 py-6">
      <h1 className="font-medium">This page does not exist.</h1>
      <p className="mt-1 text-muted">The link may be mistyped or out of date.</p>
      <Link href="/" className="mt-4 inline-block font-medium underline underline-offset-2">
        Back to documents
      </Link>
    </div>
  );
}
