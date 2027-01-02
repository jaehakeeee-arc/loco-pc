// 홍보(링크) 방지: !홍보방지켜기, !홍보링크설정, !홍보링크목록, !홍보링크삭제
import { normalizeLink } from '../util.js';

export function handlePromoToggle({ chat, store }) {
  const on = !store.get(chat).promoGuard.on;
  store.update(chat, (entry) => {
    entry.promoGuard = { on };
  });
  return {
    reply: on ? '홍보방지 ON · 허용 목록에 없는 링크 메시지를 가립니다.' : '홍보방지 OFF',
  };
}

export function handlePromoAdd({ chat, rest, store }) {
  const raw = (rest || '').trim();
  if (!raw) return { reply: '사용법: !홍보링크설정 <링크>' };
  const normalized = normalizeLink(raw);
  if (!normalized) return { reply: '링크를 확인해 주세요.' };
  store.update(chat, (entry) => {
    if (!entry.promoLinks.map(normalizeLink).includes(normalized)) entry.promoLinks.push(raw);
  });
  return { reply: '허용 링크 추가: ' + raw };
}

export function handlePromoList({ chat, store }) {
  const links = store.get(chat).promoLinks;
  if (!links.length) {
    return { reply: '허용된 홍보 링크가 없어요. !홍보링크설정 <링크> 로 추가하세요.' };
  }
  return {
    reply: '허용 링크 (' + links.length + '개)\n' + links.map((link, i) => i + 1 + '. ' + link).join('\n'),
  };
}

export function handlePromoRemove({ chat, rest, store }) {
  const raw = (rest || '').trim();
  if (!raw) return { reply: '사용법: !홍보링크삭제 <링크>' };
  const target = normalizeLink(raw);
  let removed = false;
  store.update(chat, (entry) => {
    const before = entry.promoLinks.length;
    entry.promoLinks = entry.promoLinks.filter((link) => normalizeLink(link) !== target);
    removed = entry.promoLinks.length < before;
  });
  return { reply: removed ? '삭제됨: ' + raw : '목록에 없는 링크이에요: ' + raw };
}

export const commands = [
  { name: '홍보방지켜기', aliases: [], admin: true, handler: handlePromoToggle },
  { name: '홍보링크설정', aliases: [], admin: true, handler: handlePromoAdd },
  { name: '홍보링크목록', aliases: [], admin: true, handler: handlePromoList },
  { name: '홍보링크삭제', aliases: [], admin: true, handler: handlePromoRemove },
];
