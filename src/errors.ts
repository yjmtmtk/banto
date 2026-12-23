const STATUS = {
  invalid: 422,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  refused: 409,
  too_many: 429,
  too_large: 413,
  internal: 500,
} as const;

export type ErrorCode = keyof typeof STATUS;

/**
 * すべての入口が同じ形で返すエラー。code は機械、message は人、hint は次の一手を伝える。
 * refused は「業務の決まりに反する」、conflict は「読んだ後に変わった」。前者は再試行しても通らない。
 */
export class BantoError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, hint?: string, details?: unknown) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.details = details;
  }

  get status(): number {
    return STATUS[this.code];
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.hint ? { hint: this.hint } : {}),
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }
}

export const fail = (code: ErrorCode, message: string, hint?: string, details?: unknown): never => {
  throw new BantoError(code, message, hint, details);
};
