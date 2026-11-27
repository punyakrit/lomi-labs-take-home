/** Builds a multipart/form-data body with the platform FormData encoder, for `app.inject`. */
export async function multipartBody(
  fields: Readonly<Record<string, string>>,
  file?: { name: string; content: Uint8Array<ArrayBuffer> | string; field?: string },
): Promise<{ payload: Buffer; headers: Record<string, string> }> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  if (file !== undefined) {
    form.append(
      file.field ?? 'file',
      new Blob([file.content], { type: 'application/pdf' }),
      file.name,
    );
  }
  const request = new Request('http://localhost/', { method: 'POST', body: form });
  return {
    payload: Buffer.from(await request.arrayBuffer()),
    headers: { 'content-type': request.headers.get('content-type') ?? '' },
  };
}

export const pdfBytes = (label: string) => new TextEncoder().encode(`%PDF-1.7\n${label}\n%%EOF`);
