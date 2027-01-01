import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import * as cfg from './config.js';

export const STATUS = {
  OK: 0,
  BAD_PASSWORD: 12,
  LOGIN_FAILED: 30,
  DEVICE_NOT_REGISTERED: -100,
  ANOTHER_LOGON: -101,
  UPGRADE_REQUIRED: -999,
};

const STATUS_HINTS = {
  12: '비밀번호가 올바르지 않아요',
  13: '로그인 시도가 너무 많아요. 잠시 후 다시 시도하세요',
  16: '카카오 계정이 없어요 (이메일 확인)',
  26: '휴면 계정이에요. 카카오톡 앱이나 kakao.com에서 한 번 로그인한 뒤 다시 시도하세요',
  27: '계정이 제한 상태예요',
  30: '이메일/비밀번호가 틀렸거나 다른 기기 세션이 자리를 차지하고 있어요 (KAKAO_FORCE=true로 덮어쓰기)',
  31: '이메일 인증이 안 된 계정이에요',
  [-20]: '오늘 요청 한도를 초과했어요',
  [-30]: '일시적으로 요청이 너무 많아요. 몇 분 쉬었다가 다시 시도하세요',
  [-31]: '인증번호가 일치하지 않아요',
  [-32]: '일일 요청 한도를 초과했어요',
  [-100]: '기기가 아직 등록되지 않았어요 (인증번호 확인 대기/만료)',
  [-101]: '이 기기 자리에 다른 세션이 로그인되어 있어요 (KAKAO_FORCE=true)',
  [-102]: '기기 등록에 실패했어요',
  [-110]: '기기 정보가 거부되었어요 (device_uuid/model 확인)',
  [-111]: '인증번호가 일치하지 않아요',
  [-112]: '인증번호 요청에 실패했어요',
  [-126]: '카카오톡 앱에서 새 약관에 먼저 동의해 주세요',
  [-132]: '이 기기 모델이 거부되었어요. 다른 KAKAO_DEVICE_MODEL로 시도해 보세요',
  [-997]: '계정이 카카오에 의해 제한되었어요. 반복 재시도는 제한을 더 오래 유지하니 멈추세요',
  [-998]: '인증 단계 오류',
  [-999]: '클라이언트 버전이 오래되었어요. KAKAO_APP_VERSION을 최신 카카오톡 버전으로 맞추세요',
};

export function describeStatus(status, httpStatus) {
  if (httpStatus === 404) {
    return 'HTTP 404: 이 클라이언트 정보로는 카카오가 더 이상 이 엔드포인트를 제공하지 않아요 (반복 재시도 금지)';
  }
  if (httpStatus && httpStatus >= 500) {
    return 'HTTP ' + httpStatus + ': 카카오 서버 오류, 잠시 후 다시 시도하세요';
  }
  return STATUS_HINTS[status] ?? '';
}

export function generateDeviceUuid() {
  return randomBytes(32).toString('hex');
}

export function computeXVC(email, userAgent = cfg.USER_AGENT, seeds = cfg.XVC_SEEDS) {
  const [a, b, c] = seeds;
  return createHash('sha512')
    .update(a + '|' + userAgent + '|' + b + '|' + email + '|' + c)
    .digest('hex')
    .slice(0, 16);
}

function headers(email, contentType) {
  return {
    'Content-Type': contentType,
    A: cfg.AGENT_HEADER,
    'User-Agent': cfg.USER_AGENT,
    'Accept-Language': cfg.LANG,
    'X-VC': computeXVC(email),
  };
}

async function postJson(url, options) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
      ...options,
    });
  } catch (err) {
    const reason =
      err.cause?.code ?? err.cause?.message ?? err.name ?? err.message;
    throw new Error(
      'network error calling ' + new URL(url).pathname + ' (' + reason + ') - check your internet/DNS/firewall',
    );
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { status: -1, raw: text.slice(0, 200) };
  }
  return { httpStatus: res.status, data };
}

export async function passwordLogin({
  email,
  password,
  deviceUuid,
  deviceName,
  deviceModel,
  forced = false,
}) {
  const body = new URLSearchParams({
    email,
    password,
    device_uuid: deviceUuid,
    device_name: deviceName,
    model_name: deviceModel,
    forced: String(forced),
    permanent: 'true',
  });

  const { httpStatus, data } = await postJson(
    cfg.LOGIN_BASE_URL + '/' + cfg.OS + '/account/login.json',
    {
      headers: headers(email, 'application/x-www-form-urlencoded'),
      body: body.toString(),
    },
  );

  if (data.status === STATUS.OK && data.access_token) {
    return {
      ok: true,
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? '',
      userId: String(data.userId),
    };
  }
  return { ok: false, status: data.status, httpStatus, message: data.message };
}

