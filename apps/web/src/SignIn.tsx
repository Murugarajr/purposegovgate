import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { ApiError, api, type SessionBody } from './api';
import { LogoMark } from './LogoMark';
import { errorText } from './text';
// Sign-in: one form, used by the standalone page (#/signin, and any protected address visited without a session) and by the dialog that the demo entry points open for a signed-out visitor.
// The browser only collects the two fields and posts them to POST /api/v1/login; the server decides. No password or other secret is ever placed in the page.
const errorMessage = (e: unknown) => (e instanceof ApiError ? errorText(e.code, e.status) : errorText('', -1));

/** The sign-in form. `idPrefix` keeps the field ids unique when the page and the dialog could both exist. An error is shown inside the form, as an alert. */
export function SignInForm({ onSession, idPrefix = '' }: { onSession: (s: SessionBody) => void; idPrefix?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      onSession(await api.login(String(f.get('username') ?? ''), String(f.get('password') ?? '')));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <form onSubmit={submit}>
        <label htmlFor={`${idPrefix}username`}>Username</label>
        <input id={`${idPrefix}username`} name="username" autoComplete="username" defaultValue="demo-requester" required />
        <label htmlFor={`${idPrefix}password`}>Password</label>
        <input id={`${idPrefix}password`} name="password" type="password" autoComplete="current-password" required />
        <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
    </>
  );
}

/** The standalone sign-in page: the fallback route, and what a protected address shows without a session (the address is kept, so signing in returns to it). */
export function SignInPage({ onSession }: { onSession: (s: SessionBody) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        window.location.hash = '#/';
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="card narrow">
      <LogoMark className="signin-mark" />
      <h1>Sign in</h1>
      <SignInForm onSession={onSession} />
      <a
        href="#/"
        className="secondary dialog-close signin-page-close"
        aria-label="Close sign-in"
        onClick={(e) => {
          e.preventDefault();
          window.location.hash = '#/';
        }}
      >
        Close
      </a>
    </main>
  );
}

/**
 * The sign-in dialog over the current page: the browser's own modal dialog (showModal), so the page behind it is inert and focus stays inside it. It opens only when a demo entry point is
 * activated, never on its own. Focus starts in Username; Escape and the Close button dismiss it, the page and its address stay as they were, and focus returns to the control that opened it.
 */
export function SignInDialog({ open, opener, onDismiss, onSession }: { open: boolean; opener: RefObject<HTMLElement | null>; onDismiss: () => void; onSession: (s: SessionBody) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const signedIn = useRef(false);

  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    const cancel = (e: Event) => {
      e.preventDefault();
      flushSync(() => {
        onDismiss();
      });
    };
    d.addEventListener('cancel', cancel);
    return () => d.removeEventListener('cancel', cancel);
  }, [onDismiss]);

  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      signedIn.current = false;
      d.showModal();
      // Focus starts in Username with its prefilled text selected, so typing replaces it (as Tab into the field would).
      const user = d.querySelector<HTMLInputElement>('input[name="username"]');
      user?.focus();
      user?.select();
    } else if (!open && d.open) {
      d.close();
      if (!signedIn.current) {
        const o = opener.current;
        if (o?.isConnected) o.focus();
      }
    }
  }, [open, opener]);

  return (
    <dialog ref={ref} className="signin-dialog" aria-labelledby="signin-dialog-h">
      <div className="dialog-head">
        <LogoMark className="dialog-mark" />
        <h2 id="signin-dialog-h">Sign in to try the demo</h2>
        <button
          type="button"
          className="secondary dialog-close"
          aria-label="Close sign-in"
          onClick={() => {
            flushSync(() => {
              onDismiss();
            });
          }}
        >
          Close
        </button>
      </div>
      {open && (
        <SignInForm
          idPrefix="dialog-"
          onSession={(s) => {
            signedIn.current = true;
            onSession(s);
          }}
        />
      )}
    </dialog>
  );
}
