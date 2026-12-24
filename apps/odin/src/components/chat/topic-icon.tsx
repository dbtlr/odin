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
  // Schedules (DESIGN.md, "Schedules").
  calendar:
    'M4.5 7a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2zM4.5 10h15M8.5 3v4m7-4v4',
  flag: 'M5 21V4m0 1h11l-2 4 2 4H5',
  pause: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM10 9v6m4-6v6',
  resume: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM10.5 8.5l5 3.5-5 3.5z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2',
  lock: 'M6 11h12v10H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  // A Caller's Request (DESIGN.md, "Inputs from a Schedule, a Caller or a Trigger").
  incoming: 'M19 5 6 18M6 9.5V18h8.5',
  diamond: 'M12 3.2 20.8 12 12 20.8 3.2 12Z',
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
