'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

import { ApiError } from '../lib/api.ts';

/**
 * Retry only what may succeed next time: the network or a 5xx. A 4xx is an answer, and a
 * response that breaks the contract is a bug; repeating either only delays the error state.
 */
function shouldRetry(failureCount: number, error: unknown): boolean {
  const transient = error instanceof ApiError && (error.status === 0 || error.status >= 500);
  return transient && failureCount < 2;
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, staleTime: 0 },
      mutations: { retry: false },
    },
  });
}

const AnnounceContext = createContext<(message: string) => void>(() => undefined);

/** Announces status changes to screen readers through one polite live region. */
export function useAnnounce(): (message: string) => void {
  return useContext(AnnounceContext);
}

export function Providers({ children, client }: { children: ReactNode; client?: QueryClient }) {
  const [queryClient] = useState(() => client ?? makeQueryClient());
  const [message, setMessage] = useState('');
  const announce = useCallback((next: string) => {
    // Re-announce an identical message by clearing first.
    setMessage('');
    requestAnimationFrame(() => {
      setMessage(next);
    });
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <AnnounceContext.Provider value={announce}>
        {children}
        <div aria-live="polite" role="status" className="sr-only" data-testid="announcer">
          {message}
        </div>
      </AnnounceContext.Provider>
    </QueryClientProvider>
  );
}
