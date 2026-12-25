import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from '@ui-sdk/react/password-input';
import { Schema } from 'effect';
import { useEffect, useRef, useState } from 'react';
import mark from '../../pwa/odin.svg';
import { Eye, Progress, StruckEye } from '../settings/glyphs.tsx';
import { Note } from '../settings/note.tsx';
import './login.css';

type State =
  | { readonly kind: 'rest' | 'checking' | 'empty' | 'wrong' | 'unavailable' | 'unreachable' }
  | { readonly kind: 'refused'; readonly until: number };

const decodeRefusal = Schema.decodeUnknownSync(Schema.Struct({ retryAfterSeconds: Schema.Number }));

/** Sends the password, and answers undefined when it logged in or else the state to show. */
async function logIn(password: string): Promise<State | undefined> {
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (response.ok) {
      return undefined;
    }
    if (response.status === 429) {
      const { retryAfterSeconds } = decodeRefusal(await response.json());
      return { kind: 'refused', until: Date.now() + retryAfterSeconds * 1000 };
    }
    switch (response.status) {
      // 400 is a password longer than Odin accepts as its own, so it is not the right one.
      case 400:
      case 401:
        return { kind: 'wrong' };
      case 503:
        return { kind: 'unavailable' };
      // A proxy in front of Odin answers for a server it cannot reach.
      default:
        return { kind: 'unreachable' };
    }
  } catch {
    return { kind: 'unreachable' };
  }
}

function wordsFor(state: State, now: number): string | undefined {
  switch (state.kind) {
    case 'rest':
    case 'checking':
      return undefined;
    case 'empty':
      return 'Enter your password.';
    case 'wrong':
      return 'Wrong password. Try again.';
    case 'refused': {
      const minutes = Math.max(1, Math.ceil((state.until - now) / 60_000));
      return `Too many tries. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
    }
    case 'unavailable':
      return 'Odin can’t log you in now. The server’s log says why.';
    case 'unreachable':
      return 'Could not reach the server. Try again.';
  }
}

/**
 * The page that asks for the owner's password (DESIGN.md, "Login page"). It
 * stays busy after `onLoggedIn`, until what comes next replaces it.
 */
export function LoginPage({ onLoggedIn }: { readonly onLoggedIn: () => void }) {
  const [state, setState] = useState<State>({ kind: 'rest' });
  const [now, setNow] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const until = state.kind === 'refused' ? state.until : undefined;
  useEffect(() => {
    if (until === undefined) {
      return;
    }
    const tick = () => {
      setNow(Date.now());
      if (Date.now() >= until) {
        setState({ kind: 'rest' });
      }
    };
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [until]);

  async function submit() {
    // Not kept in state: a password manager can fill the field before React runs.
    const password = field.current?.value ?? '';
    if (state.kind === 'checking' || state.kind === 'refused') {
      return;
    }
    setState({ kind: password === '' ? 'empty' : 'checking' });
    if (password !== '') {
      const refusal = await logIn(password);
      if (refusal === undefined) {
        onLoggedIn();
        return;
      }
      setNow(Date.now());
      setState(refusal);
      if (refusal.kind === 'wrong') {
        // The next thing typed replaces it.
        field.current?.select();
      }
    }
    field.current?.focus();
  }

  const checking = state.kind === 'checking';
  const words = wordsFor(state, now);
  return (
    <div className="login-stack">
      <img src={mark} alt="" width="48" height="48" />
      <h1>Log in to Odin</h1>
      <form
        // For a form sent before React runs, which React then sends to `action`.
        // It would clear the field after every try, so `onSubmit` handles the rest.
        action={() => void submit()}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field
          className="setting"
          invalid={state.kind === 'wrong' || state.kind === 'empty' ? true : undefined}
        >
          <FieldLabel>Password</FieldLabel>
          <PasswordInput className="password-box">
            <PasswordInputControl ref={field} autoFocus enterKeyHint="go" />
            <PasswordInputToggle className="reveal" aria-label="Show password">
              {({ visible }) => (visible ? <StruckEye /> : <Eye />)}
            </PasswordInputToggle>
          </PasswordInput>
        </Field>
        <div className="login-foot">
          {words !== undefined && <Note kind="alert">{words}</Note>}
          <Button type="submit" className="solid" disabled={checking || state.kind === 'refused'}>
            {checking && <Progress />}
            {checking ? 'Logging in…' : 'Log in'}
          </Button>
        </div>
      </form>
    </div>
  );
}
