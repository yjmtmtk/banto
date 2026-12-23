export const STATUS = {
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
 * The one error shape every entrance returns. code is for machines, message for people, hint says what to do next.
 * refused means a rule of the workspace says no, so trying again will not help. conflict means it changed after it was read.
 */
export class BantoError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly details: unknown;
  /** Set when a person can meet this on a page: the entry of the message catalogue, without "error_". */
  readonly say: string | undefined;
  /** For a broken rule: the tables it added up or looked into. Rows that come before may change the answer. */
  tables?: string;

  constructor(code: ErrorCode, message: string, hint?: string, details?: unknown, say?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.details = details;
    this.say = say;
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

/** An error a person can meet on a page. They read it in their own language; programs read this message. */
export const failTo = (say: string, code: ErrorCode, message: string, hint?: string): never => {
  throw new BantoError(code, message, hint, undefined, say);
};
