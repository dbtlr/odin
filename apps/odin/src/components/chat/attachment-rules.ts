import type { Exchange, ThreadSummary, TranscriptEntry } from '@odin/core';
import type { ExchangeAttachment } from './attachments-stand-in.ts';

export * from './attachments-stand-in.ts';

// The chat view's attachment fields (docs/thread-store.md, "The live Thread
// list and transcript"), until `@odin/core` carries them on its own types.
export type AttachedExchange = Exchange & {
  readonly attachments: ReadonlyArray<ExchangeAttachment>;
};
export type AttachedEntry = TranscriptEntry & AttachedExchange;
export type AttachedSummary = ThreadSummary & {
  readonly titleFromAttachment: boolean;
  readonly latest: AttachedExchange;
};
