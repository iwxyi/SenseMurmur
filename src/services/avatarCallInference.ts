import type { generateResponse } from './aiClient';
import { logDeveloperDiagnostic } from './developerDiagnostics';
import { GenerationCancelledError } from './generationCancellation';

type Generate = typeof generateResponse;
export type CallInference = { phase: 'preview' | 'confirm'; candidate: CallCandidate };

// One utterance, one private provider stream. No callbacks into playback or
// persistence until the normal turn has rebuilt the exact same model request.
export class CallCandidate {
  private controller = new AbortController();
  readonly signal = this.controller.signal;
  private pending?: { key: string; result: Promise<string | undefined> };
  private prefix = '';
  private forward?: (raw: string) => void;
  private timer = setTimeout(() => this.cancel(), 5000);

  readonly text: string;
  constructor(text: string) { this.text = text; }

  cancel() {
    clearTimeout(this.timer);
    this.controller.abort();
    this.pending = undefined;
    this.prefix = '';
    this.forward = undefined;
  }

  async request(phase: CallInference['phase'], generate: Generate, ...args: Parameters<Generate>) {
    const [config, system, messages, stream, options] = args;
    // Kept only in this call's memory. Never log the request or credentials.
    const key = JSON.stringify([config, system, messages, options?.responseFormat, options?.aiUsage]);
    if (phase === 'preview') {
      this.signal.throwIfAborted();
      const result = generate(config, system, messages, raw => {
        if (this.signal.aborted) return;
        this.prefix = raw;
        this.forward?.(raw);
      }, { ...options, signal: this.signal }).catch((error: unknown) => {
        if (!this.signal.aborted) logDeveloperDiagnostic('avatar-call:preview-failed',
          { errorType: error instanceof Error ? error.name : 'unknown' }, 'debug', 'avatar-call');
        return undefined;
      });
      this.pending = { key, result };
      // Stop the preview before parsing, retries, tools or any application effects.
      throw new GenerationCancelledError();
    }
    const pending = this.pending;
    const match = pending?.key === key && !this.signal.aborted;
    logDeveloperDiagnostic('avatar-call:preview-match', { match }, 'debug', 'avatar-call');
    if (match) {
      clearTimeout(this.timer);
      this.pending = undefined;
      const abort = () => this.cancel();
      options?.signal?.addEventListener('abort', abort, { once: true });
      try {
        options?.signal?.throwIfAborted();
        this.forward = stream;
        if (this.prefix) stream?.(this.prefix);
        const result = await pending.result;
        options?.signal?.throwIfAborted();
        if (result !== undefined && !this.signal.aborted) return result;
      } finally {
        options?.signal?.removeEventListener('abort', abort);
        this.cancel();
      }
    } else this.cancel();
    options?.signal?.throwIfAborted();
    return generate(...args);
  }
}

export function expectedCallText(text: string) {
  return /[\p{P}]$/u.test(text) ? text : text + '。';
}
