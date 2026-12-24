/**
 * Error text that is safe for logs and alerts: the innermost cause, without query parameters.
 * Drizzle's "Failed query: ... params: ..." message carries the row being written, message text included.
 */
export function safeErrorMessage(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error && current.cause instanceof Error; depth++) {
    current = current.cause;
  }
  const message = current instanceof Error ? current.message : String(current);
  return (message.split(/\bparams:/, 1)[0] ?? '').trimEnd();
}
