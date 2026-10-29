// ============================================
// SOJO App — Google Apps Script API
// ============================================

const SHEET_NAME = 'SOJO Data';
const ADMIN_PIN  = '0127'; // Change before distributing

// ---- Column definitions (0-based) ----
// Mirrors the "Member Roster" tab of the Master Excel file column-for-
// column, so the whole A:AL range can be copy-pasted straight from Excel
// into row 2+ here without any reshuffling. Columns to the right of AL
// (Missing Info, the Attendance summary, the committee/skills survey
// answers, etc.) are Excel-only reference data — the app never reads them,
// so it doesn't matter whether a given paste includes them or not.
//
// A=0:SEQ, B=1:Section, C=2:Position, D=3:Lastname, E=4:Firstname
// F=5:Combined, G=6:Address1, H=7:City, I=8:State, J=9:Zip
// K=10:Email, L=11:HomePhone, M=12:CellPhone, N=13:Notes2
// O=14:Height, P=15:Pic, Q=16:Verified, R=17:New2026, S=18:iPhone
// (Excel also has a second "iPhone"-labeled column further right (AN) —
// that one's a leftover in the source data and is intentionally ignored.)
// T=19:Folder, U=20:Notes, V=21+: weekly attendance dates
//
// There's no ID column in the Excel layout, so singers are identified by
// their actual sheet row number instead (see `rowToSinger`/`updateSinger`/
// `getSinger`) — simpler, but it means a singer's ID can change if rows
// are reordered/inserted/deleted during a re-paste. Fine for how this app
// is actually used (IDs only ever live within one loaded session, never
// bookmarked or persisted), just don't rely on an ID staying meaningful
// across a fresh paste.
//
// ACTION_TAKEN is an app-only flag (nothing in Excel corresponds to it) —
// it's parked out at column BI, well clear of anything Excel ever
// populates (Excel's own rightmost column is BC), so a routine paste can
// never clobber it. Leave columns BD:BH empty as a buffer; don't paste
// into or reuse them.
const COL = {
  SEQ:          0,
  SECTION:      1,
  POSITION:     2,
  LASTNAME:     3,
  FIRSTNAME:    4,
  COMBINED:     5,
  ADDRESS1:     6,
  CITY:         7,
  STATE:        8,
  ZIP:          9,
  EMAIL:        10,
  HOMEPHONE:    11,
  CELLPHONE:    12,
  NOTES2:       13,
  HEIGHT:       14,
  PIC:          15,
  VERIFIED:     16,
  NEW2026:      17,
  IPHONE:       18,
  FOLDER:       19,
  NOTES:        20,
  FIRST_DATE:   21,
  ACTION_TAKEN: 60 // column BI — reserved, outside the Excel-mirrored range
};

const SECTIONS  = ['Soprano', 'Alto', 'Tenor', 'Bass', 'HOLD'];
const POSITIONS = [
  'Soprano - 1st', 'Soprano - 2nd',
  'Alto - 1st',    'Alto - 2nd',
  'Tenor - 1st',   'Tenor - 2nd',
  'Bass - 1st',    'Bass - 2nd',
  'HOLD'
];
const SEQ_MAP = { 10:'Soprano - 1st', 20:'Soprano - 2nd',
                  30:'Alto - 1st',    40:'Alto - 2nd',
                  50:'Tenor',         60:'Bass', 90:'HOLD' };

// ---- Router ----
function doGet(e) {
  try {
    const action = e.parameter.action;
    if (action === 'getConfig')   return getConfig();
    if (action === 'getSingers')  return getSingers();
    if (action === 'getSinger')   return getSinger(e.parameter.id);
    return respond({ error: 'Unknown action: ' + action });
  } catch (err) {
    return respond({ error: err.message });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.pin !== ADMIN_PIN) return respond({ error: 'Invalid PIN' });
    const action = body.action;
    if (action === 'updateSinger')     return updateSinger(body);
    if (action === 'addSinger')        return addSinger(body);
    if (action === 'updateAttendance') return updateAttendance(body);
    return respond({ error: 'Unknown action: ' + action });
  } catch (err) {
    return respond({ error: err.message });
  }
}

