/** Native DSH Web host plugin: Host-bound view-scoped Markdown export Remote. */

import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import {
  RequestBoundaryError,
  exportSessionSnapshot,
  listSessionTurnPreviews,
} from './lib/production.js';

export const name = 'conversation-exporter';
export const inject = ['sessionQuery'];

async function currentViewSnapshot(ctx) {
  const sessionId = ctx.viewSessionId;
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('conversation exporter has no live view scope');
  }
  const observation = await ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' });
  try {
    if (observation === null
      || typeof observation !== 'object'
      || observation.header === null
      || typeof observation.header !== 'object'
      || String(observation.header.id) !== sessionId
      || !Array.isArray(observation.events)) {
      throw new Error('conversation exporter received a mismatched view snapshot');
    }
    return {
      sessionId,
      snapshot: { session: observation.header, events: [...observation.events] },
    };
  } finally {
    observation?.[Symbol.dispose]?.();
  }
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

/** Host capability resolved through DSH's physical Web-view Context. */
export class ConversationExporterService extends TypertRemoteService {
  static inject = ['sessionQuery'];

  constructor(ctx) {
    super(ctx, 'conversationExporter');
  }

  async export(request) {
    try {
      const { sessionId, snapshot } = await currentViewSnapshot(this.ctx);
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
      const { sessionId, snapshot } = await currentViewSnapshot(this.ctx);
      return { ok: true, value: listSessionTurnPreviews(sessionId, snapshot) };
    } catch (error) {
      report(this.ctx, error);
      return { ok: false, error: { code: 'unavailable' } };
    }
  }
}

/** Register one global Service whose receiver is rebound to each physical Web-view Context. */
export function apply(ctx) {
  new ConversationExporterService(ctx);
}
