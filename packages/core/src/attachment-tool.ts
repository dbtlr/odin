import { Effect, Schema } from 'effect';
import type { ThreadStore } from './thread-store/store.ts';
import { approvalArgument, defineTool, ToolError } from './tools.ts';
import type { OdinTool } from './tools.ts';

export const readAttachmentName = 'read_attachment';
const input = Schema.Struct({
  id: Schema.String.annotate({ description: 'The content id shown beside the Attachment name.' }),
});
const success = (id: string) => ({ reopenedAttachment: id });

/** An Approval can lead the result with a note. Match the final line to the approved arguments. */
export function confirmsRead(id: string, result: string): boolean {
  const returned = result.slice(result.lastIndexOf('\n') + 1);
  return returned === JSON.stringify(success(id));
}

/** Only the reference goes in the log. The next Model call gets the original. */
export function readAttachmentTool({
  store,
  threadId,
}: {
  readonly store: Pick<typeof ThreadStore.Service, 'threadAttachments'>;
  readonly threadId: string;
}): OdinTool {
  return defineTool({
    name: readAttachmentName,
    description:
      'Reopen an Attachment from this Thread by its content id. The original text or image follows the tool results for this Run.',
    toolClass: 'read',
    input,
    run: ({ id }) =>
      store.threadAttachments(threadId).pipe(
        Effect.mapError((error) => new ToolError({ message: error.message })),
        Effect.flatMap((inputs) =>
          inputs.some(({ attachments }) => attachments.some((ref) => ref.id === id))
            ? Effect.succeed(success(id))
            : Effect.fail(new ToolError({ message: 'No Attachment in this Thread has that id.' })),
        ),
      ),
    approval: ({ id }) => ({
      request: `Read the Attachment “${approvalArgument(id, 64)}” in this Thread?`,
      approve: 'Read',
      deny: 'Don’t read',
    }),
  });
}
