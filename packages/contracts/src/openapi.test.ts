import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';

import { API_OPERATIONS, buildOpenApiDocument } from './openapi.ts';

const document = buildOpenApiDocument({ version: '1.2.3' });

/** Every `$ref` string anywhere in the document. */
function refs(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(refs);
  if (node === null || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) =>
    key === '$ref' && typeof value === 'string' ? [value] : refs(value),
  );
}

describe('buildOpenApiDocument', () => {
  it('is a valid OpenAPI 3.1 document according to the official schema', async () => {
    const validator = new Validator();
    // Validated as served: the JSON text the API returns.
    const served = JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
    const result = await validator.validate(served);
    expect(result.errors ?? []).toEqual([]);
    expect(result.valid).toBe(true);
    expect(validator.version).toBe('3.1');
  });

  it('resolves every reference to a component schema', () => {
    const schemas = Object.keys(document.components.schemas);
    const targets = new Set(refs(document));
    expect(targets.size).toBeGreaterThan(5);
    for (const target of targets) {
      expect(target).toMatch(/^#\/components\/schemas\//u);
      expect(schemas).toContain(target.replace('#/components/schemas/', ''));
    }
  });

  it('describes every operation once, with a unique operation id', () => {
    const operations = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item).map(([method, operation]) => ({ path, method, operation })),
    );
    expect(operations.map(({ method, path }) => `${method.toUpperCase()} ${path}`).sort()).toEqual(
      API_OPERATIONS.map((operation) => `${operation.method} ${operation.path}`).sort(),
    );
    const ids = operations.map(({ operation }) => operation.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('documents the review endpoint with its conflicts and the sequence it needs', () => {
    const review = document.paths['/values/{id}/review']?.post;
    expect(review?.requestBody?.content['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/ReviewRequest',
    });
    expect(Object.keys(review?.responses ?? {}).sort()).toEqual([
      '200',
      '201',
      '400',
      '404',
      '409',
      '429',
    ]);
    expect(document.components.schemas.ReviewRequest).toMatchObject({
      oneOf: expect.any(Array) as unknown,
    });
    expect(JSON.stringify(document.components.schemas.ReviewRequest)).toContain('expectedSequence');
  });

  it('documents the rate limit on every write that can be abused, with Retry-After', () => {
    const writes = [
      document.paths['/documents']?.post,
      document.paths['/documents/{id}/versions']?.post,
      document.paths['/documents/{id}/retry']?.post,
      document.paths['/values/{id}/review']?.post,
    ];
    for (const operation of writes) {
      expect(operation?.responses['429']).toMatchObject({
        headers: { 'Retry-After': expect.any(Object) as unknown },
      });
    }
    expect(document.paths['/documents']?.get?.responses['429']).toBeUndefined();
  });

  it('carries the API version and no JSON Schema $id or $schema in components', () => {
    expect(document.openapi).toBe('3.1.0');
    expect(document.info.version).toBe('1.2.3');
    for (const schema of Object.values(document.components.schemas)) {
      expect(schema).not.toHaveProperty('$id');
      expect(schema).not.toHaveProperty('$schema');
    }
  });
});
