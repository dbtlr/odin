const paths = {
  pin: 'M14 3l7 7m-8-6-4 7-4 1 7 7 1-4 7-6M8.5 15.5 3 21',
  folder: 'M2.5 6a2 2 0 0 1 2-2H10l2.4 3h7.1a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z',
  inbox: 'M3 13l3-9h12l3 9v6H3zM3 13h5l2 3h4l2-3h5',
  stack: 'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12l4 4 10-10',
  down: 'M6 9l6 6 6-6',
  more: 'M4 12h.01M12 12h.01M20 12h.01',
  rename: 'M14 5l5 5M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1z',
  remove: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  settle: 'M3 14v6h18v-6M8 10l3 3 6-7',
  return: 'M3 14v6h18v-6M12 15V4M7.5 8.5 12 4l4.5 4.5',
  chevron: 'M9 6l6 6-6 6',
};
export function TopicIcon({ name }: { readonly name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 4 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
