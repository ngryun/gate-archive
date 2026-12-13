/**
 * GATE 자료실 — 새 자료 메일 알림 (Google Apps Script)
 *
 * Google 스프레드시트에 붙여 쓰는 스크립트입니다. 설치 방법은 README 의 '새 자료 메일 알림'을 보세요.
 * 몇 분마다 자료실 목록을 읽어, 새로 등록된 자료가 있으면 '받는 사람' 탭의 주소로 메일을 보냅니다.
 * 자료 목록은 누구나 읽을 수 있으므로 비밀번호나 키는 필요 없습니다.
 *
 * @OnlyCurrentDoc
 */

/* ───────── 설정 ───────── */

const PROJECT_ID = 'gate-archive';                          // Firebase 프로젝트 ID
const SITE_URL = 'https://ngryun.github.io/gate-archive/';  // 사이트 주소 (끝에 /)
const SITE_NAME = 'GATE 자료실';
const ORG_NAME = '강원미술교육연구회';

const CHECK_EVERY_MINUTES = 10;  // 확인 간격(분). 1, 5, 10, 15, 30 중 하나.
const DAILY_AT_HOUR = null;      // 하루 한 번만 묶어 보내려면 시각(0~23)을 적습니다. 예: 17 → 오후 5시쯤. 고친 뒤 '알림 켜기'를 다시 누르세요.

const SHEET_RECIPIENTS = '받는 사람';
const SHEET_LOG = '보낸 기록';
const MAX_ITEMS_PER_MAIL = 30;

/* ───────── 메뉴 ───────── */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('GATE 알림')
    .addItem('알림 켜기', 'turnOn')
    .addItem('시험 메일 받아 보기', 'sendTest')
    .addItem('지금 확인하기', 'checkNow')
    .addSeparator()
    .addItem('알림 끄기', 'turnOff')
    .addToUi();
}

function turnOn() {
  prepareSheets();
  const wasOn = removeTriggers() > 0;
  const trigger = ScriptApp.newTrigger('checkNewItems').timeBased();
  if (DAILY_AT_HOUR === null) trigger.everyMinutes(CHECK_EVERY_MINUTES).create();
  else trigger.everyDays(1).atHour(DAILY_AT_HOUR).inTimezone('Asia/Seoul').create();

  // 처음 켤 때(또는 껐다가 다시 켤 때)는 지금 이후에 올라오는 자료부터 알립니다.
  const props = PropertiesService.getScriptProperties();
  if (!wasOn || !props.getProperty('since')) props.setProperty('since', new Date().toISOString());

  const when = DAILY_AT_HOUR === null ? `${CHECK_EVERY_MINUTES}분마다` : `매일 ${DAILY_AT_HOUR}시쯤`;
  SpreadsheetApp.getUi().alert(`알림을 켰습니다.\n\n${when} 새 자료를 확인해 '${SHEET_RECIPIENTS}' 탭의 주소로 메일을 보냅니다.\n지금 받는 사람은 ${recipients().length}명입니다.`);
}

function turnOff() {
  const n = removeTriggers();
  SpreadsheetApp.getUi().alert(n ? '알림을 껐습니다.' : '알림이 켜져 있지 않습니다.');
}

function checkNow() {
  const result = checkNewItems();
  SpreadsheetApp.getUi().alert(result || '새 자료가 없습니다.');
}

// 가장 최근 자료 한 건으로 만든 메일을 나에게만 보냅니다.
function sendTest() {
  const me = Session.getEffectiveUser().getEmail();
  const items = queryItems(null, 1);
  if (!items.length) return SpreadsheetApp.getUi().alert('자료실에 등록된 자료가 아직 없습니다.');
  const mail = buildMail(items);
  MailApp.sendEmail({ to: me, subject: '(시험) ' + mail.subject, body: mail.text, htmlBody: mail.html, name: SITE_NAME });
  SpreadsheetApp.getUi().alert(`${me} 로 시험 메일을 보냈습니다.`);
}

/* ───────── 확인하고 보내기 (시간 트리거가 부릅니다) ───────── */

