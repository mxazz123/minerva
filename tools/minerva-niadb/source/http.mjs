// One HTTP layer for every feed this tool reads, so the size, content-type and credential
// rules live in one place. It returns the parsed body plus the headers a polite client needs.
// A source that says no (429, 403) is reported straight to the caller. A server-side failure
// or a lost connection may be asked once more, and it waits for its turn first, so the rhythm
// a source asked for never tightens on its own account.

const MAX_BYTES = 2_000_000;

export async function fetchJson(url, {
  contact,
  token,
  headers = {},
  fetchImpl = globalThis.fetch,
  maxBytes = MAX_BYTES,
  signal,
  minIntervalMs = 0,
  sleepImpl,
  attempts = 2,
} = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Feeds must use HTTPS and cannot embed credentials.');
  }
  if (!contact || !/^[!-~]+@[!-~]+$/.test(contact)) {
    throw new Error('Provide a contact email for requests to the feed.');
  }
  let failure = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (failure) await (sleepImpl ?? defaultSleep)(minIntervalMs || 1_000);
    let response;
    try {
      response = await fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': `Minerva-Market-Import/2.0 (${contact})`,
          ...headers,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        redirect: 'error',
        signal: signal ?? AbortSignal.timeout(12_000),
      });
    } catch (error) {
      failure = error;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429 || response.status === 403) {
        const retryAfter = response.headers.get('retry-after');
        throw new Error(`The feed answered HTTP ${response.status}; its rules say to stop and not retry`
          + `${retryAfter ? ` (Retry-After ${retryAfter})` : ''}. Check the permission you were given before running again.`);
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

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
