export class InvalidError extends Error {
  readonly details: string[];
  constructor(details: string[]) {
    super(details.join("; "));
    this.details = details;
  }
}

export class UnauthorizedError extends Error {}

export class ForbiddenError extends Error {}

export class NotFoundError extends Error {}

export class ConflictError extends Error {}
