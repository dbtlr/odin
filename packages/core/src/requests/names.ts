/**
 * The grant that lets a Caller send Requests, among the names of the tools it
 * may call. It covers `read_reply` too (docs/configuration.md, "Requests").
 */
export const sendRequestName = 'send_request';

/** The tool that reads a Request's reply. No configuration names it. */
export const readReplyName = 'read_reply';
