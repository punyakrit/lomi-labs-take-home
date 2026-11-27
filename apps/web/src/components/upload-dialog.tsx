'use client';

import type { DocumentDetail } from '@lomi/contracts';
import * as Dialog from '@radix-ui/react-dialog';
import { useId, useState, type SubmitEvent } from 'react';

import { ApiError } from '../lib/api.ts';
import { useAddVersion, useCreateDocument } from '../lib/queries.ts';
import { Button } from './ui.tsx';

export type UploadTarget =
  | { readonly kind: 'document' }
  | {
      readonly kind: 'version';
      readonly documentId: string;
      readonly title: string;
      readonly nextNumber: number;
    };

const TYPES = [
  { value: 'invoice', label: 'Invoice' },
  { value: 'lease', label: 'Lease' },
  { value: 'market_report', label: 'Market report' },
] as const;

export function UploadDialog({
  target,
  triggerLabel,
  triggerVariant = 'primary',
  onUploaded,
}: {
  target: UploadTarget;
  triggerLabel: string;
  triggerVariant?: 'primary' | 'secondary';
  onUploaded?: (document: DocumentDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant={triggerVariant}>{triggerLabel}</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40" />
        <Dialog.Content className="fixed left-1/2 top-[12vh] z-50 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 rounded-lg border border-rule bg-white p-6 shadow-lg">
          {open ? (
            <UploadForm
              target={target}
              onDone={(document) => {
                setOpen(false);
                onUploaded?.(document);
              }}
            />
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function UploadForm({
  target,
  onDone,
}: {
  target: UploadTarget;
  onDone: (document: DocumentDetail) => void;
}) {
  const ids = { type: useId(), title: useId(), file: useId(), fileHint: useId(), error: useId() };
  const [file, setFile] = useState<File | null>(null);
  const [type, setType] = useState<string>('invoice');
  const [title, setTitle] = useState('');
  const [clientError, setClientError] = useState<string | null>(null);
  const create = useCreateDocument();
  const addVersion = useAddVersion(target.kind === 'version' ? target.documentId : '');
  const mutation = target.kind === 'document' ? create : addVersion;
  const serverError =
    mutation.error instanceof ApiError
      ? mutation.error.message
      : mutation.error === null
        ? null
        : 'The upload failed. Try again.';
  const error = clientError ?? serverError;

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (file === null) {
      setClientError('Choose a PDF file.');
      return;
    }
    if (!/\.pdf$/iu.test(file.name) && file.type !== 'application/pdf') {
      setClientError('The file must be a PDF.');
      return;
    }
    setClientError(null);
    const form = new FormData();
    if (target.kind === 'document') {
      form.append('type', type);
      const trimmed = title.trim();
      if (trimmed !== '') form.append('title', trimmed);
    }
    form.append('file', file, file.name);
    mutation.mutate(form, { onSuccess: onDone });
  }

  return (
    <form onSubmit={submit} noValidate aria-describedby={error === null ? undefined : ids.error}>
      <Dialog.Title className="text-lg font-medium">
        {target.kind === 'document'
          ? 'Upload a document'
          : `Upload version ${String(target.nextNumber)}`}
      </Dialog.Title>
      <Dialog.Description className="mt-1 text-muted">
        {target.kind === 'document'
          ? 'Its values are extracted in the background; you can review them in a few seconds.'
          : `A revised PDF of “${target.title}”. Reviews of values whose evidence is unchanged carry over.`}
      </Dialog.Description>

      <div className="mt-5 space-y-4">
        {target.kind === 'document' ? (
          <>
            <div>
              <label htmlFor={ids.type} className="block text-xs font-medium">
                Document type
              </label>
              <select
                id={ids.type}
                name="type"
                value={type}
                onChange={(event) => {
                  setType(event.target.value);
                }}
                className="mt-1 block w-full rounded border border-rule-strong bg-white px-2 py-1.5"
              >
                {TYPES.map((type) => (
                  <option key={type.value} value={type.value}>
                    {type.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={ids.title} className="block text-xs font-medium">
                Title{' '}
                <span className="font-normal text-muted">
                  (optional, defaults to the file name)
                </span>
              </label>
              <input
                id={ids.title}
                name="title"
                maxLength={200}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                }}
                className="mt-1 block w-full rounded border border-rule-strong px-2 py-1.5"
              />
            </div>
          </>
        ) : null}
        <div>
          <label htmlFor={ids.file} className="block text-xs font-medium">
            PDF file
          </label>
          <input
            id={ids.file}
            name="file"
            type="file"
            accept="application/pdf,.pdf"
            aria-describedby={ids.fileHint}
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0] ?? null);
              setClientError(null);
            }}
            className="mt-1 block w-full text-sm file:mr-3 file:rounded file:border file:border-rule-strong file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium"
          />
          <p id={ids.fileHint} className="mt-1 text-xs text-muted">
            A PDF with a text layer, up to 10 MB.
          </p>
        </div>
      </div>

      {error === null ? null : (
        <p
          id={ids.error}
          role="alert"
          className="mt-4 rounded bg-failed-tint px-3 py-2 text-failed"
        >
          {error}
        </p>
      )}

      <div className="mt-6 flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button variant="secondary">Cancel</Button>
        </Dialog.Close>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Uploading…' : 'Upload'}
        </Button>
      </div>
    </form>
  );
}
