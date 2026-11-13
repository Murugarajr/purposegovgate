// NEGATIVE FIXTURE: must fail lint (rule: release module must not import the model adapter).
import { callModel } from '../model/adapter';
export const x = callModel;
