/** Liveness for container health checks. Does not call the API: web stays up if the API is down. */
export function GET(): Response {
  return Response.json({ status: 'ok' });
}
