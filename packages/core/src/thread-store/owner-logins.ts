import { Effect } from 'effect';
import type { SqlClient } from 'effect/sql';

/**
 * The owner's logins (docs/thread-store.md): one row for each, under the keyed
 * hash of its token. They are not projections, and the log records none.
 */
export function ownerLogins(sql: SqlClient.SqlClient) {
  return {
    /** Adds a login, and drops every one last used before `expiredBefore`. */
    add: (tokenHash: string, at: string, expiredBefore: string) =>
      sql
        .withTransaction(
          Effect.andThen(
            sql`DELETE FROM owner_logins WHERE last_used_at <= ${expiredBefore}`,
            sql`INSERT INTO owner_logins(token_hash, started_at, last_used_at)
              VALUES (${tokenHash}, ${at}, ${at})`,
          ),
        )
        .pipe(Effect.asVoid),
    /** When a login was last used, or undefined for one that is not there. */
    lastUsed: (tokenHash: string) =>
      Effect.map(
        sql<{ readonly at: string }>`
          SELECT last_used_at AS at FROM owner_logins WHERE token_hash = ${tokenHash}
        `,
        ([row]) => row?.at,
      ),
    /** Records a use. A login that is gone stays gone. */
    use: (tokenHash: string, at: string) =>
      sql`UPDATE owner_logins SET last_used_at = ${at} WHERE token_hash = ${tokenHash}`.pipe(
        Effect.asVoid,
      ),
    remove: (tokenHash: string) =>
      sql`DELETE FROM owner_logins WHERE token_hash = ${tokenHash}`.pipe(Effect.asVoid),
    count: Effect.map(
      sql<{ readonly count: number }>`SELECT count(*) AS count FROM owner_logins`,
      ([row]) => row?.count ?? 0,
    ),
  };
}
