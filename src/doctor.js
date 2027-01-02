import { randomBytes } from 'node:crypto';
import net from 'node:net';
import * as cfg from './config.js';
import { computeXVC, generateDeviceUuid } from './auth.js';
import { LocoAuthError, LocoSession } from './session.js';

function tlsReachable(host, port, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok, detail) => {
      socket.destroy();
      resolve({ ok, detail });
    };
    const timer = setTimeout(() => done(false, 'timeout after ' + timeoutMs + 'ms'), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      done(true, 'TCP connected');
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      done(false, err.code || err.message);
    });
  });
}

async function probeLogin(email) {
  const body = new URLSearchParams({
    email,
    password: 'x'.repeat(12),
    device_uuid: generateDeviceUuid(),
    device_name: 'SM-T875N',
    model_name: 'SM-T875N',
    forced: 'false',
    permanent: 'true',
  });
  const res = await fetch(cfg.LOGIN_BASE_URL + '/' + cfg.OS + '/account/login.json', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      A: cfg.AGENT_HEADER,
      'User-Agent': cfg.USER_AGENT,
      'Accept-Language': cfg.LANG,
      'X-VC': computeXVC(email),
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { status: 'http_' + res.status, raw: text.slice(0, 120) };
  }
  return { httpStatus: res.status, data };
}

/**
 * Verifies that the configured KakaoTalk client identity and the LOCO
 * handshake still work, without needing a real Kakao account.
 *
 *   1. login.json probe with a throwaway email: status 30 ("wrong account")
 *      means the endpoint and client version were accepted; -999 means the
 *      configured APP_VERSION is too old.
 *   2. booking-loco.kakao.com TLS reachability.
 *   3. deep: full GETCONF -> CHECKIN -> LOGINLIST handshake with a fake access
 *      token; -950 ("invalid token") means version/protocol/handshake passed.
 */
export async function checkKakao({ deep = false, log = console.log } = {}) {
  const results = [];
  const report = (name, ok, detail) => {
    results.push({ name, ok, detail });
    log((ok ? '[OK] ' : '[FAIL] ') + name + ' — ' + detail);
  };

  log('KakaoTalk LOCO check');
  log('  APP_VERSION     ' + cfg.APP_VERSION);
  log('  OS / API        ' + cfg.OS + ' / Android ' + cfg.OS_VERSION + ' (API ' + cfg.OS_API_LEVEL + ')');
  log('  AGENT_HEADER    ' + cfg.AGENT_HEADER);
  log('  USER_AGENT      ' + cfg.USER_AGENT);
  log('');

  // 1) login.json probe
  try {
    const probeEmail = 'loco_check_' + randomBytes(4).toString('hex') + '@example.com';
    const { httpStatus, data } = await probeLogin(probeEmail);
    if (data.status === 30) {
      report('login endpoint / client version', true, 'HTTP ' + httpStatus + ', status 30 (endpoint accepted, wrong account as expected)');
    } else if (data.status === -999) {
      report('login endpoint / client version', false, 'status -999: Kakao requires a newer client version (bump APP_VERSION)');
    } else if (data.message && /upgrade|ver/i.test(String(data.message))) {
      report('login endpoint / client version', false, 'HTTP ' + httpStatus + ', status ' + data.status + ': ' + data.message);
    } else {
      report('login endpoint / client version', true, 'HTTP ' + httpStatus + ', status ' + data.status + ' (reachable)');
    }
  } catch (err) {
    report('login endpoint / client version', false, err.message);
  }

  // 2) booking server reachability
  try {
    const reach = await tlsReachable(cfg.BOOKING_HOST, cfg.BOOKING_PORT);
    report('booking server ' + cfg.BOOKING_HOST + ':' + cfg.BOOKING_PORT, reach.ok, reach.detail);
  } catch (err) {
    report('booking server', false, err.message);
  }

  // 3) deep LOCO handshake with a fake token
  if (deep) {
    const session = new LocoSession(
      { userId: '1', accessToken: 'invalid_probe_token', deviceUuid: generateDeviceUuid() },
      { log: () => {} },
    );
    try {
      await session.connect();
      report('deep LOCO handshake', false, 'unexpectedly connected with a fake token');
    } catch (err) {
      if (err instanceof LocoAuthError) {
        if (err.status === -950) {
          report('deep LOCO handshake', true, 'GETCONF -> CHECKIN -> LOGINLIST reached, status -950 (handshake/version OK, fake token rejected as expected)');
        } else if (err.status === -999) {
          report('deep LOCO handshake', false, 'status -999: Kakao requires a newer client version (bump APP_VERSION)');
        } else {
          report('deep LOCO handshake', true, 'LOGINLIST responded with status ' + err.status + ' (handshake passed)');
        }
      } else {
        report('deep LOCO handshake', false, err.message);
      }
    } finally {
      try {
        session.close();
      } catch {}
    }
  } else {
    log('  (deep handshake skipped; run "loco check --deep" to test GETCONF -> CHECKIN -> LOGINLIST)');
  }

  const failed = results.filter((r) => !r.ok);
  log('');
  log(failed.length ? 'FAILED: ' + failed.length + ' check(s)' : 'ALL CHECKS PASSED');
  return { ok: failed.length === 0, results };
}
