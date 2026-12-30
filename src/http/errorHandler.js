import ajvErrors from 'ajv-errors';

/**
 * Map a JSON Schema validation failure into the project's `{ error: ... }`
 * envelope.
 *
 * Preferred path: schemas declare per-keyword messages via `errorMessage`
 * (ajv-errors). When that's present, ajv emits a synthetic error with
 * `keyword: 'errorMessage'` and the schema-author's message in `.message`.
 * For schemas that haven't been migrated yet, fall through to a generic
 * "Invalid {dataVar}" string. Routes can override on a per-route basis.
 */
export function formatSchemaValidationError(errors, dataVar) {
  // Prefer the route-author's `errorMessage` when present.
  const authored = errors.find(e => e.keyword === 'errorMessage' && typeof e.message === 'string');
  if (authored) {
    const err = new Error(authored.message);
    err.statusCode = 400;
    return err;
  }
  // additionalProperties needs the offending name interpolated; route
  // authors can't put `${...}` in their schema string, so handle here.
  const extra = errors.find(e => e.keyword === 'additionalProperties');
  if (extra) {
    const where = dataVar === 'querystring' ? 'query parameter' : 'field';
    const err = new Error(`Unknown ${where}: "${extra.params.additionalProperty}"`);
    err.statusCode = 400;
    return err;
  }
  const first = errors[0];
  const err = new Error(first.message || `Invalid ${dataVar}`);
  err.statusCode = 400;
  return err;
}

/**
 * How every listener of this service validates a request (SERVICE-CONTRACT §6): an unknown
 * query parameter or field is a 400, never dropped in silence (Fastify's default removes it),
 * and the failure is worded by formatSchemaValidationError.
 */
export function validationOptions() {
  return {
    schemaErrorFormatter: formatSchemaValidationError,
    ajv: {
      customOptions: {
        removeAdditional: false,
        useDefaults: true,
        coerceTypes: 'array',
        allErrors: true   // required for ajv-errors to inspect all violations
      },
      plugins: [ajvErrors]
    }
  };
}

/**
 * The error answers every listener of this service gives, all as {error, message?}: a 4xx says
 * what was wrong with the request, a 5xx is logged in full and answered with a generic message,
 * so no stack, file path or database query reaches a client, and an unknown path is a 404 in
 * the same shape.
 */
export function registerErrorHandler(fastify) {
  fastify.setErrorHandler((error, _request, reply) => {
    // 4xx: validation errors are safe to surface to clients.
    if (error.validation || error.statusCode === 400) {
      return reply.code(400).send({ error: error.message });
    }
    // 5xx: log full detail server-side, return generic message to client.
    // Prevents leaking internal stack/file paths and database queries.
    const statusCode = error.statusCode || 500;
    fastify.log.error(error);
    if (statusCode >= 500) {
      return reply.code(statusCode).send({ error: 'Internal Server Error' });
    }
    return reply.code(statusCode).send({ error: error.message || 'Error' });
  });

  // A path this listener does not serve, in the same envelope (SERVICE-CONTRACT §5: without
  // this Fastify's own {statusCode, error, message} answers every 404). With an admin port
  // that is what the public port says for the operator's routes.
  fastify.setNotFoundHandler((request, reply) => reply.code(404).send({
    error: 'Not found',
    message: `Route ${request.method}:${request.url.split('?')[0]} not found`
  }));
}
