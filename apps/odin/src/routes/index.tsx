import { serverStatus } from '@odin/core';
import { createFileRoute } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { Effect } from 'effect';

const getServerStatus = createServerFn().handler(() => Effect.runPromise(serverStatus));

export const Route = createFileRoute('/')({
  loader: () => getServerStatus(),
  component: Home,
});

function Home() {
  const status = Route.useLoaderData();

  return (
    <main>
      <h1>{status.name}</h1>
      <p>{`Server state: ${status.state}`}</p>
    </main>
  );
}
