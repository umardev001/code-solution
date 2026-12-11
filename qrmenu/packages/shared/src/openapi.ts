/** Builds an OpenAPI 3.1 document from the contract table (spec: "API contract (OpenAPI)"). */
import { z } from 'zod';
import { API_PREFIX, API_VERSION, ENDPOINTS, type Endpoint } from './contract.js';
import { ErrorResponseSchema, ERROR_HTTP_STATUS } from './schemas.js';
import { PERMISSION_MATRIX, type Permission } from './permissions.js';

type JsonObject = Record<string, unknown>;

function toSchema(schema: z.ZodType, io: 'input' | 'output'): JsonObject {
  const s = z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as JsonObject;
  delete s.$schema;
  return s;
}

function rolesFor(p: Endpoint['permission']): string[] {
  if (!p) return [];
  const list = (Array.isArray(p) ? p : [p]) as Permission[];
  const roles = new Set<string>();
  for (const perm of list) for (const r of PERMISSION_MATRIX[perm]) roles.add(r);
  return [...roles];
}

export function buildOpenApi(options: { includeTestOnly?: boolean } = {}): JsonObject {
  const paths: Record<string, JsonObject> = {};
  for (const e of ENDPOINTS as readonly Endpoint[]) {
    if (e.testOnly && !options.includeTestOnly) continue;
    const oaPath = e.path.replace(/:([a-zA-Z_]+)/g, '{$1}');
    const params: JsonObject[] = [];
    for (const m of e.path.matchAll(/:([a-zA-Z_]+)/g)) {
      params.push({ name: m[1], in: 'path', required: true, schema: { type: 'string' } });
    }
    if (e.query) {
      const qs = toSchema(e.query, 'input') as { properties?: Record<string, JsonObject>; required?: string[] };
      for (const [name, schema] of Object.entries(qs.properties ?? {})) {
        params.push({ name, in: 'query', required: qs.required?.includes(name) ?? false, schema });
      }
    }
    const op: JsonObject = {
      operationId: e.id,
      summary: e.summary,
      description: `Who: ${e.who}. Phase ${e.phase}.${e.testOnly ? ' TEST ONLY (QRMENU_TEST_API=1).' : ''}`,
      'x-auth': e.auth,
      'x-permission': e.permission ?? null,
      'x-roles': rolesFor(e.permission),
      parameters: params,
      responses: {
        [String(e.status ?? 200)]: {
          description: 'OK',
          content:
            e.responseKind === 'png'
              ? { 'image/png': { schema: { type: 'string', format: 'binary' } } }
              : e.responseKind === 'file'
                ? { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } }
                : {
                  'application/json': { schema: toSchema(e.response, 'output') },
                  ...(e.csv ? { 'text/csv': { schema: { type: 'string', description: 'with ?format=csv (UTF-8 with BOM, opens in Excel)' } } } : {}),
                },
        },
        default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    };
    if (e.auth === 'staff') op.security = [{ staffToken: [] }];
    if (e.auth === 'customer') op.security = [{ sessionToken: [] }];
    if (e.body) {
      op.requestBody = { required: true, content: { 'application/json': { schema: toSchema(e.body, 'input') } } };
    } else if (e.bodyKind === 'image') {
      op.requestBody = {
        required: true,
        content: Object.fromEntries(['image/jpeg', 'image/png', 'image/webp'].map((t) => [t, { schema: { type: 'string', format: 'binary', maxLength: 1048576 } }])),
      };
    } else if (e.bodyKind === 'file') {
      op.requestBody = { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } };
    }
    paths[oaPath] = { ...(paths[oaPath] ?? {}), [e.method.toLowerCase()]: op };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'IronicXsoft QR Menu API',
      version: API_VERSION,
      description:
        'Same contract for Version B (Node server on PC) and Version A (Ktor server inside the Android host app). ' +
        'Money is integer paisa, rates are basis points, ids are ULIDs, times are epoch ms. ' +
        'Errors: {"error":{"code":"ITEM_UNAVAILABLE","message":"..."}}. Live updates: WebSocket /ws.',
      'x-error-status': ERROR_HTTP_STATUS,
    },
    servers: [{ url: API_PREFIX }],
    components: {
      securitySchemes: {
        staffToken: { type: 'http', scheme: 'bearer', description: 'Token from POST /auth/login (12 hours)' },
        sessionToken: { type: 'http', scheme: 'bearer', description: 'Token from POST /public/session/join (this table + session only)' },
      },
      schemas: { Error: toSchema(ErrorResponseSchema, 'output') },
    },
    paths,
  };
}
