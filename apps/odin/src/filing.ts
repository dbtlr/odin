import { Schema } from 'effect';

const topic = { topicId: Schema.NonEmptyString, revision: Schema.NonEmptyString };
const destination = Schema.NullOr(Schema.NonEmptyString);
export const FilingEdit = Schema.Union([
  Schema.Struct({ action: Schema.Literal('create'), name: Schema.String }),
  Schema.Struct({ action: Schema.Literal('rename'), ...topic, name: Schema.String }),
  Schema.Struct({ action: Schema.Literal('remove'), ...topic }),
  Schema.Struct({
    action: Schema.Literal('pin'),
    threadId: Schema.NonEmptyString,
    pinned: Schema.Boolean,
  }),
  Schema.Struct({ action: Schema.Literal('settle'), threadId: Schema.NonEmptyString }),
  Schema.Struct({
    action: Schema.Literal('return'),
    threadId: Schema.NonEmptyString,
    autoSettledSequence: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
  Schema.Struct({
    action: Schema.Literal('move'),
    threadId: Schema.NonEmptyString,
    from: destination,
    topicId: destination,
  }),
  Schema.Struct({
    action: Schema.Literal('renameThread'),
    threadId: Schema.NonEmptyString,
    title: Schema.String,
  }),
]);
export type FilingEdit = typeof FilingEdit.Type;
