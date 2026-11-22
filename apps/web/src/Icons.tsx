import type { ReactNode } from 'react';
// A small local icon set: one outline style (24-unit grid, currentColor stroke, round joins), drawn as SVG code. No icon package, no font, no network request.
// Every icon here is decorative: it sits beside a visible text label, so it is hidden from assistive technology and never focusable. The CSS class sets the size.
export type IconName =
  | 'home' | 'grid' | 'shieldCheck' | 'shield' | 'fileList' | 'search' | 'activity' | 'warning' | 'terminal' | 'tray' | 'info' | 'envelope' | 'ghost';
const PATHS: Record<IconName, ReactNode> = {
  home: <><path d="M3.5 10.5 12 3.5l8.5 7" /><path d="M5.5 9v11h13V9" /><path d="M10 20v-5.5h4V20" /></>,
  grid: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.2" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2" /></>,
  shieldCheck: <><path d="M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6z" /><path d="m8.8 12.2 2.3 2.3 4.3-4.6" /></>,
  shield: <path d="M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6z" />,
  fileList: <><path d="M6.5 3.5h8l3 3v14h-11z" /><path d="M14.5 3.5v3h3" /><path d="M9 11h6M9 14h6M9 17h4" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></>,
  activity: <path d="M3.5 12h4l2.5-6 4 12 2.5-6h4" />,
  warning: <><path d="M12 4 21 19.5H3z" /><path d="M12 10v4.5" /><path d="M12 17.2v.1" /></>,
  terminal: <><rect x="3.5" y="4.5" width="17" height="15" rx="1.8" /><path d="m7.5 9.5 3 2.5-3 2.5" /><path d="M12.5 15h4" /></>,
  tray: <><path d="M4 13.5 6.5 5h11l2.5 8.5" /><path d="M4 13.5V19h16v-5.5h-5l-1 2h-4l-1-2z" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5" /><path d="M12 7.8v.1" /></>,
  envelope: <><rect x="3.5" y="5.5" width="17" height="13" rx="1.8" /><path d="m4 7 8 6 8-6" /></>,
  ghost: <><path d="M6 20.5V10.5a6 6 0 0 1 12 0v10l-2-1.6-2 1.6-2-1.6-2 1.6-2-1.6z" /><path d="M9.8 10.2v.1M14.2 10.2v.1" /></>,
};
export function Icon({ name, className = 'icon' }: { name: IconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
