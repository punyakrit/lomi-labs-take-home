import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './globals.css';

import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Providers } from '../src/components/providers.tsx';

export const metadata: Metadata = {
  title: { default: 'Extraction review', template: '%s | Extraction review' },
  description: 'Check values extracted from documents against the passages they came from.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <header className="border-b border-rule bg-white">
          <div className="mx-auto flex h-12 max-w-[1440px] items-center px-4 lg:px-6">
            <Link href="/" className="text-sm font-semibold tracking-tight text-ink">
              Extraction review
            </Link>
          </div>
        </header>
        <Providers>
          <main id="main" className="mx-auto max-w-[1440px] px-4 pb-16 pt-6 lg:px-6">
            {children}
          </main>
        </Providers>
      </body>
    </html>
  );
}
