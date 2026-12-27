// One HTTP layer for every feed this tool reads, so the size, content-type and credential
// rules live in one place. It returns the parsed body plus the headers a polite client needs.
// A source that says no (429, 403) is reported straight to the caller. A server-side failure
// or a lost connection may be asked once more, and it waits for its turn first, so the rhythm
// a source asked for never tightens on its own account.

import { setTimeout as sleep } from 'node:timers/promises';

const MAX_BYTES = 2_000_000;

export class FeedAccessError extends Error {
  constructor(status, retryAfter) {
    super(`The feed answered HTTP ${status}; its rules say to stop and not retry`
      + `${retryAfter ? ` (Retry-After ${retryAfter})` : ''}. Check the permission you were given before running again.`);
    this.status = status;
  }
}

export async function fetchJson(url, {
  contact,
  userAgent,
  token,
  headers = {},
  fetchImpl = globalThis.fetch,
  maxBytes = MAX_BYTES,
  signal,
  minIntervalMs = 0,
  sleepImpl,
  attempts = 2,
  allowNotModified = false,
} = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Feeds must use HTTPS and cannot embed credentials.');
  }
  const cozy = parsed.origin === 'https://cozy.markets' && parsed.pathname === '/trade-api/dev/v1/usual-prices';
  if ((!cozy || !userAgent) && (!contact || !/^[!-~]+@[!-~]+$/.test(contact))) {
    throw new Error('Provide a contact email for requests to the feed.');
  }
  let failure = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal?.throwIfAborted();
    if (failure) {
      const delay = minIntervalMs || 1_000;
      await (sleepImpl ? sleepImpl(delay) : sleep(delay, undefined, { signal }));
    }
    let response;
    const timeout = AbortSignal.timeout(12_000);
    try {
      response = await fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': cozy && userAgent ? userAgent : `Minerva-Market-Import/2.0 (${contact})`,
          ...headers,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      signal?.throwIfAborted();
      failure = error;
      continue;
    }
    if (allowNotModified && response.status === 304) return { notModified: true };
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429 || response.status === 403 || response.status === 401) {
        throw new FeedAccessError(response.status, response.headers.get('retry-after'));
      }
      failure = new Error(`The feed returned HTTP ${response.status}.`);
      if (response.status < 500 || attempt >= attempts) throw failure;
      continue;
    }
    if (!/^application\/(?:json|[^;]+\+json)(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new Error('The feed must return JSON, not a webpage.');
    }
    return {
      data: JSON.parse(await readText(response, maxBytes)),
      ...(cozy ? { etag: response.headers.get('etag') } : {}),
      snapshotVersion: response.headers.get('x-fm-snapshot-version'),
      retryAfter: response.headers.get('retry-after'),
    };
  }
  throw failure;
}

async function readText(response, maxBytes) {
  if (!response.body?.getReader) return response.text();
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error(`The feed response exceeds ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}
