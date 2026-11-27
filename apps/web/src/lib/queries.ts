'use client';

import type { DocumentDetail, ReviewedValue, ReviewRequest, VersionDetail } from '@lomi/contracts';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { api, ApiError } from './api.ts';

/** Poll interval while something is queued or extracting (ADR 0012). */
export const POLL_MS = 2_000;

const ACTIVE = new Set(['queued', 'extracting']);
export const isActive = (status: string) => ACTIVE.has(status);

export const keys = {
  documents: ['documents'] as const,
  document: (id: string) => ['document', id] as const,
  version: (id: string, number: number) => ['document', id, 'version', number] as const,
};

/** The list; polls only while some document is queued or extracting. */
export function useDocuments() {
  return useQuery({
    queryKey: keys.documents,
    queryFn: () => api.listDocuments(),
    refetchInterval: (query) =>
      query.state.data?.documents.some((document) => isActive(document.status)) === true
        ? POLL_MS
        : false,
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: keys.document(id),
    queryFn: () => api.getDocument(id),
    refetchInterval: (query) =>
      query.state.data !== undefined && isActive(query.state.data.status) ? POLL_MS : false,
  });
}

/** One version with its text and values; polls only while its run is queued or extracting. */
export function useVersion(id: string, number: number | undefined) {
  return useQuery({
    queryKey: keys.version(id, number ?? 0),
    queryFn: () => api.getVersion(id, number ?? 0),
    enabled: number !== undefined,
    refetchInterval: (query) =>
      query.state.data !== undefined && isActive(query.state.data.status) ? POLL_MS : false,
  });
}

function refreshDocument(client: QueryClient, document: DocumentDetail) {
  client.setQueryData(keys.document(document.id), document);
  void client.invalidateQueries({ queryKey: keys.documents });
}

export function useCreateDocument() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (form: FormData) => api.createDocument(form),
    onSuccess: (document) => {
      refreshDocument(client, document);
    },
  });
}

export function useAddVersion(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (form: FormData) => api.addVersion(id, form),
    onSuccess: (document) => {
      refreshDocument(client, document);
    },
  });
}

export function useRetry() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.retry(id),
    onSuccess: (document) => {
      refreshDocument(client, document);
      void client.invalidateQueries({
        queryKey: keys.version(document.id, document.currentVersion.number),
      });
    },
  });
}

/** Replaces one value inside a cached version, keeping the version's other values. */
function storeValue(client: QueryClient, value: ReviewedValue) {
  client.setQueryData<VersionDetail>(
    keys.version(value.documentId, value.versionNumber),
    (version) => {
      if (version === undefined) return version;
      const { documentId: _d, versionNumber: _n, isCurrent: _c, ...plain } = value;
      return {
        ...version,
        values: version.values.map((existing) => (existing.id === value.id ? plain : existing)),
      };
    },
  );
}

/**
 * Appends a review. On success and on REVIEW_CONFLICT the server returns the value as it is
 * now, which replaces the cached one; VERSION_NOT_CURRENT refreshes the document so the page can
 * say which version is current. The caller keeps the reviewer's input in every case.
 */
export function useReview(documentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ valueId, request }: { valueId: string; request: ReviewRequest }) =>
      api.review(valueId, request),
    onSuccess: ({ value }) => {
      storeValue(client, value);
      void client.invalidateQueries({ queryKey: keys.document(documentId), exact: true });
      void client.invalidateQueries({ queryKey: keys.documents });
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (error.conflict !== null) storeValue(client, error.conflict);
      if (error.code === 'VERSION_NOT_CURRENT' || error.code === 'REVIEW_CONFLICT') {
        void client.invalidateQueries({ queryKey: keys.document(documentId), exact: true });
      }
    },
  });
}
