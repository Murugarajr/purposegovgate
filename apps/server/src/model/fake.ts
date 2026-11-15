import type { ModelMessage } from '@pgg/core';
import type { AdapterOutcome, ModelAdapter } from './adapter';
/**
 * The deterministic default provider (D6). It makes no network call and needs no credential, so a normal startup and CI never reach a real
 * provider. The draft is a pure function of the ticket fields in the user message, so the same input always gives the same bytes. There is no
 * scripting surface here: scripted behavior (delays, failures, gates) lives in the test directory only.
 */
export interface FakeProvider extends ModelAdapter {
  /** How many times `complete` was called. A retrieval must never raise it (R32.14). */
  readonly calls: number;
}
export function createFakeProvider(): FakeProvider {
  let calls = 0;
  return {
    kind: 'fake',
    get calls() {
      return calls;
    },
    async complete(messages: ModelMessage[]): Promise<AdapterOutcome> {
      calls += 1;
      const user = messages.find((m) => m.role === 'user')?.content ?? '{}';
      let id = 'the ticket';
      let subject = 'your request';
      let summary = '';
      try {
        const j = JSON.parse(user) as { ticket?: { id?: string; subject?: string; summary?: string } };
        id = j.ticket?.id ?? id;
        subject = j.ticket?.subject ?? subject;
        summary = j.ticket?.summary ?? '';
      } catch {
        /* the fixed fallback text below is still a deterministic draft */
      }
      return {
        kind: 'COMPLETED',
        text: `Hello, thank you for contacting us about "${subject}" (${id}). We have read your message${summary ? `: ${summary}` : ''}. A member of our support team will review this and reply to you shortly.`,
      };
    },
  };
}
