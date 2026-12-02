export type ImportProblem = "type" | "size" | "read" | "word" | "password";

/** Why a file cannot be imported. */
export class ImportError extends Error {
  constructor(readonly problem: ImportProblem) {
    super(problem);
  }
}
