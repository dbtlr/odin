import { Suspense, useLayoutEffect, useRef } from 'react';
import { LoginPage } from '../pages-on-demand.tsx';

/**
 * The login page over a chat page whose login ended. A modal dialog keeps
 * everything behind it, drafts included, and keeps it out of reach.
 */
export function LoginCover({ onLoggedIn }: { readonly onLoggedIn: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    // Closing it, rather than only removing it, gives the focus back.
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="login"
      aria-label="Log in to Odin"
      // Escape does not log in. A browser that closes the dialog anyway gets it back.
      onCancel={(event) => event.preventDefault()}
      onClose={({ currentTarget }) => {
        if (currentTarget.isConnected) {
          currentTarget.showModal();
        }
      }}
    >
      <Suspense fallback={null}>
        <LoginPage onLoggedIn={onLoggedIn} />
      </Suspense>
    </dialog>
  );
}
