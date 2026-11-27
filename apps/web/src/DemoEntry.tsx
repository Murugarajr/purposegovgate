import { createContext, useContext, type MouseEvent, type ReactNode } from 'react';
// The demo entry points ("Try the demo", "Open demo" and "Demo console") are real links to #/demo. For a signed-out visitor the public frame provides an opener: a plain click then opens the
// sign-in dialog over the current page instead of navigating away. Signed in, there is no opener and the link simply opens the console. This decides only what the browser shows, never what
// anyone may do: every data route checks the session (and, where it applies, the role) on the server, and a direct visit to #/demo without a session shows the sign-in form.
export const DEMO_HREF = '#/demo';
/** Opens the sign-in dialog. `opener` is the control that was activated; focus returns to it when the dialog is dismissed. */
export type DemoOpener = (opener: HTMLElement) => void;
export const DemoEntryContext = createContext<DemoOpener | null>(null);
/** A plain activation (a click or Enter, with no modifier): a modified click keeps the browser's own behaviour, such as opening the link in a new tab. */
const plainActivation = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
export function DemoLink({ className, current, children }: { className?: string; current?: boolean; children: ReactNode }) {
  const open = useContext(DemoEntryContext);
  return (
    <a
      className={className}
      href={DEMO_HREF}
      aria-current={current ? 'page' : undefined}
      onClick={
        open
          ? (e) => {
              if (!plainActivation(e)) return;
              e.preventDefault();
              open(e.currentTarget);
            }
          : undefined
      }
      onKeyDown={
        open
          ? (e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                open(e.currentTarget);
              }
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}
