import { Dialog, DialogContent } from '@ui-sdk/react/dialog';
import { LoginPage } from './login-page.tsx';

/**
 * The login page over a chat page whose login ended. A modal dialog keeps
 * everything behind it, an open menu included, and keeps it out of reach. Its
 * code comes with the chat page, because the server may be unreachable by then.
 */
export function LoginCover({
  ended,
  onLoggedIn,
}: {
  /** Which login ended, or undefined while there is one. Each gets a form of its own. */
  readonly ended: number | undefined;
  readonly onLoggedIn: () => void;
}) {
  return (
    <Dialog open={ended !== undefined} dismissible={false}>
      <DialogContent className="login" aria-label="Log in to Odin" initialFocus="input">
        <LoginPage key={ended} onLoggedIn={onLoggedIn} />
      </DialogContent>
    </Dialog>
  );
}
