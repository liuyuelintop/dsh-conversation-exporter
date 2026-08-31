/* Strict Host Remote descriptors for the session-scoped export capability. */
import { z } from 'zod';

const sessionId = z.string().min(1).readonly();
const indexList = z.array(z.number().int().nonnegative()).readonly();
const selection = z.union([
  z.object({ include: indexList, count: z.number().int().nonnegative() }).strict().readonly(),
  z.object({ exclude: indexList, count: z.number().int().nonnegative() }).strict().readonly(),
  z.object({ bits: z.string(), count: z.number().int().nonnegative() }).strict().readonly(),
]);
const exportRequest = z.object({ selection: selection.optional() }).strict()
  .refine((value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 4096)
  .readonly();
const failureCode = z.enum([
  'selection-empty',
  'selection-stale',
  'selection-invalid',
  'unavailable',
]);
const exportResult = z.union([
  z.object({
    ok: z.literal(true),
    value: z.object({ filename: z.string(), markdown: z.string() }).strict().readonly(),
  }).strict().readonly(),
  z.object({ ok: z.literal(false), error: z.object({ code: failureCode }).strict().readonly() })
    .strict().readonly(),
]);
const turn = z.object({
  index: z.number().int().nonnegative(),
  human: z.string(),
  assistant: z.string().nullable(),
}).strict().readonly();
const turnsResult = z.union([
  z.object({
    ok: z.literal(true),
    value: z.object({ turns: z.array(turn).readonly() }).strict().readonly(),
  }).strict().readonly(),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.literal('unavailable') }).strict().readonly(),
  }).strict().readonly(),
]);

const agentContext = {
  kind: 'context',
  context: 'agent',
  wire: 'agentId',
  codec: {
    mode: 'strict',
    typeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
    schema: sessionId,
  },
};

const descriptors = [
  {
    id: 'dsh-conversation-exporter#conversationExporter/export',
    service: 'conversationExporter',
    namespace: 'conversationExporter',
    method: 'export',
    invocation: agentContext,
    parameters: [{
      name: 'request',
      wire: 'request',
      source: 'json',
      codec: {
        mode: 'strict',
        typeSymbol: 'dsh-conversation-exporter#ConversationExportRequest',
        schema: exportRequest,
      },
    }],
    result: {
      mode: 'strict',
      typeSymbol: 'dsh-conversation-exporter#ConversationExportResult',
      schema: exportResult,
    },
  },
  {
    id: 'dsh-conversation-exporter#conversationExporter/turns',
    service: 'conversationExporter',
    namespace: 'conversationExporter',
    method: 'turns',
    invocation: agentContext,
    parameters: [],
    result: {
      mode: 'strict',
      typeSymbol: 'dsh-conversation-exporter#ConversationTurnsResult',
      schema: turnsResult,
    },
  },
];

export const TYPERT = {
  package: 'dsh-conversation-exporter',
  face: 'host',
  schemas: [],
  invocations: descriptors,
  model: { services: [], events: [], objects: [] },
};

export const TYPERT_REMOTE = {
  package: 'dsh-conversation-exporter',
  descriptors,
};

export default TYPERT_REMOTE;
