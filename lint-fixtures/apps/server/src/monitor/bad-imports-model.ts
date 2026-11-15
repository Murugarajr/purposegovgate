// Negative fixture: the monitor must not import the model adapter. The lint self-test requires this file to be rejected.
import { createFakeProvider } from '../model/fake';
export const bad = createFakeProvider;
