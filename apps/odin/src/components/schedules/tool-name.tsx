/**
 * A Connection tool as the owner identifies it before granting it: the
 * display name its server chose, then its full name in an identifier chip
 * (DESIGN.md, "A proposal in the Thread" and "Editing"). The server chooses
 * the display name, so two Connections can share one or pick a misleading
 * one; the full name, `<connection>_<tool>`, is the one that cannot be
 * mistaken. A tool with no display name of its own shows the chip alone.
 */
export function ToolName({ name, title }: { readonly name: string; readonly title?: string }) {
  return (
    <>
      {title !== undefined && title !== name && (
        <>
          <bdi>{title}</bdi>{' '}
        </>
      )}
      <code>{name}</code>
    </>
  );
}
