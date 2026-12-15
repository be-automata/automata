/**
 * What to log for a caught error: the underlying cause when there is one
 * (drizzle wraps the Postgres error, and its own message is the SQL text and
 * parameters), with the driver's error code. Never the error object itself: a
 * Slack client error can carry the request, and with it the bot token.
 */
export function describeError(error: unknown): string {
  const cause =
    error instanceof Error && error.cause instanceof Error
      ? error.cause
      : error;
  if (!(cause instanceof Error)) {
    return String(cause);
  }
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string"
    ? `${cause.message} (${code})`
    : cause.message;
}
