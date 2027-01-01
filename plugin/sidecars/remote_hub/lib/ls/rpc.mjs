/**
 * Connect RPC relay to the Antigravity Language Server.
 *
 * Ported from L1M80/porta `packages/proxy/src/rpc.ts` and
 * `packages/proxy/src/transport-hints.ts` (MIT, see LICENSE.porta).
 *
 * Translates calls into Connect RPC (JSON over HTTP/S) requests against the
 * Language Server's `exa.language_server_pb.LanguageServerService`.
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export const SERVICE_PREFIX = 'exa.language_server_pb.LanguageServerService';
export const CONVERSATION_SERVICE_PREFIX = 'product.v1.ConversationService';
const DEFAULT_TIMEOUT_MS = 30_000;

const transportHints = new Map();

function transportKey(target) {
  return `${target.httpsPort}:${target.csrfToken}`;
}

/** A window LS speaks HTTPS; since Antigravity 2.43 a hub may speak plain HTTP. */
export function getTransportOrder(target) {
  const preferred = transportHints.get(transportKey(target));
  if (preferred === 'http') return ['http', 'https'];
  if (preferred === 'https') return ['https', 'http'];
  return target.preferHttp ? ['http', 'https'] : ['https', 'http'];
}

export function rememberSuccessfulTransport(target, protocol) {
  transportHints.set(transportKey(target), protocol);
}

export function forgetTransportHint(target) {
  transportHints.delete(transportKey(target));
}

/** Errors indicating we tried TLS on a plaintext port. */
export function isTlsProtocolError(err) {
  if (!(err instanceof Error)) return false;
  const code = err.code;
  return (
    code === 'EPROTO' ||
    code === 'ECONNRESET' ||
    err.message.includes('packet length too long') ||
    err.message.includes('wrong version number')
  );
}

export class RPCError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'RPCError';
    this.code = code;
  }
}

class TransportFailure extends Error {
  constructor(cause, attempted) {
    super(String(cause), { cause });
    this.name = 'TransportFailure';
    this.attempted = attempted;
  }
}

export class RPCClient {
  constructor(discovery) {
    this.discovery = discovery;
  }

  /** Call a Connect RPC method on LanguageServerService. Tries the last successful transport first. */
  async call(method, body = {}, instance) {
    return this.callService(SERVICE_PREFIX, method, body, instance);
  }

  /** Call a Connect RPC method on official `product.v1.ConversationService`. */
  async callConversationService(method, body = {}, instance) {
    return this.callService(CONVERSATION_SERVICE_PREFIX, method, body, instance);
  }

  /** Call a Connect RPC method on an explicit service prefix. */
  async callService(servicePrefix, method, body = {}, instance) {
    const ls = instance ?? (await this.discovery.getInstance());
    if (!ls) {
      throw new RPCError('No Language Server instance found', 'unavailable');
    }

    try {
      const { value } = await this.withTransportFallback(ls, (protocol) =>
        protocol === 'https'
          ? this.post(ls, method, body, true, servicePrefix)
          : this.post(ls, method, body, false, servicePrefix)
      );

      if (value.statusCode < 200 || value.statusCode >= 300) {
        let parsed = {};
        try {
          parsed = JSON.parse(value.body);
        } catch {
          // Not JSON
        }

        if (value.statusCode === 401 || value.statusCode === 403 || parsed.code === 'unauthenticated') {
          this.discovery.invalidate();
          throw new RPCError(
            parsed.message ?? 'Authentication failed - CSRF token may have changed',
            'unauthenticated'
          );
        }

        throw new RPCError(
          parsed.message ?? `RPC ${method} failed with status ${value.statusCode}`,
          parsed.code ?? 'unknown'
        );
      }

      return JSON.parse(value.body);
    } catch (err) {
      if (err instanceof RPCError) throw err;

      forgetTransportHint(ls);
      this.discovery.invalidate();
      const failure =
        err instanceof TransportFailure ? err : new TransportFailure(err, [getTransportOrder(ls)[0]]);
      const attemptLabel =
        failure.attempted.length > 1
          ? ` (tried ${failure.attempted.map((p) => p.toUpperCase()).join('+')})`
          : '';
      throw new RPCError(
        `Failed to connect to Language Server on port ${ls.httpsPort}${attemptLabel}: ${failure.cause}`,
        'unavailable'
      );
    }
  }

  async withTransportFallback(ls, attempt) {
    const order = getTransportOrder(ls);
    const attempted = [];
    let lastError;

    for (let index = 0; index < order.length; index++) {
      const protocol = order[index];
      attempted.push(protocol);
      try {
        const value = await attempt(protocol);
        rememberSuccessfulTransport(ls, protocol);
        return { value, protocol };
      } catch (err) {
        lastError = err;
        if (index === order.length - 1) break;
        // Transport hints only reorder the probe. Only switch protocols when the
        // failure still looks like a protocol mismatch.
        if (isTlsProtocolError(err)) continue;
        break;
      }
    }

    throw new TransportFailure(lastError, attempted);
  }

  post(ls, method, body, useTls, servicePrefix = SERVICE_PREFIX) {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const headers = {
        'Content-Type': 'application/json',
        ...(servicePrefix !== SERVICE_PREFIX ? { 'Connect-Protocol-Version': '1' } : {}),
        'x-codeium-csrf-token': ls.csrfToken,
        'x-antigravity-csrf-token': ls.csrfToken,
        'Content-Length': Buffer.byteLength(payload),
      };
      const opts = {
        hostname: '127.0.0.1',
        port: ls.httpsPort,
        path: `/${servicePrefix}/${method}`,
        method: 'POST',
        headers,
        ...(useTls ? { rejectUnauthorized: false } : {}),
      };

      const requestFn = useTls ? httpsRequest : httpRequest;
      // The Language Server serves a self-signed certificate on loopback only
      // (hostname is pinned to 127.0.0.1 above), so certificate verification is skipped.
      const req = requestFn(opts, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({ statusCode: res.statusCode ?? 500, body: Buffer.concat(chunks).toString('utf-8') });
        });
        res.on('error', reject);
      });
      req.setTimeout(ls.timeoutMs ?? DEFAULT_TIMEOUT_MS, () => {
        req.destroy(new Error(`RPC ${method} timed out`));
      });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }
}

const OVERSIZED_RE = /step at offset (\d+) larger than \d+ byte limit/;

/** Return the oversized step offset from an LS error, or -1. */
export function oversizedStepOffset(err) {
  if (!(err instanceof RPCError)) return -1;
  const m = err.message.match(OVERSIZED_RE);
  return m ? parseInt(m[1], 10) : -1;
}

/** Is this a known LS serialization error we can skip past? */
export function isRecoverableStepError(err) {
  if (!(err instanceof RPCError)) return false;
  if (OVERSIZED_RE.test(err.message)) return true;
  return err.message.includes('invalid UTF-8');
}

/** Max total steps to skip in one fetch loop. */
export const MAX_SKIP = 1000;

/** Placeholder injected for steps the LS cannot serialize. */
export function placeholderStep(reason) {
  return {
    type: 'CORTEX_STEP_TYPE_USER_INPUT',
    status: 'CORTEX_STEP_STATUS_DONE',
    _corrupted: true,
    _corruptedReason: reason,
    userInput: { items: [{ text: `_(${reason})_` }] },
  };
}