function checkNewItems() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return '다른 확인이 진행 중입니다.';
  try {
    const props = PropertiesService.getScriptProperties();
    const since = props.getProperty('since');
    if (!since) { props.setProperty('since', new Date().toISOString()); return ''; }

    const items = queryItems(since, MAX_ITEMS_PER_MAIL);
    if (!items.length) return '';
    const last = items[items.length - 1].createdAt;
    const titles = items.map((x) => x.title).join(', ');

    const to = recipients();
    if (!to.length) {
      props.setProperty('since', last);
      return log(`받는 사람이 없어 보내지 않았습니다.`, titles, 0);
    }

    // 하루에 보낼 수 있는 양이 모자라면 미뤄 두었다가 다음 확인 때 다시 시도합니다.
    const left = MailApp.getRemainingDailyQuota();
    if (left < to.length) {
      const today = new Date().toDateString();
      if (props.getProperty('held') === today) return '오늘 보낼 수 있는 메일이 모자라 미뤄 둔 상태입니다.';
      props.setProperty('held', today);
      return log(`오늘 더 보낼 수 있는 메일이 ${left}통뿐이라 ${to.length}명에게 보내지 못하고 미뤘습니다. 한도가 풀리면 다시 시도합니다.`, titles, 0);
    }

    const mail = buildMail(items);
    const failed = [];
    to.forEach((addr) => {
      try {
        MailApp.sendEmail({ to: addr, subject: mail.subject, body: mail.text, htmlBody: mail.html, name: SITE_NAME });
      } catch (ex) {
        failed.push(addr);
      }
    });
    props.setProperty('since', last);
    props.deleteProperty('held');
    return log(`새 자료 ${items.length}건을 알렸습니다.` + (failed.length ? ` 보내지 못한 주소: ${failed.join(', ')}` : ''), titles, to.length - failed.length);
  } finally {
    lock.releaseLock();
  }
}

/* ───────── 자료실 목록 읽기 (Firestore REST) ───────── */

