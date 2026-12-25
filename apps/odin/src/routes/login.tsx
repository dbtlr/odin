import { createFileRoute } from '@tanstack/react-router';
import { LoginPage } from '../components/login/login-page.tsx';
import { nextPath } from '../next-path.ts';
import '../components/chat/chat.css';
import '../components/settings/settings.css';

// The guard sends here what needs the login (server/login.ts), and sends on a
// browser that has it.
export const Route = createFileRoute('/login')({ component: Login });

function Login() {
  return (
    <main className="login">
      <LoginPage
        onLoggedIn={() =>
          location.replace(nextPath(new URLSearchParams(location.search).get('next')))
        }
      />
    </main>
  );
}
