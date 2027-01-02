// Anti-abuse pacing for outgoing LOCO traffic.
// Goal: make the bot look like a slow, human, well-behaved client so Kakao's spam heuristics
// never flag the account. Every outgoing message goes through SendScheduler.enqueue().

const env = (typeof process !== 'undefined' && process.env) ? process.env : {};

export const RATE_LIMIT_STATUSES = new Set([
  -14, -20, -21, -30, -32, // too many requests / daily limits
  13,                       // too many attempts
  27,                       // account restricted
]);

export const rand = (min, max) => min + Math.random() * (max - min);
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

export const SAFETY_DEFAULTS = {
  enabled: env.LOCO_SAFETY !== 'off',

  // Per-chat pacing: time between two messages in the same room.
  chatGapMinMs: num(env.LOCO_SAFETY_CHAT_GAP_MIN, 2600),
  chatGapMaxMs: num(env.LOCO_SAFETY_CHAT_GAP_MAX, 5200),

  // Typing simulation: people don't answer in 50ms.
  typingBaseMs: num(env.LOCO_SAFETY_TYPING_BASE, 750),
  typingPerCharMs: num(env.LOCO_SAFETY_TYPING_PER_CHAR, 95),
  typingMinMs: 700,
  typingMaxMs: 6500,
  typingJitter: 0.25,

  // Global sustained rate (messages per minute) and burst allowance.
  globalPerMin: num(env.LOCO_SAFETY_RPM, 10),
  globalBurst: num(env.LOCO_SAFETY_BURST, 3),

  // Hard ceilings.
  hourlyCap: num(env.LOCO_SAFETY_HOURLY, 90),
  dailyCap: num(env.LOCO_SAFETY_DAILY, 600),

  // Identical text to the same room inside this window is dropped.
  duplicateWindowMs: num(env.LOCO_SAFETY_DUP_MS, 12000),

  // After every N sent messages take a longer "person stepped away" pause.
  breatheEvery: 15,
  breatheMinMs: 15000,
  breatheMaxMs: 45000,

  // KST 02:00-07:00: activity slows down (humans sleep).
  quietStartHour: 2,
  quietEndHour: 7,
  quietMultiplier: 2.5,

  // Server-side throttle backoff.
  cooldownBaseMs: 60000,
  cooldownMaxMs: 1800000,
};

export function describeRateStatus(status) {
  switch (status) {
    case -14: return '요청 과다';
    case -20: return '일일 요청 한도 초과';
    case -21: return '요청 과다';
    case -30: return '순간 요청 과다';
    case -32: return '일일 한도 초과';
    case 13: return '시도 횟수 초과';
    case 27: return '계정 제한';
    default: return 'status ' + status;
  }
}

export class SendScheduler {
  constructor({ log = () => {}, options = {} } = {}) {
    this.log = log;
    this.opt = { ...SAFETY_DEFAULTS, ...options };
    this.queue = [];
    this.running = false;
    this.aborted = null;

    this.cooldownUntil = 0;
    this.cooldownStep = 0;

    this.tokens = this.opt.globalBurst;
    this.tokensAt = Date.now();
    this.lastGlobalSend = 0;

    this.lastChat = new Map();
    this.lastText = new Map();
    this.sentAt = [];
    this.sentCount = 0;
    this.nextBreatheAt = 0;
    this.throttleLogAt = 0;
  }

  get enabled() { return this.opt.enabled !== false; }
  get cooldownRemainingMs() { return Math.max(0, this.cooldownUntil - Date.now()); }

