// A settings response shaped as docs/thread-store.md describes.
export const sampleSettings = {
  providers: ['Default', 'Fleet gateway'],
  revisions: { identity: 'a', instructions: 'b', model: 'c', phrases: 'd' },
  identity: { name: 'odin', color: '#3B32C4', avatarUrl: '/api/agent/avatar' },
  instructions: 'Answer briefly.',
  model: {
    provider: 'Fleet gateway',
    model: 'claude-opus-5-5',
    checkedAt: '2026-12-13T11:40:00.000Z',
  },
  phrases: {
    thinking: ['Thinking…'],
    replying: [],
    waiting: [],
    'waiting.approval': [],
    'waiting.question': [],
    'waiting.secret': [],
  },
};
