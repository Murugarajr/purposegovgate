// The PurposeGovGate logo mark, the "ledger seal": a ring of sixteen ticks for the append-only audit trail, the newest one in
// the accent colour, around a keyhole for purpose-bound permission. Plain SVG paths; the colours come from CSS classes in
// styles.css (no inline styles, so the CSP is unchanged) and nothing moves. It is decorative wherever it appears, because the
// name or the page heading is always shown as text beside it. The same drawing is in apps/web/public/favicon.svg and docs/brand/.
const TICKS =
  'M40.04 12.6 L42.33 7.05 M46.85 17.15 L51.09 12.91 M51.4 23.96 L56.95 21.67 M53 32 L59 32 M51.4 40.04 L56.95 42.33 ' +
  'M46.85 46.85 L51.09 51.09 M40.04 51.4 L42.33 56.95 M32 53 L32 59 M23.96 51.4 L21.67 56.95 M17.15 46.85 L12.91 51.09 ' +
  'M12.6 40.04 L7.05 42.33 M11 32 L5 32 M12.6 23.96 L7.05 21.67 M17.15 17.15 L12.91 12.91 M23.96 12.6 L21.67 7.05';

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={className ? `logo-mark ${className}` : 'logo-mark'} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path className="logo-ticks" d={TICKS} />
      <path className="logo-newest" d="M32 11 L32 5" />
      <circle className="logo-key" cx="32" cy="28" r="6.5" />
      <path className="logo-key" d="M29 31.5 L26.5 42 H37.5 L35 31.5 Z" />
    </svg>
  );
}
