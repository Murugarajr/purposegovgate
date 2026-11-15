import type { AppConfig } from '../config/env';
import { createHttpAdapter, type ModelAdapter } from './adapter';
import { createFakeProvider } from './fake';
/** The provider is chosen by server configuration only. No request field, header or body value can select it or its endpoint. */
export function createModelAdapter(config: AppConfig, fetchImpl?: typeof fetch): ModelAdapter {
  if (!config.modelBaseUrl) return createFakeProvider();
  return createHttpAdapter({ baseUrl: config.modelBaseUrl, model: config.modelName || 'unspecified', apiKey: config.modelApiKey, timeoutMs: config.modelTimeoutMs, fetchImpl });
}
export * from './adapter';
export * from './fake';
export * from './operations';
