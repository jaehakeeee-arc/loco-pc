// LOCO protocol constants.
// APP_VERSION tracks the current KakaoTalk Android release; override with KAKAO_APP_VERSION if it changes.

const env = typeof process !== 'undefined' && process.env ? process.env : {};

function int(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const BOOKING_HOST = env.KAKAO_BOOKING_HOST || 'booking-loco.kakao.com';
export const BOOKING_PORT = int(env.KAKAO_BOOKING_PORT, 443);
export const CHECKIN_HOST_FALLBACK = 'ticket-loco.kakao.com';
export const CHECKIN_PORTS_FALLBACK = [995, 8080, 443];
export const LOGIN_BASE_URL = env.KAKAO_LOGIN_BASE_URL || 'https://katalk.kakao.com';

// RSA public key LOCO uses to wrap the per-connection AES key during the handshake.
export const LOCO_RSA_PUBLIC_KEY_DER_B64 =
  'MIIBCAKCAQEAo7B26MRFhR8ZpnDCMarG20Lv0JcX0GBIpcxWkGzRqye53zf/1QF+fBOhQFtdHD5IeaakmdPGGKckcrC1DKXvHvbupwNp2UE/5mLY4rR5qfchQu5wzubCr' +
  'RIEXVKyXEogSiiWjjfwumpJ7j7J8qx6ZRhBYPIvYsQ6QGfNjSpvE9m4KYqwAnY9I' +
  '2ydGHnX/OW4+pEIgrIeFSR+DQokeRMI5RmDYUQC6foDBXxX6eF4scw5/mcojvxGGUXLyqEdH8wSPnULhh8NRH6+PBFfQRpC3JXdsh2kJ3SlvLHd9/pfEGKAEMdPNvMcQO/P4on9gbq6RKZVamwwEhBBS2Ajw/RjcQIBAw==';

export const HANDSHAKE_KEY_ENCRYPT_TYPE = int(env.KAKAO_KEY_ENCRYPT_TYPE, 0x10);
export const HANDSHAKE_ENCRYPT_TYPE = int(env.KAKAO_ENCRYPT_TYPE, 0x3);

// Current KakaoTalk Android release (2026-12-23).
export const APP_VERSION = env.KAKAO_APP_VERSION || '26.11.1';
export const OS = 'android';
// Keep in sync with the default device model (SM-T875N = Galaxy Tab S7, Android 13 / API 33).
export const OS_VERSION = env.KAKAO_OS_VERSION || '13';
export const OS_API_LEVEL = env.KAKAO_OS_API_LEVEL || '33';
export const LANG = 'ko';
export const COUNTRY_ISO = 'KR';
export const MCCMNC = '99999';
export const PROTOCOL_VERSION = '1';
export const DTYPE = 2;

export const AGENT_HEADER = `${OS}/${APP_VERSION}/${LANG}`;
export const USER_AGENT = `KT/${APP_VERSION} An/${OS_VERSION} ${LANG}`;
export const XVC_SEEDS = (env.KAKAO_XVC_SEEDS || 'BARD,DANTE,SIAN').split(',');

export const PING_INTERVAL_MS = int(env.KAKAO_PING_MS, 30000);
export const REQUEST_TIMEOUT_MS = 15000;
