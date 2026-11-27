import swagger, { type StaticDocumentSpec } from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { API_OPERATIONS, buildOpenApiDocument } from '@lomi/contracts';
import type { FastifyInstance } from 'fastify';

/** The docs page (Swagger UI, assets served from the package, no CDN) lives under this prefix. */
export const DOCS_PREFIX = '/docs';

/** "METHOD /path/:param" for every operation in the OpenAPI document. */
const DOCUMENTED = new Set(
  API_OPERATIONS.map(
    (operation) => `${operation.method} ${operation.path.replaceAll(/\{(\w+)\}/gu, ':$1')}`,
  ),
);

/**
 * Makes registering a route the OpenAPI document does not describe an error, so the document
 * and the server cannot drift apart: an undocumented route fails every test that builds the app.
 * Fastify's automatic HEAD routes and the docs page's own routes are exempt.
 */
export function rejectUndocumentedRoutes(app: FastifyInstance): void {
  app.addHook('onRoute', (route) => {
    if (route.url === DOCS_PREFIX || route.url.startsWith(`${DOCS_PREFIX}/`)) return;
    for (const method of [route.method].flat()) {
      if (method === 'HEAD') continue;
      if (!DOCUMENTED.has(`${method} ${route.url}`)) {
        throw new Error(
          `${method} ${route.url} is not described in the OpenAPI document (packages/contracts/src/openapi.ts)`,
        );
      }
    }
  });
}

/** Serves the OpenAPI 3.1 document at /openapi.json and the docs page at /docs. */
export async function registerOpenApi(
  app: FastifyInstance,
  { version }: { version: string },
): Promise<void> {
  const document = buildOpenApiDocument({ version });
  await app.register(swagger, {
    mode: 'static',
    // The plugin's types predate OpenAPI 3.1; static mode serves the object unchanged.
    specification: { document: document as unknown as StaticDocumentSpec['document'] },
  });
  await app.register(swaggerUi, { routePrefix: DOCS_PREFIX, staticCSP: true });
  app.get('/openapi.json', () => document);
}
