/**
 * The parts of the browser's `Request` that React Router reads when it changes page. jsdom has no
 * `Request`, and Node's own does not accept jsdom's abort signals.
 */
export class RequestStub {
  readonly url: string;
  readonly method: string;
  readonly signal: AbortSignal | null | undefined;

  constructor(url: string | URL, init: RequestInit = {}) {
    this.url = String(url);
    this.method = init.method ?? "GET";
    this.signal = init.signal;
  }
}
