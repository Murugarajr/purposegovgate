import { describe, expect, it } from 'vitest';
import { decisionLabel, decisionTone, errorText, eventText, formatTime } from './text';

describe('plain-language text', () => {
  it('labels every outcome in words', () => {
    expect(decisionLabel('ALLOW', 'EXECUTED')).toBe('Allowed and completed');
    expect(decisionLabel('DENY', 'DENIED')).toBe('Denied');
    expect(decisionLabel('UNKNOWN_OR_INCOMPLETE', 'INCOMPLETE')).toBe('Not decided: information missing');
    expect(decisionLabel(null, 'AWAITING_APPROVAL')).toBe('Waiting for human approval');
  });
  it('tones follow the outcome', () => {
    expect(decisionTone('ALLOW', 'EXECUTED')).toBe('good');
    expect(decisionTone('DENY', 'DENIED')).toBe('bad');
    expect(decisionTone('UNKNOWN_OR_INCOMPLETE', 'INCOMPLETE')).toBe('warn');
  });
  it('explains audit events and falls back to a readable form', () => {
    expect(eventText('POLICY_EVALUATED')).toMatch(/policy engine/);
    expect(eventText('SOMETHING_NEW')).toBe('something new');
  });
  it('formats times in UTC and tolerates garbage', () => {
    expect(formatTime('2026-11-13T19:29:55.123Z')).toBe('2026-11-13 19:29:55 UTC');
    expect(formatTime('not a date')).toBe('not a date');
  });
  it('error text never exposes internals', () => {
    expect(errorText('invalid_credentials', 401)).toBe('Wrong username or password.');
    expect(errorText('x', 0)).toMatch(/could not be reached/);
    expect(errorText('db exploded: password=hunter2', 500)).not.toMatch(/hunter2/);
  });
});
