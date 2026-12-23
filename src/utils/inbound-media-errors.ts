/** Inbound media above the archive limit: permanent, so the job must be acked, not retried. */
export class InboundMediaTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Inbound media exceeds ${maxBytes} bytes`);
    this.name = 'InboundMediaTooLargeError';
  }
}
