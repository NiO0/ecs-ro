/** An answer that isn't "it worked": a status code, a message for the person, and maybe details. */
export class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
