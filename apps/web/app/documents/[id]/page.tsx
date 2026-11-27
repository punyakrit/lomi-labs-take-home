import type { Metadata } from 'next';

import { DocumentView } from '../../../src/components/document-view.tsx';

export const metadata: Metadata = { title: 'Document' };

export default async function DocumentPage({ params }: PageProps<'/documents/[id]'>) {
  const { id } = await params;
  return <DocumentView documentId={id} requestedVersion={null} />;
}