// ---- GET: Config ----
function getConfig() {
  const sheet   = getSheet();
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const dates   = [];

  for (let i = COL.FIRST_DATE; i < headers.length; i++) {
    const h = headers[i];
    if (h && isDateHeader(h)) {
      dates.push({ col: i, label: formatDateLabel(h) });
    }
  }

  return respond({
    sections:       SECTIONS,
    positions:      POSITIONS,
    seqMap:         SEQ_MAP,
    attendanceCodes: [
      { code: 'X', label: 'Present',      color: 'green'  },
      { code: 'O', label: 'Absent',       color: 'yellow' },
      { code: '',  label: 'Unknown',      color: 'gray'   }
    ],
    dates:          dates,
    new2026Label:   String(headers[COL.NEW2026] || 'New 2026')
  });
}

// ---- GET: All Singers ----
function getSingers() {
  const sheet   = getSheet();
  const data    = sheet.getDataRange().getValues();
  const headers = data[0];
  const singers = [];

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (!row[COL.LASTNAME] && !row[COL.FIRSTNAME]) continue;
    singers.push(rowToSinger(row, headers, i + 1)); // i+1 = actual sheet row number
  }

  return respond({ singers });
}

// ---- GET: Single Singer ----
function getSinger(id) {
  const rowNum = parseInt(id);
  if (!rowNum || rowNum < 2) return respond({ error: 'No ID provided' });

  const sheet = getSheet();
  if (rowNum > sheet.getLastRow()) return respond({ error: 'Singer not found: ' + id });

  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const row     = sheet.getRange(rowNum, 1, 1, sheet.getLastColumn()).getValues()[0];
  return respond({ singer: rowToSinger(row, headers, rowNum) });
}

// ---- POST: Update Singer ----
function updateSinger(body) {
  const sheet  = getSheet();
  const s      = body.singer;
  const rowNum = parseInt(body.id);

  if (!rowNum || rowNum < 2 || rowNum > sheet.getLastRow()) {
    return respond({ error: 'Singer not found: ' + body.id });
  }

  const r = rowNum;
  sheet.getRange(r, COL.SEQ       + 1).setValue(s.seq       || '');
  sheet.getRange(r, COL.SECTION   + 1).setValue(s.section   || '');
  sheet.getRange(r, COL.POSITION  + 1).setValue(s.position  || '');
  sheet.getRange(r, COL.LASTNAME  + 1).setValue(s.lastname  || '');
  sheet.getRange(r, COL.FIRSTNAME + 1).setValue(s.firstname || '');
  sheet.getRange(r, COL.COMBINED  + 1).setValue(
    (s.lastname || '') + (s.firstname ? ', ' + s.firstname : '')
  );
  sheet.getRange(r, COL.ADDRESS1  + 1).setValue(s.address1  || '');
  sheet.getRange(r, COL.CITY      + 1).setValue(s.city      || '');
  sheet.getRange(r, COL.STATE     + 1).setValue(s.state     || '');
  sheet.getRange(r, COL.ZIP       + 1).setValue(s.zip       || '');
  sheet.getRange(r, COL.EMAIL     + 1).setValue(s.email     || '');
  sheet.getRange(r, COL.HOMEPHONE + 1).setValue(s.homePhone || '');
  sheet.getRange(r, COL.CELLPHONE + 1).setValue(s.cellPhone || '');
  sheet.getRange(r, COL.NOTES2    + 1).setValue(s.notes2    || '');
  sheet.getRange(r, COL.HEIGHT    + 1).setValue(s.height    || '');
  sheet.getRange(r, COL.PIC       + 1).setValue(s.pic       || '');
  sheet.getRange(r, COL.VERIFIED  + 1).setValue(s.verified  || '');
  sheet.getRange(r, COL.NEW2026   + 1).setValue(s.new2026   || '');
  sheet.getRange(r, COL.IPHONE    + 1).setValue(s.iphone    || '');
  sheet.getRange(r, COL.FOLDER    + 1).setValue(s.folder    || '');
  sheet.getRange(r, COL.NOTES     + 1).setValue(s.notes     || '');
  if (s.actionTaken !== undefined) {
    sheet.getRange(r, COL.ACTION_TAKEN + 1).setValue(Number(s.actionTaken) || 0);
  }
  return respond({ success: true });
}

