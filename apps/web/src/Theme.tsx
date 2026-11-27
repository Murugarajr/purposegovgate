import { useState } from 'react';
import { Icon } from './Icons';
// The optional "spooky" (Kiroween) theme: a ghost mouse cursor on desktop pointers and a few quiet decorations, all in CSS keyed on <html data-spooky="on">. It is on by
// default and can be turned off; the choice is remembered in this browser only (localStorage, which may be unavailable: then the default applies and nothing breaks).
// Off restores the native cursor and removes the decorations. Nothing here animates, plays a sound or follows the mouse.
const KEY = 'pgg-spooky-theme';
const read = (): boolean => {
  try {
    return window.localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
};
const apply = (on: boolean) => {
  document.documentElement.dataset.spooky = on ? 'on' : 'off';
};
/** Applies the remembered choice before the first render, so the page never paints with the wrong cursor or decorations. */
export function applyStoredTheme(): void {
  apply(read());
}
/** A toggle button: its name stays "Spooky theme"; aria-pressed carries the state, and the visible On/Off repeats it for sighted users. */
export function ThemeToggle() {
  const [on, setOn] = useState(read);
  const toggle = () => {
    const next = !on;
    setOn(next);
    apply(next);
    try {
      window.localStorage.setItem(KEY, next ? 'on' : 'off');
    } catch {
      /* the choice still applies to this page */
    }
  };
  return (
    <button type="button" className="secondary theme-toggle" aria-pressed={on} onClick={toggle}>
      <Icon name="ghost" className="icon theme-icon" />
      <span>Spooky theme</span>
      <span className="theme-state" aria-hidden="true">{on ? 'On' : 'Off'}</span>
    </button>
  );
}