export async function refreshAccessToken({ accessToken, refreshToken, deviceUuid }) {
  if (!accessToken || !refreshToken || !deviceUuid) {
    return { ok: false, status: 'missing_credentials' };
  }
  const duuid = /^[a-f0-9]{40,64}$/i.test(deviceUuid)
    ? deviceUuid
    : createHash('sha256').update('dkljleskljfeisflssljeif ' + deviceUuid, 'utf8').digest('hex');

  try {
    const { httpStatus, data } = await postJson(
      cfg.LOGIN_BASE_URL + '/' + cfg.OS + '/account/oauth2_token.json',
      {
        headers: {
          A: cfg.AGENT_HEADER,
          Authorization: accessToken + '-' + duuid,
          'User-Agent': cfg.USER_AGENT,
          'Accept-Language': cfg.LANG,
          'Content-Type': 'application/json; charset=utf-8',
          C: randomUUID(),
        },
        body: JSON.stringify({
          access_token: accessToken,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      },
    );
    if ((data.status === undefined || data.status === 0) && data.access_token) {
      return {
        ok: true,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || refreshToken,
      };
    }
    return { ok: false, status: data.status, httpStatus };
  } catch (err) {
    return { ok: false, status: 'network', message: err.message };
  }
}

export async function requestPasscode({
  email,
  password,
  deviceUuid,
  deviceName,
  deviceModel,
}) {
  const { httpStatus, data } = await postJson(
    cfg.LOGIN_BASE_URL + '/' + cfg.OS + '/account/passcodeLogin/generate',
    {
      headers: headers(email, 'application/json; charset=utf-8'),
      body: JSON.stringify({
        email,
        password,
        permanent: true,
        device: {
          name: deviceName,
          uuid: deviceUuid,
          model: deviceModel,
          osVersion: cfg.OS_API_LEVEL,
        },
      }),
    },
  );

  if (data.passcode) {
    return {
      ok: true,
      passcode: String(data.passcode),
      remainingSeconds: data.remainingSeconds,
    };
  }
  return { ok: false, status: data.status, httpStatus, message: data.message };
}

export async function waitForDeviceRegistration({
  email,
  password,
  deviceUuid,
  remainingSeconds,
  maxAttempts = 120,
  log = console.log,
  signal,
}) {
  const ttlMs = (Number(remainingSeconds) > 0 ? Number(remainingSeconds) : 180) * 1000;
  const deadline = Date.now() + ttlMs;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) return { ok: false, status: 'cancelled', message: 'cancelled' };
    if (attempt > 0 && Date.now() > deadline) {
      return { ok: false, status: 'timeout', message: 'passcode expired before it was confirmed on the phone' };
    }

    const { httpStatus, data } = await postJson(
      cfg.LOGIN_BASE_URL + '/' + cfg.OS + '/account/passcodeLogin/registerDevice',
      {
        headers: headers(email, 'application/json; charset=utf-8'),
        body: JSON.stringify({
          email,
          password,
          device: { uuid: deviceUuid },
        }),
      },
    );

    if (data.status === STATUS.OK) return { ok: true };
    if (data.status !== STATUS.DEVICE_NOT_REGISTERED || !data.nextRequestIntervalInSeconds) {
      return { ok: false, status: data.status, httpStatus, message: data.message };
    }

    if (attempt === 0) log('휴대폰에서 인증번호를 확인할 때까지 기다리는 중...');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, data.nextRequestIntervalInSeconds * 1000);
      signal?.addEventListener?.(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
  return { ok: false, status: 'timeout' };
}

/**
 * Logs in with email/password. If the device slot is not registered yet, requests
 * a passcode and polls until it is confirmed inside the KakaoTalk mobile app.
 */
export async function loginWithPassword(creds, { log = console.log, onPasscode, signal } = {}) {
  let result = await passwordLogin(creds);
  if (result.ok) return result;

  if (result.status === STATUS.DEVICE_NOT_REGISTERED) {
    log('이 기기는 아직 등록되지 않았어요. 기기 인증번호를 요청합니다...');
    const passcode = await requestPasscode(creds);
    if (!passcode.ok) {
      throw new Error(
        'passcode request failed (status ' + passcode.status + ', HTTP ' + passcode.httpStatus + ') ' +
          (passcode.message ?? describeStatus(passcode.status, passcode.httpStatus)),
      );
    }

    log('');
    log('  >>> 카카오톡 앱에서 이 인증번호를 확인하세요: ' + passcode.passcode +
      '  (유효시간 ~' + (passcode.remainingSeconds ?? '?') + '초) <<<');
    log('');
    onPasscode?.({ passcode: passcode.passcode, remainingSeconds: passcode.remainingSeconds });

    const registered = await waitForDeviceRegistration({
      ...creds,
      remainingSeconds: passcode.remainingSeconds,
      log,
      signal,
    });
    if (!registered.ok) {
      throw new Error(
        'device registration failed (status ' + registered.status +
          (registered.httpStatus ? ', HTTP ' + registered.httpStatus : '') + ') ' +
          (registered.message ?? describeStatus(registered.status, registered.httpStatus)) +
          '. 반복 재시도는 기기 로그인 제한을 부를 수 있어요.',
      );
    }

    result = await passwordLogin(creds);
    if (result.ok) return result;
  }

  const hint = describeStatus(result.status, result.httpStatus);
  throw new Error(
    'login failed: status ' + result.status + ' (HTTP ' + result.httpStatus + ')' +
      (hint ? ' (' + hint + ')' : ''),
  );
}

export function loadSession(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function saveSession(file, creds) {
  fs.writeFileSync(file, JSON.stringify(creds, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
}