// ---- POST: Add Singer ----
function addSinger(body) {
  const sheet = getSheet();
  const s     = body.singer;

  const newRow = new Array(COL.FIRST_DATE).fill('');
  newRow[COL.SEQ]       = s.seq         || '';
  newRow[COL.SECTION]   = s.section     || '';
  newRow[COL.POSITION]  = s.position    || '';
  newRow[COL.LASTNAME]  = s.lastname    || '';
  newRow[COL.FIRSTNAME] = s.firstname   || '';
  newRow[COL.COMBINED]  = (s.lastname || '') + (s.firstname ? ', ' + s.firstname : '');
  newRow[COL.ADDRESS1]  = s.address1    || '';
  newRow[COL.CITY]      = s.city        || '';
  newRow[COL.STATE]     = s.state       || '';
  newRow[COL.ZIP]       = s.zip         || '';
  newRow[COL.EMAIL]     = s.email       || '';
  newRow[COL.HOMEPHONE] = s.homePhone   || '';
  newRow[COL.CELLPHONE] = s.cellPhone   || '';
  newRow[COL.NOTES2]    = s.notes2      || '';
  newRow[COL.HEIGHT]    = s.height      || '';
  newRow[COL.PIC]       = s.pic         || '';
  newRow[COL.VERIFIED]  = s.verified    || '';
  newRow[COL.NEW2026]   = s.new2026     || '';
  newRow[COL.IPHONE]    = s.iphone      || '';
  newRow[COL.FOLDER]    = s.folder      || '';
  newRow[COL.NOTES]     = s.notes       || '';

  sheet.appendRow(newRow);
  const newId = sheet.getLastRow(); // the row just appended
  return respond({ success: true, id: newId });
}

// ---- POST: Update Attendance ----
function updateAttendance(body) {
  const sheet  = getSheet();
  const rowNum = parseInt(body.id);
  const colIdx = parseInt(body.col);
  const value  = body.value;

  if (!rowNum || rowNum < 2 || rowNum > sheet.getLastRow()) {
    return respond({ error: 'Singer not found: ' + body.id });
  }

  sheet.getRange(rowNum, colIdx + 1).setValue(value);
  return respond({ success: true });
}

// ---- Helpers ----
function getSheet() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
}

function rowToSinger(row, headers, id) {
  const singer = {
    id:        String(id),
    seq:       String(row[COL.SEQ]       || ''),
    section:   String(row[COL.SECTION]   || ''),
    position:  String(row[COL.POSITION]  || ''),
    lastname:  String(row[COL.LASTNAME]  || ''),
    firstname: String(row[COL.FIRSTNAME] || ''),
    combined:  String(row[COL.COMBINED]  || ''),
    address1:  String(row[COL.ADDRESS1]  || ''),
    city:      String(row[COL.CITY]      || ''),
    state:     String(row[COL.STATE]     || ''),
    zip:       String(row[COL.ZIP]       || ''),
    email:     String(row[COL.EMAIL]     || ''),
    homePhone: String(row[COL.HOMEPHONE] || ''),
    cellPhone: String(row[COL.CELLPHONE] || ''),
    notes2:    String(row[COL.NOTES2]    || ''),
    height:    String(row[COL.HEIGHT]    || ''),
    pic:       String(row[COL.PIC]       || ''),
    verified:  String(row[COL.VERIFIED]  || ''),
    new2026:   String(row[COL.NEW2026]   || ''),
    iphone:    String(row[COL.IPHONE]    || ''),
    folder:    String(row[COL.FOLDER]    || ''),
    notes:       String(row[COL.NOTES]        || ''),
    actionTaken: Number(row[COL.ACTION_TAKEN] || 0),
    attendance: {}
  };

  for (let i = COL.FIRST_DATE; i < headers.length; i++) {
    const h = headers[i];
    if (h && isDateHeader(h)) {
      singer.attendance[i] = String(row[i] !== undefined ? row[i] : '').trim();
    }
  }

  return singer;
}

function isDateHeader(val) {
  if (!val) return false;
  if (typeof val === 'object' && val.getMonth) return true;
  return /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(val).trim());
}

function formatDateLabel(val) {
  if (typeof val === 'object' && val.getMonth) {
    return (val.getMonth() + 1) + '/' + val.getDate() + '/' + val.getFullYear();
  }
  return String(val).trim();
}

function respond(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function debugHeaders() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) { SpreadsheetApp.getUi().alert('Sheet not found!'); return; }
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const output = headers.map((h, i) => [i, String(h), typeof h, h instanceof Date ? 'YES' : 'NO']);
  sheet.getRange(200, 1, output.length, 4).setValues(output);
  SpreadsheetApp.getUi().alert('Done! Check row 200.');
}
