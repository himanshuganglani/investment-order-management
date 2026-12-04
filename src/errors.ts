export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(404, "NOT_FOUND", message);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(400, "VALIDATION_ERROR", message, details);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(409, "CONFLICT", message);
  }
}

export class IdempotencyStoreCapacityError extends AppError {
  constructor() {
    super(
      503,
      "IDEMPOTENCY_STORE_FULL",
      "The process-local Idempotency-Key store is full; retry after expired keys are removed",
    );
  }
}

export class IdempotencyKeyReuseError extends AppError {
  constructor() {
    super(
      422,
      "IDEMPOTENCY_KEY_REUSED",
      "Idempotency-Key was already used with a different request body",
    );
  }
}
