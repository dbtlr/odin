import { Dialog, DialogContent } from '@ui-sdk/react/dialog';
import { useState } from 'react';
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
  // A new form after each login: the cover can return before the old one is gone.
  const [logins, setLogins] = useState(0);
  return (
    <Dialog open={open} dismissible={false}>
      <DialogContent className="login" aria-label="Log in to Odin" initialFocus="input">
        <LoginPage
          key={logins}
          onLoggedIn={() => {
            setLogins(logins + 1);
            onLoggedIn();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