// since(시각 문자열) 뒤에 등록된 자료를 오래된 것부터. since 가 없으면 가장 최근 것부터.
// 삭제된 자료는 createdAt 이 지워지므로 걸리지 않습니다.
function queryItems(since, limit) {
  const field = (name) => ({ fieldPath: name });
  const query = {
    from: [{ collectionId: 'items' }],
    orderBy: [{ field: field('createdAt'), direction: since ? 'ASCENDING' : 'DESCENDING' }],
    select: { fields: ['title', 'url', 'category', 'target', 'author', 'duration', 'description', 'createdAt', 'deleted'].map(field) },
    limit: limit,
  };
  if (since) query.where = { fieldFilter: { field: field('createdAt'), op: 'GREATER_THAN', value: { timestampValue: since } } };

  const res = UrlFetchApp.fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/%28default%29/documents:runQuery`, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify({ structuredQuery: query }), muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error(`자료실 목록을 읽지 못했습니다 (${res.getResponseCode()}): ${res.getContentText().slice(0, 300)}`);

  return JSON.parse(res.getContentText())
    .filter((row) => row.document && row.document.fields)
    .map((row) => {
      const f = row.document.fields;
      const s = (key) => (f[key] && f[key].stringValue) || '';
      return {
        id: row.document.name.split('/').pop(),
        title: s('title'), url: s('url'), category: s('category'), target: s('target'),
        author: s('author'), duration: s('duration'), description: s('description'),
        // 시각은 받은 문자열 그대로 둡니다. 숫자로 바꾸면 끝자리가 잘려 같은 자료를 또 알리게 됩니다.
        createdAt: f.createdAt && f.createdAt.timestampValue,
        deleted: !!(f.deleted && f.deleted.booleanValue),
      };
    })
    .filter((x) => x.createdAt && x.title && !x.deleted);
}

/* ───────── 메일 만들기 ───────── */

function buildMail(items) {
  const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '');
  const short = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n).trim() + '…' : t; };
  const specOf = (x) => [x.category, x.target, x.duration].filter(Boolean).join(' · ');
  const detail = (x) => SITE_URL + '#' + encodeURIComponent(x.id);
  const font = "font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',sans-serif;";

  const subject = items.length === 1 ? `[${SITE_NAME}] 새 자료: ${items[0].title}` : `[${SITE_NAME}] 새 자료 ${items.length}건`;

  const rows = items.map((x) => {
    const url = safeUrl(x.url);
    return `<tr><td style="padding:20px 24px 22px;border-top:2px solid #111111;${font}">
      ${specOf(x) ? `<div style="font-size:12px;font-weight:700;color:#6e6a62;letter-spacing:.02em;">${esc(specOf(x))}</div>` : ''}
      <div style="margin-top:6px;font-size:19px;line-height:1.4;font-weight:800;"><a href="${esc(detail(x))}" style="color:#111111;text-decoration:none;">${esc(x.title)}</a></div>
      ${x.author ? `<div style="margin-top:4px;font-size:14px;font-weight:700;color:#3a3a3a;">${esc(x.author)}</div>` : ''}
      ${x.description ? `<div style="margin-top:10px;font-size:14px;line-height:1.7;color:#3a3a3a;">${esc(short(x.description, 160))}</div>` : ''}
      <div style="margin-top:16px;">
        <a href="${esc(detail(x))}" style="display:inline-block;background:#111111;color:#ffffff;font-size:13px;font-weight:800;text-decoration:none;padding:9px 18px;border-radius:999px;">자료 보기</a>
        ${url ? `<a href="${esc(url)}" style="display:inline-block;margin-left:12px;color:#111111;font-size:13px;font-weight:800;">웹앱 바로 열기 ↗</a>` : ''}
      </div>
    </td></tr>`;
  }).join('');

  const html = `<div style="margin:0;padding:28px 12px;background:#fbf7ec;${font}color:#111111;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:3px solid #111111;border-collapse:separate;">
    <tr><td style="background:#ffd60a;padding:12px 24px;font-size:12px;font-weight:800;letter-spacing:.06em;${font}">${esc(ORG_NAME)} · ${esc(SITE_NAME)}</td></tr>
    <tr><td style="padding:24px 24px 22px;border-top:3px solid #111111;${font}">
      <div style="font-size:23px;line-height:1.35;font-weight:800;">새 자료가 ${items.length > 1 ? items.length + '건 ' : ''}올라왔습니다</div>
    </td></tr>
    ${rows}
    <tr><td style="padding:16px 24px 18px;border-top:3px solid #111111;background:#fbf7ec;font-size:12px;line-height:1.7;color:#6e6a62;${font}">
      ${esc(SITE_NAME)}에 새 자료가 등록되면 자동으로 보내 드리는 메일입니다.<br>
      그만 받으시려면 이 메일에 답장해 주세요. · <a href="${esc(SITE_URL)}" style="color:#6e6a62;">자료실 열기</a>
    </td></tr>
  </table>
</div>`;

  const text = [`${ORG_NAME} ${SITE_NAME}에 새 자료가 올라왔습니다.`, '']
    .concat(items.map((x) => [`■ ${x.title}`, x.author, specOf(x), short(x.description, 160), detail(x)].filter(Boolean).join('\n') + '\n'))
    .concat(['그만 받으시려면 이 메일에 답장해 주세요.'])
    .join('\n');

  return { subject: subject, html: html, text: text };
}

/* ───────── 시트 ───────── */

// '받는 사람' 탭 어디에 적혀 있든 메일 주소처럼 생긴 칸을 모두 모읍니다.
function recipients() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECIPIENTS);
  if (!sheet) return [];
  const seen = {};
  sheet.getDataRange().getValues().forEach((row) => row.forEach((cell) => {
    const addr = String(cell).trim().toLowerCase();
    if (/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(addr)) seen[addr] = true;
  }));
  return Object.keys(seen);
}

function prepareSheets() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book.getSheetByName(SHEET_RECIPIENTS)) {
    const sheet = book.insertSheet(SHEET_RECIPIENTS, 0);
    sheet.getRange('A1:B1').setValues([['메일 주소 (한 칸에 하나씩)', '이름 · 메모 (선택)']]).setFontWeight('bold').setBackground('#ffd60a');
    sheet.setColumnWidth(1, 280).setColumnWidth(2, 220).setFrozenRows(1);
  }
  if (!book.getSheetByName(SHEET_LOG)) {
    const sheet = book.insertSheet(SHEET_LOG);
    sheet.getRange('A1:D1').setValues([['시각', '내용', '자료', '보낸 사람 수']]).setFontWeight('bold').setBackground('#ffd60a');
    sheet.setColumnWidth(1, 150).setColumnWidth(2, 420).setColumnWidth(3, 320).setFrozenRows(1);
  }
}

function log(message, titles, sent) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOG);
  if (sheet) sheet.appendRow([new Date(), message, titles, sent]);
  return message;
}

function removeTriggers() {
  const mine = ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'checkNewItems');
  mine.forEach((t) => ScriptApp.deleteTrigger(t));
  return mine.length;
}
