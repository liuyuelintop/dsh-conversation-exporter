/**
 * Deterministic DSH Web production core.
 *
 * The Host Remote service supplies one agent-owned live Session. This module
 * extracts, filters, previews, and renders that snapshot; it never resolves a
 * caller-provided identity.
 */

import { extractConversation } from './extract.js';
import { markdownFilename } from './filename.js';
import { renderConversation } from './render.js';

export const MAX_TURN_PREVIEW_CHARACTERS = 180;

export class RequestBoundaryError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'RequestBoundaryError';
    this.status = status;
  }
}

function canonicalSessionSnapshot(requestedSessionId, snapshot) {
  if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new TypeError('agent session returned no snapshot object');
  }
  if (snapshot.session === null || typeof snapshot.session !== 'object' || Array.isArray(snapshot.session)) {
    throw new TypeError('agent session returned no session header');
  }
  if (String(snapshot.session.id) !== requestedSessionId) {
    throw new TypeError('agent session returned a different session');
  }
  if (!Array.isArray(snapshot.events)) {
    throw new TypeError('agent session returned no event array');
  }
  return extractConversation(snapshot.events);
}

function selectionIndexes(selection, entryCount) {
  if (selection === null || typeof selection !== 'object' || Array.isArray(selection)) {
    throw new RequestBoundaryError(400, 'turn selection must be a JSON object');
  }
  const hasInclude = Object.hasOwn(selection, 'include');
  const hasExclude = Object.hasOwn(selection, 'exclude');
  const hasBits = Object.hasOwn(selection, 'bits');
  if (hasBits) {
    if (Object.keys(selection).some((key) => key !== 'bits' && key !== 'count')
      || typeof selection.bits !== 'string'
      || selection.count !== entryCount
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(selection.bits)) {
      throw new RequestBoundaryError(400, 'turn selection contains an invalid bitset');
    }
    const bytes = Buffer.from(selection.bits, 'base64');
    if (bytes.length !== Math.ceil(entryCount / 8) || bytes.toString('base64') !== selection.bits) {
      throw new RequestBoundaryError(400, 'turn selection contains an invalid bitset');
    }
    const unusedBits = bytes.length * 8 - entryCount;
    if (unusedBits > 0 && (bytes.at(-1) >> (8 - unusedBits)) !== 0) {
      throw new RequestBoundaryError(400, 'turn selection contains an invalid bitset');
    }
    const indexes = new Set();
    for (let index = 0; index < entryCount; index++) {
      if ((bytes[index >> 3] & (1 << (index & 7))) !== 0) indexes.add(index);
    }
    return { mode: 'include', indexes };
  }
  if (hasInclude === hasExclude
    || Object.keys(selection).some((key) => key !== 'include' && key !== 'exclude' && key !== 'count')) {
    throw new RequestBoundaryError(400, 'turn selection must contain exactly one of include or exclude');
  }
  if (selection.count !== entryCount) {
    throw new RequestBoundaryError(400, 'conversation turns changed; reload the selector');
  }
  const mode = hasInclude ? 'include' : 'exclude';
  const indexes = selection[mode];
  if (!Array.isArray(indexes)) {
    throw new RequestBoundaryError(400, `turn selection ${mode} must be an array`);
  }
  const unique = new Set();
  for (const index of indexes) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= entryCount) {
      throw new RequestBoundaryError(400, 'turn selection contains an out-of-range index');
    }
    if (unique.has(index)) {
      throw new RequestBoundaryError(400, 'turn selection contains a duplicate index');
    }
    unique.add(index);
  }
  return { mode, indexes: unique };
}

/** Filter canonical entries without allowing selection order to alter chronology. */
export function selectConversationEntries(entries, selection = undefined) {
  if (selection === undefined) return entries;
  const { mode, indexes } = selectionIndexes(selection, entries.length);
  const selected = entries.filter((_entry, index) =>
    mode === 'include' ? indexes.has(index) : !indexes.has(index));
  if (selected.length === 0) {
    throw new RequestBoundaryError(400, 'select at least one conversation turn');
  }
  return selected;
}

function shortPreview(value) {
  const readable = value.replace(/\s+/gu, ' ').trim();
  const characters = Array.from(readable);
  if (characters.length <= MAX_TURN_PREVIEW_CHARACTERS) return readable;
  return `${characters.slice(0, MAX_TURN_PREVIEW_CHARACTERS - 1).join('')}…`;
}

/** Build the minimal browser selector model from one privacy-filtered conversation. */
export function listSessionTurnPreviews(requestedSessionId, snapshot) {
  const { entries } = canonicalSessionSnapshot(requestedSessionId, snapshot);
  return {
    turns: entries.map((entry, index) => ({
      index,
      human: shortPreview(entry.humans.join(' / ')),
      assistant: entry.assistant === null ? null : shortPreview(entry.assistant),
    })),
  };
}

/** Run the accepted export core against one immutable live-Session snapshot. */
export function exportSessionSnapshot(requestedSessionId, snapshot, selection = undefined) {
  const { title, entries, stats } = canonicalSessionSnapshot(requestedSessionId, snapshot);
  const selectedEntries = selectConversationEntries(entries, selection);
  return {
    sessionId: requestedSessionId,
    title,
    entries: selectedEntries,
    filename: markdownFilename(requestedSessionId, title),
    markdown: renderConversation(selectedEntries, title),
    stats,
  };
}
