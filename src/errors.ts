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
 * How a person hears an error: an entry of the message catalogue, or words that are written already,
 * by the workspace itself or in one language. Without it they hear what the code means, and nothing of the inside.
 */
export type Say = { entry: string; values?: Record<string, string | number> } | { words: string; lang?: string };

/**
 * The one error shape every entrance returns. code is for machines, message for people, hint says what to do next.
 * refused means a rule of the workspace says no, so trying again will not help. conflict means it changed after it was read.
 */
export class ObantoError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly details: unknown;
  /** Goes along whenever an error is wrapped in another, so that it reaches the page. */
  readonly say: Say | undefined;
  /** For a broken rule: the tables it added up or looked into. Rows that come before may change the answer. */
  tables?: string;

  constructor(code: ErrorCode, message: string, hint?: string, details?: unknown, say?: Say) {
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

export const fail = (code: ErrorCode, message: string, hint?: string, details?: unknown, say?: Say): never => {
  throw new ObantoError(code, message, hint, details, say);
};

/** A refusal in words the workspace itself wrote for this case, such as the message of a rule. */
export const refuse = (message: string, hint?: string): never => fail("refused", message, hint, undefined, { words: message });

/** An error a person can meet on a page, by its entry in the catalogue without "error_". Programs read this message. */
export const failTo = (name: string, code: ErrorCode, message: string, hint?: string, values?: Record<string, string | number>): never => fail(code, message, hint, undefined, { entry: `error_${name}`, ...(values ? { values } : {}) });
