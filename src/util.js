// Small helpers shared by the script engine and admin helpers.

export function parseJsonLossless(value) {
  const fixed = String(value).replace(
    /"(?:[^"\\]|\\.)*"|(?<![\d.eE+-])-?\d{16,}(?![\d.eE])/g,
    (m) => (m.startsWith('"') ? m : '"' + m + '"'),
  );
  return JSON.parse(fixed);
}

export function parseAttachment(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = parseJsonLossless(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Normalizes a BSON Long / bigint / numeric string to a decimal string id. */
export function idStr(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object' && 'high' in value && 'low' in value) {
    return ((BigInt(value.high >>> 0) << 32n) | BigInt(value.low >>> 0)).toString();
  }
  const text = String(value).trim();
  return /^-?\d+$/.test(text) ? text : null;
}

export function parseMentions(attachment) {
  const data = parseAttachment(attachment);
  const list = Array.isArray(data.mentions) ? data.mentions : [];
  const ids = [];
  for (const mention of list) {
    const id = idStr(mention?.user_id ?? mention?.userId);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

const URL_RE = /\b(?:https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|(?:[a-z0-9-]+\.)+(?:com|net|org|kr|co|io|me|gg|ly|xyz|link|app|site|info|biz|tv|to|kakao)(?:\/[^\s<>"']*)?)/gi;

export function extractLinks(text) {
  if (typeof text !== 'string') return [];
  return (text.match(URL_RE) ?? []).map((link) =>
    link.replace(/[)\].,!?;:'"]+$/, '').toLowerCase(),
  );
}

export function normalizeLink(link) {
  return String(link ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

export function isLinkAllowed(link, allowed = []) {
  const target = normalizeLink(link);
  return allowed.some((entry) => {
    const base = normalizeLink(entry);
    return (
      base.length > 0 &&
      (target === base || target.startsWith(base + '/') || target.startsWith(base + '?'))
    );
  });
}

export function disallowedLinks(text, allowed = []) {
  return extractLinks(text).filter((link) => !isLinkAllowed(link, allowed));
}

/** Parses "!명령 인자..." into { name, args, rest }, or null when not a command. */
export function parseCommand(text, prefix = '!') {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith(prefix)) return null;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return null;
  const match = /^(\S+)(?:\s+(.*))?$/s.exec(body);
  if (!match) return null;
  const rest = (match[2] ?? '').trim();
  return {
    name: match[1],
    args: rest ? rest.split(/\s+/).filter(Boolean) : [],
    rest,
  };
}

export const OPEN_PERM = {
  OWNER: 1,
  NONE: 2,
  MANAGER: 4,
  BOT: 8,
};

export function isAdminPerm(perm) {
  const n = Number(perm);
  if (!Number.isFinite(n)) return false;
  return (n & OPEN_PERM.OWNER) === OPEN_PERM.OWNER || (n & OPEN_PERM.MANAGER) === OPEN_PERM.MANAGER;
}
