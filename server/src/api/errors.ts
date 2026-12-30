import type { ApiErrorCode } from "../../../shared/src/api.ts";

/** An answer that says no. The interface translates the code; nothing internal is ever sent. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: Readonly<Record<string, string | number>>;
  constructor(status: number, code: ApiErrorCode, details: Record<string, string | number> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
