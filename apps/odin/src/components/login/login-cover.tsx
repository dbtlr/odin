import { Dialog, DialogContent } from '@ui-sdk/react/dialog';
import { LoginPage } from './login-page.tsx';

/**
 * The login page over a chat page whose login ended. A modal dialog keeps
 * everything behind it, an open menu included, and keeps it out of reach. Its
 * code comes with the chat page, because the server may be unreachable by then.
 */
export function LoginCover({
  open,
  onLoggedIn,
}: {
  readonly open: boolean;
  readonly onLoggedIn: () => void;
}) {
  return (
    <Dialog open={open} dismissible={false}>
      <DialogContent className="login" aria-label="Log in to Odin" initialFocus="input">
        <LoginPage onLoggedIn={onLoggedIn} />
      </DialogContent>
    </Dialog>
  );
}
