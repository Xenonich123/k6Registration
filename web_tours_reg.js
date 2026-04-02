import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import papaparse from 'https://jslib.k6.io/papaparse/5.1.1/index.js';

// Нагрузка только на регистрацию (без бронирований и отмены).
export const options = {
  scenarios: {
    default: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '60s', target: 20 },
        { duration: '60s', target: 40 },
        { duration: '180s', target: 100 },
        { duration: '100s', target: 0 },
      ],
      gracefulRampDown: '60s',
      gracefulStop: '60s',
    },
  },
};

const CSV_PATH = __ENV.CSV_PATH || 'users.csv';
const csvText = open(CSV_PATH);

const users = new SharedArray('users', () => {
  const parsed = papaparse.parse(csvText, { header: true, skipEmptyLines: true });
  return parsed.data.filter((row) => row.username && String(row.username).trim());
});

if (users.length === 0) {
  throw new Error(`CSV ${CSV_PATH}: нет строк с username`);
}

const HOST = 'http://webtours.load-test.ru:1080';
const CGI = `${HOST}/cgi-bin`;

function rowForCurrentIteration() {
  const idx = (__VU - 1) % users.length;
  const row = users[idx];
  return {
    username: String(row.username).trim(),
    password: String(row.password).trim(),
    firstName: String(row.firstName || '').trim(),
    lastName: String(row.lastName || '').trim(),
    address1: String(row.address1 || '').trim(),
    address2: String(row.address2 || '').trim(),
  };
}

function checkUser(u, scenario, val, checkName, pred) {
  let ok = false;
  let err = null;
  try {
    ok = pred(val);
  } catch (e) {
    err = e;
    ok = false;
  }
  if (!ok) {
    const status = val && typeof val.status !== 'undefined' ? val.status : 'n/a';
    const bodySnippet = val && val.body ? String(val.body).slice(0, 240).replace(/\s+/g, ' ') : '';
    const errPart = err != null ? ` error=${err}` : '';
    console.error(
      `CHECK FAIL user=${u.username} VU=${__VU} iter=${__ITER} scenario="${scenario}" check="${checkName}" status=${status} body=${bodySnippet}${errPart}`,
    );
  }
  check(val, { [checkName]: () => ok });
}

function extractUserSession(html) {
  let m = html.match(/name="userSession"\s+value="([^"]+)"/i);
  if (!m) {
    m = html.match(/value="([^"]+)"\s+name="userSession"/i);
  }
  return m ? m[1] : null;
}

function requestPause() {
  sleep(2 + Math.random() * 4);
}

export default function () {
  let userSession;
  const u = rowForCurrentIteration();

  group('Open frameset', () => {
    const res = http.get(`${HOST}/webtours/`, { redirects: 5 });
    checkUser(u, 'Open frameset', res, 'webtours is 200', (r) => r.status === 200);
    requestPause();
  });

  group('Open home nav and extract userSession', () => {
    const res = http.get(`${CGI}/nav.pl?in=home`, { redirects: 5 });
    checkUser(u, 'Open home nav and extract userSession', res, 'nav home is 200', (r) => r.status === 200);
    userSession = extractUserSession(res.body);
    if (!userSession) {
      console.error(
        `CHECK FAIL user=${u.username} VU=${__VU} iter=${__ITER} scenario="Open home nav and extract userSession" check="userSession in HTML"`,
      );
      throw new Error('userSession not found in nav.pl?in=home');
    }
    requestPause();
  });

  group('Registration form (getInfo=true)', () => {
    const res = http.get(`${CGI}/login.pl?username=&password=&getInfo=true`, { redirects: 5 });
    checkUser(u, 'Registration form (getInfo=true)', res, 'registration page is 200', (r) => r.status === 200);
    checkUser(
      u,
      'Registration form (getInfo=true)',
      res,
      'customer profile form',
      (r) => r.body.includes('Customer Profile') || r.body.includes('First time registering'),
    );
    const us = extractUserSession(res.body);
    if (us) {
      userSession = us;
    }
    requestPause();
  });

  group('Submit registration', () => {
    const res = http.post(
      `${CGI}/login.pl`,
      {
        userSession,
        username: u.username,
        password: u.password,
        passwordConfirm: u.password,
        firstName: u.firstName,
        lastName: u.lastName,
        address1: u.address1,
        address2: u.address2,
        'register.x': '40',
        'register.y': '12',
      },
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirects: 5,
      },
    );
    checkUser(u, 'Submit registration', res, 'register response is 200', (r) => r.status === 200);
    checkUser(
      u,
      'Submit registration',
      res,
      'registration ok (new user or not "username taken")',
      (r) =>
        !/Your username is taken/i.test(r.body) &&
        (/Thank you.*for registering/i.test(r.body) || /welcome to the Web Tours family/i.test(r.body)),
    );
    requestPause();
  });

  sleep(5);
}
