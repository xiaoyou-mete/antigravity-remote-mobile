/**
 * Official Connect HTTP+JSON `product.v1.ConversationService` client used in
 * direct Language Server mode for Desktop-identical conversation filtering & titles.
 */
export class AntigravityBridge {
  constructor({ lsAddress, csrfToken } = {}) {
    this.lsAddress = lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS ?? '';
    this.csrfToken = csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN ?? '';
    this.lsStatus = {
      available: false,
      lastCheckedAt: 0,
      lastError: '',
    };
  }

  hasConversationServiceConfig() {
    return Boolean(this.lsAddress && this.csrfToken);
  }

  async callConversationService(method, body = {}) {
    if (!this.hasConversationServiceConfig()) {
      this.lsStatus = {
        available: false,
        lastCheckedAt: Date.now(),
        lastError: 'ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN not provided to process',
      };
      return { ok: false, error: this.lsStatus.lastError };
    }

    const url = `http://${this.lsAddress}/product.v1.ConversationService/${method}`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': this.csrfToken,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const text = await res.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = { raw: text };
      }

      if (!res.ok) {
        const msg = json.message || json.error || `HTTP ${res.status}`;
        this.lsStatus = { available: false, lastCheckedAt: Date.now(), lastError: msg };
        return { ok: false, status: res.status, error: msg };
      }

      this.lsStatus = { available: true, lastCheckedAt: Date.now(), lastError: '' };
      return { ok: true, data: json };
    } catch (err) {
      const msg = err?.name === 'AbortError' ? 'ConversationService timeout' : String(err?.message || err);
      this.lsStatus = { available: false, lastCheckedAt: Date.now(), lastError: msg };
      return { ok: false, error: msg };
    }
  }

  getStatus() {
    return {
      configured: this.hasConversationServiceConfig(),
      available: this.lsStatus.available,
      lastError: this.lsStatus.lastError,
    };
  }
}
