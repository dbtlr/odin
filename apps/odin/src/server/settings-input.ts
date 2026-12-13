import { checkColor, PhraseLists } from '@odin/core';
import type { AgentSection, OdinConfig } from '@odin/core';
import { Effect, Schema } from 'effect';
import { uploadedAvatar } from './avatar-upload.ts';
import { listModels, Refused } from './model-list.ts';
import { phraseProblem, savedPhrases } from '../status-phrases.ts';
import type { SavedSettings } from './settings-store.ts';

const changes = Schema.Union([
  Schema.Struct({
    section: Schema.Literal('model'),
    revision: Schema.String,
    value: Schema.Struct({ provider: Schema.NonEmptyString, model: Schema.NonEmptyString }),
  }),
  Schema.Struct({
    section: Schema.Literal('identity'),
    revision: Schema.String,
    value: Schema.Struct({
      name: Schema.String,
      color: Schema.String,
      image: Schema.optionalKey(Schema.String),
    }),
  }),
  Schema.Struct({
    section: Schema.Literal('instructions'),
    revision: Schema.String,
    value: Schema.String,
  }),
  Schema.Struct({
    section: Schema.Literal('phrases'),
    revision: Schema.String,
    value: PhraseLists,
  }),
]);
const decode = Schema.decodeUnknownEffect(changes, { onExcessProperty: 'error' });

export function readEdit(request: Request) {
  return Effect.gen(function* () {
    const bad = new Refused({
      message: 'Invalid settings. Check the section and its fields, then try again.',
    });
    if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      return yield* bad;
    }
    const input: unknown = yield* Effect.tryPromise({
      try: () => request.json(),
      catch: () => bad,
    });
    return yield* decode(input).pipe(Effect.mapError(() => bad));
  });
}

export function validate(
  edit: typeof changes.Type,
  saved: SavedSettings,
  config: OdinConfig,
): Effect.Effect<AgentSection, Refused> {
  return Effect.gen(function* () {
    switch (edit.section) {
      case 'model': {
        const { provider, model } = edit.value;
        const unchanged = ' The saved model is still ' + saved.model.model + '.';
        const ids = yield* listModels(config, provider).pipe(
          Effect.mapError(
            (error) => new Refused({ field: 'provider', message: error.message + unchanged }),
          ),
        );
        if (!ids.includes(model)) {
          return yield* new Refused({
            field: 'model',
            message: provider + ' no longer lists this model. Choose another.' + unchanged,
          });
        }
        return { kind: 'model', value: { provider, model, checkedAt: new Date().toISOString() } };
      }
      case 'identity': {
        const { name, image } = edit.value;
        const color = edit.value.color.trim();
        if (!name.trim()) {
          return yield* new Refused({
            field: 'name',
            message: 'Enter a name. The saved name is unchanged.',
          });
        }
        const checked = checkColor(color);
        if (checked._tag === 'Warning') {
          return yield* new Refused({
            field: 'color',
            message:
              'Use a darker three- or six-digit hex color such as #3B32C4. The saved color is unchanged.',
          });
        }
        if (image !== undefined && !uploadedAvatar(image)) {
          return yield* new Refused({
            field: 'image',
            message: 'Choose a PNG, JPEG or WebP image up to 1 MiB. The saved image is unchanged.',
          });
        }
        const value =
          image === undefined
            ? { ...saved.identity, name: name.trim(), color }
            : { name: name.trim(), color, image };
        return { kind: edit.section, value };
      }
      case 'instructions':
        if (!edit.value.trim()) {
          return yield* new Refused({
            field: 'instructions',
            message: 'Enter instructions. The previous instructions are still in use.',
          });
        }
        return { kind: edit.section, value: edit.value };
      case 'phrases':
        for (const [field, items] of Object.entries(edit.value)) {
          if (items.some(phraseProblem)) {
            return yield* new Refused({
              field,
              message:
                'Shorten each phrase to 30 characters or fewer. Your saved phrases are unchanged.',
            });
          }
        }
        return { kind: edit.section, value: savedPhrases(edit.value) };
    }
  });
}
