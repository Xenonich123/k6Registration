import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';
import papaparse from 'https://jslib.k6.io/papaparse/5.1.1/index.js';

// ramping-arrival-rate: timeUnit 13s + целый target ≈ «логические» HTTP/s (13 вызовов на buisnesFlow).
export const options = {
  scenarios: {
    buisnes: {
      executor: 'ramping-arrival-rate',
      exec: 'buisnesFlow',
      startRate: 5,
      timeUnit: '13s',
      stages: [
        { duration: '1m', target: 5 },
        { duration: '1m', target: 10 },
        { duration: '1m', target: 15 },
        { duration: '1m', target: 20 },
        { duration: '1m', target: 25 },
        { duration: '1m', target: 30 },
        { duration: '1m', target: 35 },
        { duration: '1m', target: 40 },
        { duration: '1m', target: 45 },
        { duration: '1m', target: 50 },
        { duration: '30s', target: 0 },
      ],
      preAllocatedVUs: 50,
      maxVUs: 200,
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

const CREDIT_CARD = __ENV.CREDIT_CARD || '1234567890123456';
const EXP_DATE = __ENV.EXP_DATE || '12/26';
const businessTxCompleted = new Counter('business_tx_completed');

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

/** Одна проверка с логом при падении: кто (user), какой шаг (scenario), какое имя check. */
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
  return ok;
}

function extractUserSession(html) {
  let m = html.match(/name="userSession"\s+value="([^"]+)"/i);
  if (!m) {
    m = html.match(/value="([^"]+)"\s+name="userSession"/i);
  }
  return m ? m[1] : null;
}

function extractSelectOptions(html, selectName) {
  const options = [];
  const blockRe = new RegExp(`<select[^>]*name="${selectName}"[^>]*>([\\s\\S]*?)</select>`, 'i');
  const bm = html.match(blockRe);
  if (!bm) {
    return options;
  }
  const optRe = /<option[^>]*value="([^"]+)"/gi;
  let om;
  while ((om = optRe.exec(bm[1])) !== null) {
    if (om[1]) {
      options.push(om[1]);
    }
  }
  return options;
}

function extractInputValue(html, name) {
  const m = html.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`, 'i'));
  return m ? m[1] : null;
}

function extractRadioValues(html, name) {
  const out = [];
  const re = new RegExp(`name="${name}"\\s+value="([^"]+)"`, 'gi');
  let m;
  while ((m = re.exec(html)) !== null) {
    out.push(m[1]);
  }
  return out;
}

function extractAllHiddenValues(html, name) {
  const out = [];
  const re = new RegExp(`name="${name.replace('.', '\\.')}"\\s+value="([^"]*)"`, 'gi');
  let m;
  while ((m = re.exec(html)) !== null) {
    out.push(m[1]);
  }
  return out;
}

function itineraryIsEmpty(html) {
  return /No flights have been reserved/i.test(html);
}

function pickRandom(arr) {
  if (!arr.length) {
    return null;
  }
  return arr[Math.floor(Math.random() * arr.length)];
}

function pickDistinctPair(departs, arrives) {
  let depart = pickRandom(departs);
  let arrive = pickRandom(arrives);
  let n = 0;
  while (depart && arrive && depart === arrive && n < 50) {
    arrive = pickRandom(arrives);
    n++;
  }
  return { depart, arrive };
}

/** Пауза 1 с между последовательными HTTP-запросами. */
function requestPause() {
  sleep(1);
}

/**
 * Снимает все бронирования: GET itinerary.pl, затем POST removeAllFlights
 * с hidden flightID и .cgifields из формы.
 */
function cancelAllBookedFlights() {
  const listRes = http.get(`${CGI}/itinerary.pl`, { redirects: 5 });
  if (listRes.status !== 200 || itineraryIsEmpty(listRes.body)) {
    return { listRes, cancelRes: null, hadBookings: false };
  }

  const flightIDs = extractAllHiddenValues(listRes.body, 'flightID');
  const cgiFields = extractAllHiddenValues(listRes.body, '.cgifields');
  if (!flightIDs.length) {
    return { listRes, cancelRes: null, hadBookings: true, parseError: true };
  }

  requestPause();

  const cancelRes = http.post(
    `${CGI}/itinerary.pl`,
    {
      'removeAllFlights.x': '40',
      'removeAllFlights.y': '12',
      flightID: flightIDs,
      '.cgifields': cgiFields,
    },
    {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirects: 5,
    },
  );

  return { listRes, cancelRes, hadBookings: true, parseError: false };
}

