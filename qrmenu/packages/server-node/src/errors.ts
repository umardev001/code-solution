import { ERROR_HTTP_STATUS, type ErrorCode } from '@qrmenu/shared';

/** Error with an API error code; rendered as {"error":{"code","message","details"}}. */
export class ApiError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.status = ERROR_HTTP_STATUS[code];
  }
}

export const notFound = (what: string) => new ApiError('NOT_FOUND', `${what} not found`);
