import { Effect } from 'effect';

/** What the Odin server reports about itself. */
export interface ServerStatus {
  readonly name: 'Odin';
  readonly state: 'running';
}

/** Reports the server's status. A placeholder until Agents and Threads exist. */
export const serverStatus = Effect.succeed<ServerStatus>({ name: 'Odin', state: 'running' });