  #kstHour() {
    return new Date(Date.now() + 9 * 3600 * 1000).getUTCHours();
  }

  #quietMultiplier() {
    const o = this.opt;
    if (o.quietMultiplier <= 1) return 1;
    const h = this.#kstHour();
    return (h >= o.quietStartHour && h < o.quietEndHour) ? o.quietMultiplier : 1;
  }

  #prune(now) {
    const cut = now - 24 * 3600 * 1000;
    while (this.sentAt.length && this.sentAt[0] < cut) this.sentAt.shift();
  }

  #refill(now) {
    const rate = this.opt.globalPerMin / 60000;
    this.tokens = Math.min(this.opt.globalBurst, this.tokens + (now - this.tokensAt) * rate);
    this.tokensAt = now;
  }

  /** Server told us we're going too fast: back off exponentially. */
  noteFailure(status) {
    if (!RATE_LIMIT_STATUSES.has(Number(status))) return false;
    const o = this.opt;
    this.cooldownStep = Math.min(this.cooldownStep + 1, 8);
    const wait = Math.min(o.cooldownBaseMs * Math.pow(2, this.cooldownStep - 1), o.cooldownMaxMs);
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + wait);
    this.log('안전모드: 카카오 속도 제한(' + describeRateStatus(Number(status)) + ') 감지 → ' + Math.round(wait / 1000) + '초간 전송을 멈춥니다');
    return true;
  }

  #dedupKey(chatId, text) { return chatId + '\u0000' + text; }

  abort(err) {
    this.aborted = err || new Error('disconnected');
    const q = this.queue.splice(0);
    for (const job of q) {
      try { job.reject(this.aborted); } catch {}
    }
  }

  reset() {
    this.aborted = null;
  }

  stats() {
    const now = Date.now();
    this.#prune(now);
    const lastHour = this.sentAt.filter((t) => now - t < 3600 * 1000).length;
    const lastDay = this.sentAt.length;
    return {
      sentTotal: this.sentCount,
      lastHour,
      lastDay,
      queued: this.queue.length,
      cooldownMs: this.cooldownRemainingMs,
      quiet: this.#quietMultiplier() > 1,
    };
  }

  enqueue(chatId, text, doSend, opts = {}) {
    return new Promise((resolve, reject) => {
      const label = String(text ?? '');
      this.queue.push({
        chatId: String(chatId),
        text: label,
        dedupKey: opts.dedupKey !== undefined ? String(opts.dedupKey) : label,
        doSend,
        resolve,
        reject,
      });
      if (!this.running) this.#pump();
    });
  }

  async #pump() {
    this.running = true;
    try {
      while (this.queue.length) {
        if (this.aborted) {
          const job = this.queue.shift();
          try { job.reject(this.aborted); } catch {}
          continue;
        }
        const job = this.queue[0];
        try {
          const body = await this.#runJob(job);
          this.queue.shift();
          job.resolve(body);
        } catch (e) {
          this.queue.shift();
          job.reject(e);
        }
      }
    } finally {
      this.running = false;
    }
  }

  async #runJob(job) {
    const o = this.opt;
    if (!this.enabled) return this.#deliver(job);

    const started = Date.now();
    const mult = this.#quietMultiplier();

    // Plan this message's "human" delay once: think time + typing time + per-room gap + bucket + breathe pause.
    const typingBase = Math.min(o.typingMaxMs, o.typingBaseMs + job.text.length * o.typingPerCharMs);
    const typing = typingBase * (1 + rand(-o.typingJitter, o.typingJitter)) * mult;
    const chatGap = rand(o.chatGapMinMs, o.chatGapMaxMs) * mult;
    const chatWait = (this.lastChat.get(job.chatId) ?? 0) + chatGap - started;
    this.#refill(started);
    const bucketWait = this.tokens >= 1 ? 0 : (1 - this.tokens) / (o.globalPerMin / 60000);
    const pauseWait = this.nextBreatheAt - started;
    const delay = Math.max(typing, chatWait, bucketWait, pauseWait, 0);

    // Wait out our own delay and any server-imposed cooldown.
    for (;;) {
      if (this.aborted) throw this.aborted;
      const now = Date.now();
      const target = Math.max(started + delay, this.cooldownUntil);
      if (now < target) {
        await sleep(Math.min(target - now, 30000));
        continue;
      }
      break;
    }

    const now = Date.now();

    // Hard caps.
    this.#prune(now);
    if (this.sentAt.filter((t) => now - t < 3600 * 1000).length >= o.hourlyCap) {
      throw new Error('안전 한도 도달: 시간당 ' + o.hourlyCap + '건 전송 제한 중입니다');
    }
    if (this.sentAt.length >= o.dailyCap) {
      throw new Error('안전 한도 도달: 하루 ' + o.dailyCap + '건 전송 제한 중입니다');
    }

    // Duplicate suppression (checked right before sending).
    const dk = this.#dedupKey(job.chatId, job.dedupKey);
    const prev = this.lastText.get(dk) ?? 0;
    if (now - prev < o.duplicateWindowMs) {
      this.log('안전모드: 같은 방에 같은 내용(' + JSON.stringify(job.dedupKey.slice(0, 20)) + ')이 ' + Math.round((now - prev) / 1000) + '초 전 전송돼서 건너뜁니다');
      return { status: 0, suppressed: true };
    }

    // Consume one token and deliver.
    this.#refill(now);
    this.tokens = Math.max(0, this.tokens - 1);
    this.lastGlobalSend = now;
    if (this.nextBreatheAt && now >= this.nextBreatheAt) this.nextBreatheAt = 0;
    return this.#deliver(job, now);
  }

  async #deliver(job, now = Date.now()) {
    let body;
    try {
      body = await job.doSend();
    } catch (e) {
      if (e && e.status !== undefined) this.noteFailure(e.status);
      throw e;
    }
    if (this.enabled) {
      this.cooldownStep = 0;
      this.sentAt.push(now);
      this.sentCount++;
      this.lastChat.set(job.chatId, now);
      this.lastText.set(this.#dedupKey(job.chatId, job.dedupKey), now);
      if (this.lastText.size > 2000) {
        const cut = now - this.opt.duplicateWindowMs;
        for (const [k, t] of this.lastText) if (t < cut) this.lastText.delete(k);
      }
      if (this.sentCount % this.opt.breatheEvery === 0) {
        this.nextBreatheAt = now + rand(this.opt.breatheMinMs, this.opt.breatheMaxMs);
      }
    }
    return body;
  }
}
