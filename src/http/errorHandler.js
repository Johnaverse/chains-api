/**
 * The error answers every listener of this service gives: a 4xx says what was wrong with the
 * request, a 5xx is logged in full and answered with a generic message, so no stack, file path
 * or database query reaches a client.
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
}
