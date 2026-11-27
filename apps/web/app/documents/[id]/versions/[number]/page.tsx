import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { DocumentView } from '../../../../../src/components/document-view.tsx';

export const metadata: Metadata = { title: 'Document version' };

export default async function VersionPage({
  params,
}: PageProps<'/documents/[id]/versions/[number]'>) {
  const { id, number } = await params;
  const version = Number(number);
  if (!Number.isSafeInteger(version) || version < 1) notFound();
  return <DocumentView documentId={id} requestedVersion={version} />;
}
