/** Inline line icons: no icon font, so a missing download can never print a name. */
const PATHS = {
  home: "M4 11l8-7 8 7M6 10v10h12V10",
  trophy: "M8 4h8v5a4 4 0 01-8 0V4zM8 6H5a3 3 0 003 4M16 6h3a3 3 0 01-3 4M12 13v4M8 20h8M10 17h4",
  ball: "M5 19C3 10 10 3 19 5c2 9-5 16-14 14zM9 15l6-6M10 11l3 3M12 9l3 3",
  teams: "M12 11a3 3 0 100-6 3 3 0 000 6zM6 20a6 6 0 0112 0M5 12a2 2 0 100-4M19 12a2 2 0 110-4M2 18a4 4 0 014-4M22 18a4 4 0 00-4-4",
  more: "M4 7h16M4 12h16M4 17h16",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4 4",
  check: "M5 12l5 5 9-10",
  alert: "M12 4l9 16H3L12 4zM12 10v4M12 17v.5",
  close: "M6 6l12 12M18 6L6 18",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "size-5" }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="square"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
