import { Effect } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { ModelCallTarget } from './record-run.ts';

interface Attempt {
  readonly agent: string;
  readonly day: string;
}
interface BatchRow {
  readonly batch: number;
  readonly request: string;
  readonly answer: string | null;
  readonly usage: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly outcome: 'finished' | 'failed' | null;
}
/** `request` and `answer` hold text only in rows from before batches. */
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
    startBatch: ({ agent, day }: Attempt, batch: number, request: string, startedAt: string) =>
      sql`INSERT INTO memory_consolidation_batches(agent,day,batch,request,started_at)
        VALUES (${agent}, ${day}, ${batch}, ${request}, ${startedAt})
        ON CONFLICT(agent,day,batch) DO NOTHING`.pipe(Effect.asVoid),
    finishBatch: (
      { agent, day }: Attempt,
      batch: number,
      end: {
        readonly answer: string;
        readonly usage: unknown;
        readonly outcome: 'finished' | 'failed';
        readonly endedAt: string;
      },
    ) =>
      sql`UPDATE memory_consolidation_batches SET answer=${end.answer}, usage=${JSON.stringify(end.usage ?? null)},
        ended_at=${end.endedAt}, outcome=${end.outcome} WHERE agent=${agent} AND day=${day} AND batch=${batch}`.pipe(
        Effect.asVoid,
      ),
    finish: ({ agent, day }: Attempt, result: string | null, endedAt: string) =>
      sql`UPDATE memory_consolidations SET ended_at=${endedAt},
        outcome=${result === null ? 'failed' : 'finished'}, result=${result} WHERE agent=${agent} AND day=${day}`.pipe(
        Effect.asVoid,
      ),
    batches: (agent: string, day: string) =>
      Effect.map(
        sql<BatchRow>`SELECT batch, request, answer, usage, started_at AS startedAt, ended_at AS endedAt, outcome
          FROM memory_consolidation_batches WHERE agent=${agent} AND day=${day} ORDER BY batch`,
        (rows) => rows,
      ),
    read: (agent: string, day: string) =>
      Effect.map(
        sql<RecordRow>`SELECT request, answer, outcome, provider, model FROM memory_consolidations WHERE agent=${agent} AND day=${day}`,
        (rows) => rows.at(0),
      ),
  };
}
