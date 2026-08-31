/** Native DSH Web host plugin: agent-scoped Markdown export Remote. */

import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import {
  RequestBoundaryError,
  exportSessionSnapshot,
  listSessionTurnPreviews,
} from './lib/production.js';

export const name = 'conversation-exporter';
export const inject = ['agents'];

function currentAgentSnapshot(ctx) {
  const agent = ctx.agent;
  if (agent === undefined
    || typeof agent.id !== 'string'
    || agent.session === null
    || typeof agent.session !== 'object'
    || ctx.agents.get(agent.id) !== agent
    || String(agent.session.id) !== agent.id) {
    throw new Error('conversation exporter has no live agent scope');
  }
  return {
    sessionId: agent.id,
    snapshot: { session: agent.session.header, events: agent.session.events },
  };
}

function selectionFailure(error) {
  if (!(error instanceof RequestBoundaryError)) return undefined;
  if (error.message === 'select at least one conversation turn') return 'selection-empty';
  if (error.message === 'conversation turns changed; reload the selector') return 'selection-stale';
  return 'selection-invalid';
}

function report(ctx, error) {
  ctx.logger.warn(error instanceof Error ? error : new Error(String(error)));
}

/** Host capability resolved through DSH's authoritative Agent Context. */
export class ConversationExporterService extends TypertRemoteService {
  static inject = ['agents'];

  constructor(ctx) {
    super(ctx, 'conversationExporter');
  }

  async export(request) {
    try {
      const { sessionId, snapshot } = currentAgentSnapshot(this.ctx);
      const value = exportSessionSnapshot(sessionId, snapshot, request.selection);
      return { ok: true, value: { filename: value.filename, markdown: value.markdown } };
    } catch (error) {
      const code = selectionFailure(error);
      if (code !== undefined) return { ok: false, error: { code } };
      report(this.ctx, error);
      return { ok: false, error: { code: 'unavailable' } };
    }
  }

  async turns() {
    try {
      const { sessionId, snapshot } = currentAgentSnapshot(this.ctx);
      return { ok: true, value: listSessionTurnPreviews(sessionId, snapshot) };
    } catch (error) {
      report(this.ctx, error);
      return { ok: false, error: { code: 'unavailable' } };
    }
  }
}

/** Register one global Service whose receiver is rebound to each live Agent Context. */
export function apply(ctx) {
  new ConversationExporterService(ctx);
}
