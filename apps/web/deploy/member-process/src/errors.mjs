/** A deployment failure with a stable machine code; messages never include credentials or member data. */
export class MemberProcessError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'MemberProcessError';
    this.code = code;
  }
}

export function fail(code, message, options) {
  throw new MemberProcessError(code, message, options);
}
