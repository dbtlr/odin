import type { VisiblePart } from '@odin/core/visible-text';
import { visibleParts } from '@odin/core/visible-text';
import { Button } from '@ui-sdk/react/button';
import { Schema } from 'effect';
import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { shownValue } from './argument-text.ts';
import type { ValueLine } from './argument-text.ts';
import { Chevron } from './chevron.tsx';

/** Text with each character the owner could not see drawn as its code point (DESIGN.md, "Complete arguments"). */
export function VisibleText({ parts }: { readonly parts: ReadonlyArray<VisiblePart> }) {
  // Parts have no identity of their own: they are positions in one unchanging text.
  return parts.map((part, at) =>
    'code' in part ? (
      <span key={at} className="unseen">
        {part.code}
      </span>
    ) : (
      <Fragment key={at}>{part.text}</Fragment>
    ),
  );
}

/** An argument's name, which breaks after `_`, `-` or `.` before anywhere else. */
function ArgumentName({ name }: { readonly name: string }) {
  if (name === '') {
    return <code>&quot;&quot;</code>;
  }
  return visibleParts(name, 'name').map((part, at) =>
    'code' in part ? (
      <VisibleText key={at} parts={[part]} />
    ) : (
      part.text.split(/(?<=[_.-])/u).map((piece, index) => (
        <Fragment key={`${at}-${index}`}>
          {index > 0 && <wbr />}
          {piece}
        </Fragment>
      ))
    ),
  );
}

function JsonLines({ lines }: { readonly lines: ReadonlyArray<ValueLine> }) {
  return (
    <code className="json-block">
      {lines.map(({ indent, parts }, at) => (
        <span key={at} style={{ paddingLeft: `${indent + 2}ch` }}>
          <VisibleText parts={parts} />
        </span>
      ))}
    </code>
  );
}

function Argument({ name, value }: { readonly name: string; readonly value: Schema.Json }) {
  const id = useId();
  const term = useRef<HTMLElement>(null);
  const [opened, setOpened] = useState(false);
  const wasOpened = useRef(false);
  const { kind, whole, cut } = shownValue(value);
  const lines = opened || cut === undefined ? whole : cut.shown;
  // Closing a tall value would leave the owner somewhere past it.
  useLayoutEffect(() => {
    if (wasOpened.current && !opened) {
      term.current?.scrollIntoView({ block: 'nearest' });
    }
    wasOpened.current = opened;
  }, [opened]);
  return (
    <>
      <dt ref={term} id={id}>
        <ArgumentName name={name} />
      </dt>
      <dd>
        {kind === 'block' ? (
          <JsonLines lines={lines} />
        ) : kind === 'chip' ? (
          <code>
            <VisibleText parts={lines[0]?.parts ?? []} />
          </code>
        ) : (
          <p className="argument-text">
            <VisibleText parts={lines[0]?.parts ?? []} />
          </p>
        )}
        {cut !== undefined && (
          <Button
            className="argument-more"
            aria-expanded={opened}
            aria-describedby={id}
            onClick={() => setOpened(!opened)}
          >
            {opened ? 'Show less' : cut.label}
            <Chevron />
          </Button>
        )}
      </dd>
    </>
  );
}

const decodeArguments = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject));

/**
 * Every argument of a call, in the proposal's grid. `argumentsText` is the
 * JSON object the call records, parsed as the tool's own reading of it is, so
 * the slip shows what will run.
 */
export function CompleteArguments({ argumentsText }: { readonly argumentsText: string }) {
  return (
    <dl className="slip-facts slip-arguments">
      {Object.entries(decodeArguments(argumentsText)).map(([name, value]) => (
        <Argument key={name} name={name} value={value} />
      ))}
    </dl>
  );
}
