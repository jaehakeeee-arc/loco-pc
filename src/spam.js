// Repeated-message detector used by the built-in spam guard (!도배방지).
export class SpamGuard {
  constructor({ windowMs = 10000, now = () => Date.now() } = {}) {
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map();
  }

  #key(chatId, userId, text) {
    return chatId + '|' + userId + '|' + text;
  }

  #prune(list, now) {
    const cutoff = now - this.windowMs;
    while (list.length && list[0] < cutoff) list.shift();
  }

  record(chatId, userId, text, threshold) {
    const limit = Number(threshold);
    if (!Number.isFinite(limit) || limit <= 0) return { count: 0, shouldKick: false };
    const now = this.now();
    const key = this.#key(chatId, userId, text);
    const list = this.hits.get(key) ?? [];
    this.#prune(list, now);
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) {
      for (const [k, times] of this.hits) {
        this.#prune(times, now);
        if (!times.length) this.hits.delete(k);
      }
    }
    return { count: list.length, shouldKick: list.length >= limit };
  }

  clear(chatId, userId, text) {
    this.hits.delete(this.#key(chatId, userId, text));
  }

  clearChat(chatId) {
    const prefix = chatId + '|';
    for (const key of [...this.hits.keys()]) {
      if (key.startsWith(prefix)) this.hits.delete(key);
    }
  }
}
