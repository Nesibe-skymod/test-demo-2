export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = "AppError";
  }
}

export class ManualInterventionRequiredError extends AppError {
  constructor(message: string) {
    super(message, "MANUAL_INTERVENTION_REQUIRED");
    this.name = "ManualInterventionRequiredError";
  }
}

export class UnsupportedCommandError extends AppError {
  constructor(message: string) {
    super(message, "UNSUPPORTED_COMMAND");
    this.name = "UnsupportedCommandError";
  }
}
