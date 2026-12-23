import { Schema } from 'effect';

// The owner's Callers as `/api/callers` reads and changes them
// (docs/thread-store.md, "Managing Callers"). The chat page and the server
// share these shapes. No key, secret or hash is ever in one.

/** A Caller the owner paired. Its name is its identity. */
export const CallerView = Schema.Struct({
  name: Schema.String,
  status: Schema.Literals(['paired', 'revoked']),
  /** The tools it was granted, those Odin does not serve now included. */
  tools: Schema.Array(Schema.String),
  revision: Schema.Number,
  pairedAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  lastCalledAt: Schema.NullOr(Schema.String),
});
export type CallerView = typeof CallerView.Type;

/** A pairing request that waits for the owner. */
export const PairingRequest = Schema.Struct({
  id: Schema.String,
  /** The name the session proposed. */
  name: Schema.String,
  code: Schema.String,
  requestedAt: Schema.String,
  expiresAt: Schema.String,
});
export type PairingRequest = typeof PairingRequest.Type;

/** What `GET /api/callers` answers, and `POST /api/callers` after a change. */
export const CallersView = Schema.Struct({
  callers: Schema.Array(CallerView),
  waiting: Schema.Array(PairingRequest),
  /** The tools Odin serves now, which a Caller can be granted. */
  tools: Schema.Array(Schema.String),
});
export type CallersView = typeof CallersView.Type;

const tools = Schema.Array(Schema.String);

/** A change the owner makes to their Callers. */
export const CallerChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal('approve'),
    id: Schema.String,
    name: Schema.String,
    tools,
    /** The revision of the Caller the page showed under this name, or null when it showed none. */
    replaces: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({ action: Schema.Literal('decline'), id: Schema.String }),
  Schema.Struct({
    action: Schema.Literal('tools'),
    name: Schema.String,
    /** The revision the owner edited, so a change made elsewhere since is not overwritten. */
    revision: Schema.Number,
    tools,
  }),
  Schema.Struct({ action: Schema.Literal('revoke'), name: Schema.String }),
]);
export type CallerChange = typeof CallerChange.Type;
