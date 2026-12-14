// The errors calendar-axi reports: a code, a message, hints that say how to fix the call,
// and the process exit code. Exit 2 is bad input (as in lease-axi); 3 is "no such entry".

type ErrorCode =
  | "VALIDATION_ERROR"
  | "ID_EXISTS"
  | "NOT_FOUND"
  | "INVALID_ENTRY"
  | "STORE_ERROR"
  | "CONFIG_ERROR";

const EXIT: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_ERROR: 2,
  ID_EXISTS: 2,
  INVALID_ENTRY: 2,
  NOT_FOUND: 3,
  STORE_ERROR: 1,
  CONFIG_ERROR: 1,
};

export class CalendarError extends Error {
  readonly code: ErrorCode;
  readonly hints: readonly string[];

  constructor(code: ErrorCode, message: string, hints: readonly string[] = []) {
    super(message);
    this.name = "CalendarError";
    this.code = code;
    this.hints = hints;
  }
}

export const badInput = (message: string, ...hints: string[]): CalendarError =>
  new CalendarError("VALIDATION_ERROR", message, hints);

export const exitCodeOf = (error: CalendarError): number => EXIT[error.code];