export function buisnesFlow() {
  let userSession;
  let businessFlowOk = true;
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

  group('Login page', () => {
    const res = http.get(`${CGI}/login.pl?username=&password=&getInfo=false`, { redirects: 5 });
    checkUser(u, 'Login page', res, 'login page is 200', (r) => r.status === 200);
    const us = extractUserSession(res.body);
    if (us) {
      userSession = us;
    }
    requestPause();
  });

  group('Submit login', () => {
    const res = http.post(
      `${CGI}/login.pl`,
      {
        userSession,
        username: u.username,
        password: u.password,
        'login.x': '40',
        'login.y': '12',
        JSFormSubmit: 'off',
      },
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirects: 5,
      },
    );
    checkUser(u, 'Submit login', res, 'login status is 200', (r) => r.status === 200);
    checkUser(
      u,
      'Submit login',
      res,
      'login likely ok',
      (r) => !/Invalid password|invalid password|Web Tours Error|could not log/i.test(r.body),
    );
    requestPause();
  });

  group('Flight search form', () => {
    const res = http.get(`${CGI}/reservations.pl?page=welcome`, { redirects: 5 });
    businessFlowOk =
      checkUser(u, 'Flight search form', res, 'reservations welcome is 200', (r) => r.status === 200) &&
      businessFlowOk;
    businessFlowOk =
      checkUser(
      u,
      'Flight search form',
      res,
      'find flight form',
      (r) => r.body.includes('Find Flight') || r.body.includes('findFlights'),
      ) && businessFlowOk;
    requestPause();

    const departs = extractSelectOptions(res.body, 'depart');
    const arrives = extractSelectOptions(res.body, 'arrive');
    const departDate = extractInputValue(res.body, 'departDate') || '03/23/2026';
    const returnDate = extractInputValue(res.body, 'returnDate') || '03/24/2026';

    const { depart, arrive } = pickDistinctPair(departs, arrives);
    if (!depart || !arrive || depart === arrive) {
      console.error(
        `CHECK FAIL user=${u.username} VU=${__VU} iter=${__ITER} scenario="Flight search form" check="distinct depart/arrive cities"`,
      );
      throw new Error('Не удалось выбрать разные города вылета и прилёта');
    }

    const findRes = http.post(
      `${CGI}/reservations.pl`,
      {
        advanceDiscount: '0',
        depart,
        departDate,
        arrive,
        returnDate,
        numPassengers: '1',
        roundtrip: 'on',
        seatPref: 'None',
        seatType: 'Coach',
        'findFlights.x': '40',
        'findFlights.y': '12',
      },
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirects: 5,
      },
    );

    businessFlowOk =
      checkUser(u, 'Flight search form', findRes, 'find flights 200', (r) => r.status === 200) &&
      businessFlowOk;
    businessFlowOk =
      checkUser(
      u,
      'Flight search form',
      findRes,
      'outbound radios present',
      (r) => r.body.includes('name="outboundFlight"'),
      ) && businessFlowOk;
    requestPause();

    const outboundFlights = extractRadioValues(findRes.body, 'outboundFlight');
    const returnFlights = extractRadioValues(findRes.body, 'returnFlight');
    const outboundFlight = pickRandom(outboundFlights);
    const returnFlight = pickRandom(returnFlights);

    if (!outboundFlight || !returnFlight) {
      console.error(
        `CHECK FAIL user=${u.username} VU=${__VU} iter=${__ITER} scenario="Flight search form" check="outbound/return flight radios not empty"`,
      );
      console.log(findRes.body.slice(0, 4000));
      throw new Error('Список рейсов пуст — проверьте города и даты');
    }

    const reserveRes = http.post(
      `${CGI}/reservations.pl`,
      {
        outboundFlight,
        returnFlight,
        numPassengers: '1',
        advanceDiscount: '0',
        seatType: 'Coach',
        seatPref: 'None',
        'reserveFlights.x': '40',
        'reserveFlights.y': '12',
      },
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirects: 5,
      },
    );

    businessFlowOk =
      checkUser(
      u,
      'Flight search form',
      reserveRes,
      'payment page',
      (r) => r.status === 200 && r.body.includes('Payment Details'),
      ) && businessFlowOk;
    requestPause();

    const pass1 = `${u.firstName} ${u.lastName}`.trim();

    const buyRes = http.post(
      `${CGI}/reservations.pl`,
      {
        firstName: u.firstName,
        lastName: u.lastName,
        address1: u.address1,
        address2: u.address2,
        pass1,
        creditCard: CREDIT_CARD,
        expDate: EXP_DATE,
        numPassengers: '1',
        seatType: 'Coach',
        seatPref: 'None',
        outboundFlight,
        advanceDiscount: '0',
        returnFlight,
        JSFormSubmit: 'off',
        'buyFlights.x': '40',
        'buyFlights.y': '12',
      },
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirects: 5,
      },
    );

    businessFlowOk =
      checkUser(
      u,
      'Flight search form',
      buyRes,
      'reservation made',
      (r) => r.status === 200 && r.body.includes('Reservation Made'),
      ) && businessFlowOk;
    requestPause();
  });

  group('Itinerary (booked flights)', () => {
    const res = http.get(`${CGI}/welcome.pl?page=itinerary`, { redirects: 5 });
    businessFlowOk =
      checkUser(u, 'Itinerary (booked flights)', res, 'itinerary is 200', (r) => r.status === 200) &&
      businessFlowOk;
    businessFlowOk =
      checkUser(
      u,
      'Itinerary (booked flights)',
      res,
      'itinerary has booking',
      (r) =>
        r.body.includes('Flight') ||
        r.body.includes('invoice') ||
        r.body.includes('Reservation') ||
        !r.body.includes('No flights'),
      ) && businessFlowOk;
    requestPause();
  });

  group('Flights nav bar', () => {
    const res = http.get(`${CGI}/nav.pl?page=menu&in=flights`, { redirects: 5 });
    businessFlowOk =
      checkUser(u, 'Flights nav bar', res, 'flights nav is 200', (r) => r.status === 200) &&
      businessFlowOk;
    businessFlowOk =
      checkUser(
      u,
      'Flights nav bar',
      res,
      'flights menu loaded',
      (r) =>
        r.body.includes('Search Flights') ||
        r.body.includes('Flights Button') ||
        r.body.includes('Itinerary Button'),
      ) && businessFlowOk;
    requestPause();
  });

  group('Cancel all booked flights at end (itinerary.pl)', () => {
    const r = cancelAllBookedFlights();
    const sc = 'Cancel all booked flights at end (itinerary.pl)';
    businessFlowOk =
      checkUser(u, sc, r.listRes, 'itinerary page is 200', (res) => res.status === 200) &&
      businessFlowOk;

    if (!r.hadBookings) {
      businessFlowOk =
        checkUser(u, sc, r.listRes, 'no bookings to cancel', (res) => itineraryIsEmpty(res.body)) &&
        businessFlowOk;
    } else if (r.parseError) {
      businessFlowOk =
        checkUser(u, sc, r.listRes, 'itinerary had rows but no flightID hidden fields', () => false) &&
        businessFlowOk;
    } else {
      businessFlowOk =
        checkUser(u, sc, r.cancelRes, 'cancel all status 200', (res) => res.status === 200) &&
        businessFlowOk;
      businessFlowOk =
        checkUser(
        u,
        sc,
        r.cancelRes,
        'all bookings removed',
        (res) =>
          itineraryIsEmpty(res.body) &&
          !/could not delete your entire itinerary/i.test(res.body),
        ) && businessFlowOk;
    }
  });
  requestPause();

  group('Sign off', () => {
    const res = http.get(`${CGI}/welcome.pl?signOff=1`, { redirects: 5 });
    checkUser(u, 'Sign off', res, 'sign off is 200', (r) => r.status === 200);
  });

  if (businessFlowOk) {
    businessTxCompleted.add(1);
  }

}

export function loginFlow() {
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

  group('Login page', () => {
    const res = http.get(`${CGI}/login.pl?username=&password=&getInfo=false`, { redirects: 5 });
    checkUser(u, 'Login page', res, 'login page is 200', (r) => r.status === 200);
    const us = extractUserSession(res.body);
    if (us) {
      userSession = us;
    }
    requestPause();
  });

  group('Submit login', () => {
    const res = http.post(
      `${CGI}/login.pl`,
      {
        userSession,
        username: u.username,
        password: u.password,
        'login.x': '40',
        'login.y': '12',
        JSFormSubmit: 'off',
      },
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirects: 5,
      },
    );
    checkUser(u, 'Submit login', res, 'login status is 200', (r) => r.status === 200);
    checkUser(
      u,
      'Submit login',
      res,
      'login likely ok',
      (r) => !/Invalid password|invalid password|Web Tours Error|could not log/i.test(r.body),
    );
    requestPause();
  });

  group('Sign off', () => {
    const res = http.get(`${CGI}/welcome.pl?signOff=1`, { redirects: 5 });
    checkUser(u, 'Sign off', res, 'sign off is 200', (r) => r.status === 200);
  });

}

export default buisnesFlow;