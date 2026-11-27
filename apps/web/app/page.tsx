import type { Metadata } from 'next';

import { DocumentList } from '../src/components/document-list.tsx';

export const metadata: Metadata = { title: 'Documents' };

export default function DocumentsPage() {
  return <DocumentList />;
}
