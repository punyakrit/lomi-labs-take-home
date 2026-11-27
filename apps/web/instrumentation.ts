/** Runs once when the server starts: fail fast on a bad API_URL instead of on the first request. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { webConfig } = await import('./src/server/config.ts');
  webConfig();
}
