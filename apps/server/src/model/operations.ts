// The server-owned operation registry (S4 amendment D1). It decides, from the REGISTERED Tool identity and operation, how a request is executed.
// Nothing here comes from request text: the body schema is strict and has no class or handler field, and a Tool or operation that is not listed
// is rejected before any reservation. Local writes also appear in `intake/local-writes.ts` (their fixtures); this registry classifies them.
export type ActionClass = 'LOCAL_READ' | 'LOCAL_WRITE' | 'HOSTED';
export type Handler = 'REFUND_REQUEST' | 'PUBLISH_MESSAGE' | 'DRAFT_REPLY';
export interface ToolOperation {
  toolName: string;
  /** The operation type the Tool is registered with and the only one this entry supports. */
  operation: string;
  actionClass: Exclude<ActionClass, 'LOCAL_READ'>;
  handler: Handler;
}
export const TOOL_OPERATIONS: readonly ToolOperation[] = [
  { toolName: 'refund_request_tool', operation: 'FINANCIAL', actionClass: 'LOCAL_WRITE', handler: 'REFUND_REQUEST' },
  { toolName: 'publish_message_tool', operation: 'EXTERNAL_COMMUNICATION', actionClass: 'LOCAL_WRITE', handler: 'PUBLISH_MESSAGE' },
  { toolName: 'draft_response_tool', operation: 'WRITE', actionClass: 'HOSTED', handler: 'DRAFT_REPLY' },
];
/** The supported entry for a registered Tool and the operation requested, or undefined. */
export const resolveToolOperation = (toolName: string | null | undefined, operation: string): ToolOperation | undefined =>
  TOOL_OPERATIONS.find((t) => t.toolName === toolName && t.operation === operation);
