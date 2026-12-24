import { Button } from '@ui-sdk/react/button';
import { useCallback, useState } from 'react';
import { formatSize } from '@odin/core/attachments';
import type { ExchangeAttachment } from '@odin/core';
import type { DraftAttachment } from './draft-attachments.ts';

function Glyph({ size, children }: { readonly size: number; readonly children: React.ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}
export function PaperClip() {
  return (
    <Glyph size={20}>
      <path d="M20 11.5l-8.3 8.3a5 5 0 0 1-7.1-7.1l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" />
    </Glyph>
  );
}
export function FileGlyph() {
  return (
    <Glyph size={18}>
      <path d="M14 3H6v18h12V7zM14 3v4h4M9 12h6M9 16h6" />
    </Glyph>
  );
}

// The visible cut keeps the extension, or the last `tail` characters when one
// is given; the whole name stays in the text for screen readers and copying.
export function MiddleCut({ name, tail }: { readonly name: string; readonly tail?: number }) {
  const dot = name.lastIndexOf('.');
  const split =
    tail === undefined && dot > 0 && name.length - dot <= 8
      ? dot
      : Math.max(name.length - (tail ?? 4), 0);
  return (
    <span className="middle-cut">
      <span>{name.slice(0, split)}</span>
      <span>{name.slice(split)}</span>
    </span>
  );
}

export function kindAndSize(kind: 'image' | 'text', size: number) {
  return `${kind === 'image' ? 'Image' : 'Text'}, ${formatSize(size)}`;
}

function Thumbnail({ attachment }: { readonly attachment: DraftAttachment }) {
  const { bytes } = attachment;
  const show = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image) {
        return;
      }
      const url = URL.createObjectURL(new Blob([bytes]));
      image.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [bytes],
  );
  return <img ref={show} alt={attachment.name} />;
}

interface TrayProps {
  readonly attachments: ReadonlyArray<DraftAttachment>;
  readonly removable: boolean;
  readonly onRemove: (key: string) => void;
  readonly disc: (key: string, element: HTMLButtonElement | null) => void;
}
export function Tray({ attachments, removable, onRemove, disc }: TrayProps) {
  return (
    <ul className="tray" aria-label="Attachments" role="list">
      {attachments.map((attachment) => (
        <li key={attachment.key} className="tile" data-kind={attachment.kind}>
          {attachment.kind === 'image' ? (
            <Thumbnail attachment={attachment} />
          ) : (
            <>
              <FileGlyph />
              <span className="tile-text">
                <MiddleCut name={attachment.name} />
                <span>{kindAndSize('text', attachment.bytes.length)}</span>
              </span>
            </>
          )}
          {removable && (
            <Button
              ref={(element: HTMLButtonElement | null) => disc(attachment.key, element)}
              className="remove"
              aria-label={`Remove ${attachment.name}`}
              onClick={() => onRemove(attachment.key)}
            >
              <span>
                <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24">
                  <path
                    d="M6 6l12 12M18 6L6 18"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

const newTab = { target: '_blank', rel: 'noopener noreferrer' } as const;

function FileRow({ attachment }: { readonly attachment: ExchangeAttachment }) {
  const kind = attachment.contentType.startsWith('image/') ? 'image' : 'text';
  return (
    <div className="file-row">
      <span className="file-icon">
        <FileGlyph />
      </span>
      <span className="file-text">
        <span className="file-name">{attachment.name}</span>
        <span>{kindAndSize(kind, attachment.size)}</span>
      </span>
      <Button
        className="outline-action"
        aria-label={`Open ${attachment.name}`}
        render={<a href={attachment.url} {...newTab} />}
      >
        Open
      </Button>
    </div>
  );
}

interface OwnerMessageProps {
  readonly entry: {
    readonly text: string;
    readonly attachments: ReadonlyArray<ExchangeAttachment>;
  };
}
// The owner's attachments stack above the pill: images, then files (DESIGN.md,
// "The owner's messages").
export function OwnerMessage({ entry }: OwnerMessageProps) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const images = entry.attachments.filter(
    (attachment) => attachment.contentType.startsWith('image/') && !broken.has(attachment.id),
  );
  const files = entry.attachments.filter((attachment) => !images.includes(attachment));
  return (
    <div className="owner-message">
      {images.length > 0 && (
        <div className="attached-images" data-count={images.length}>
          {images.map((image) => (
            <a key={image.id} href={image.url} {...newTab}>
              <img
                src={image.url}
                alt={image.name}
                onError={() => setBroken((old) => new Set(old).add(image.id))}
              />
            </a>
          ))}
        </div>
      )}
      {files.map((file) => (
        <FileRow key={file.id} attachment={file} />
      ))}
      {entry.text && <p className="owner">{entry.text}</p>}
    </div>
  );
}
