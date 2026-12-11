import type { PageIdentity } from '../server/agent-identity.ts';

/**
 * The Agent's avatar: the configured image, or else the Agent's initial on
 * its color. The name always sits beside it, so the avatar is decorative.
 * The round slot, its sizes, and its states are the chat UI's to style.
 */
export function AgentAvatar({
  identity,
  size,
}: {
  readonly identity: PageIdentity;
  readonly size: number;
}) {
  const slot = { width: size, height: size, borderRadius: '50%', flex: 'none' } as const;
  return identity.avatarUrl === undefined ? (
    <span
      aria-hidden="true"
      data-agent-initial=""
      style={{
        ...slot,
        display: 'inline-grid',
        placeItems: 'center',
        background: 'var(--color-agent)',
        color: 'var(--color-on-agent)',
        fontSize: size / 2,
      }}
    >
      {identity.initial}
    </span>
  ) : (
    <img src={identity.avatarUrl} alt="" width={size} height={size} style={slot} />
  );
}
