import { Effect } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { ModelCallTarget } from './record-run.ts';

interface Attempt {
  readonly agent: string;
  readonly day: string;
}
interface RecordRow extends ModelCallTarget {
  readonly request: string | null;
  readonly answer: string | null;
  readonly outcome: string | null;
}

/** Claim a changed snapshot at most once per Agent and day, including across server restarts. */
export function consolidationRecords(sql: SqlClient.SqlClient) {
  return {
    start: (
      { agent, day }: Attempt,
      source: string,
      { provider, model }: ModelCallTarget,
      startedAt: string,
    ) =>
      Effect.map(
        sql`
        INSERT INTO memory_consolidations(agent,day,source,provider,model,started_at)
        SELECT ${agent}, ${day}, ${source}, ${provider}, ${model}, ${startedAt}
        WHERE ${source} IS NOT (
          SELECT result FROM memory_consolidations WHERE agent=${agent} AND result IS NOT NULL
          ORDER BY day DESC LIMIT 1
        )
        ON CONFLICT(agent,day) DO NOTHING RETURNING day
      `,
        (rows) => rows.length > 0,
      ),
    request: ({ agent, day }: Attempt, body: string) =>
      sql`UPDATE memory_consolidations SET request=${body} WHERE agent=${agent} AND day=${day} AND request IS NULL`.pipe(
        Effect.asVoid,
      ),
    finish: (
      { agent, day }: Attempt,
      answer: string,
      usage: unknown,
      result: string | null,
      endedAt: string,
    ) =>
      sql`UPDATE memory_consolidations SET answer=${answer}, usage=${JSON.stringify(usage ?? null)}, ended_at=${endedAt},
        outcome=${result === null ? 'failed' : 'finished'}, result=${result} WHERE agent=${agent} AND day=${day}`.pipe(
        Effect.asVoid,
      ),
    read: (agent: string, day: string) =>
      Effect.map(
        sql<RecordRow>`SELECT request, answer, outcome, provider, model FROM memory_consolidations WHERE agent=${agent} AND day=${day}`,
        (rows) => rows.at(0),
      ),
  };
}
