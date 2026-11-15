// Negative fixture: the dispatch sweeper must never import the model adapter.
import { createFakeProvider } from '../model';
export const x = createFakeProvider;
