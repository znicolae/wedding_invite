const TAB_NAME = 'RSVPs';
const HEADERS = ['Names', 'Adults', 'Kids', 'Response', 'Notes', 'Submitted at', 'Submission ID', 'Language', 'Device'];
const OLD_HEADERS = ['Submitted at', 'Response', 'Adults', 'Kids', 'Names', 'Notes', 'Submission ID', 'Language'];

function getRsvpSheet() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('SPREADSHEET_ID is missing in Project Settings > Script properties.');
  const spreadsheet = SpreadsheetApp.openById(id);
  return spreadsheet.getSheetByName(TAB_NAME) || spreadsheet.insertSheet(TAB_NAME);
}

// Run once after pasting this version. Existing rows are backed up first.
function migrateRsvpColumns() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getRsvpSheet();
    const values = sheet.getDataRange().getValues();
    const empty = sheet.getLastRow() === 0;
    const headers = empty ? [] : values[0].map(String);
    if (!empty && JSON.stringify(headers) !== JSON.stringify(HEADERS)
        && JSON.stringify(headers) !== JSON.stringify(OLD_HEADERS)) {
      throw new Error('Unexpected column headers. Migration stopped without changes.');
    }
    if (JSON.stringify(headers) === JSON.stringify(HEADERS)) return;
    if (!empty) {
      const stamp = Utilities.formatDate(new Date(), 'UTC', 'yyyyMMdd-HHmmss');
      sheet.copyTo(sheet.getParent()).setName('RSVP backup ' + stamp);
      const rows = values.slice(1).map(row => HEADERS.map(header => {
        const index = headers.indexOf(header);
        let value = index < 0 ? '' : row[index];
        if (header === 'Response') value = normalizeResponse(value);
        return typeof value === 'string' ? safeCell(value) : value;
      }));
      sheet.clearContents();
      sheet.getRange(1, 1, rows.length + 1, HEADERS.length).setValues([HEADERS, ...rows]);
    } else {
      sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    }
    sheet.setFrozenRows(1);
    sheet.getRange('F:F').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    sheet.autoResizeColumns(1, HEADERS.length);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function normalizeResponse(value) {
  const text = String(value).toLowerCase();
  if (text === 'attending' || text === 'yes') return 'Yes';
  if (text === 'declined' || text === 'no') return 'No';
  return value;
}

function doGet() {
  return jsonResponse({ ok: true, message: 'Wedding RSVP service is running.' });
}

function doPost(event) {
  const lock = LockService.getScriptLock();
  try {
    const body = event && event.postData ? event.postData.contents : '';
    if (!body || body.length > 20000) throw new Error('Invalid request.');
    const data = JSON.parse(body);
    validateResponse(data);
    lock.waitLock(20000);
    const sheet = getRsvpSheet();
    const headers = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
    if (JSON.stringify(headers) !== JSON.stringify(HEADERS)) {
      throw new Error('Run migrateRsvpColumns before accepting submissions.');
    }
    if (sheet.getLastRow() > 1) {
      const duplicate = sheet.getRange(2, 7, sheet.getLastRow() - 1, 1)
        .createTextFinder(data.submissionId).matchEntireCell(true)
        .useRegularExpression(false).findNext();
      if (duplicate) return jsonResponse({ ok: true, submissionId: data.submissionId });
    }
    sheet.appendRow([
      safeCell(data.names.map(name => name.trim()).join(', ')),
      data.adults,
      data.kids,
      normalizeResponse(data.response),
      safeCell(data.note || ''),
      new Date(),
      data.submissionId,
      data.language === 'ro' ? 'RO' : 'EN',
      data.device || ''
    ]);
    SpreadsheetApp.flush();
    return jsonResponse({ ok: true, submissionId: data.submissionId });
  } catch (error) {
    console.error(error);
    return jsonResponse({ ok: false, message: 'The response could not be saved. Please retry.' });
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

function validateResponse(data) {
  if (!data || !['attending', 'declined', 'Yes', 'No'].includes(data.response)) throw new Error('Invalid response.');
  if (!Number.isInteger(data.adults) || data.adults < 1 || data.adults > 20) throw new Error('Invalid adult count.');
  if (!Number.isInteger(data.kids) || data.kids < 0 || data.kids > 20) throw new Error('Invalid kid count.');
  if (!Array.isArray(data.names) || data.names.length !== data.adults
      || data.names.some(name => typeof name !== 'string' || name.length > 150)) throw new Error('Invalid names.');
  const required = normalizeResponse(data.response) === 'Yes' ? data.names : data.names.slice(0, 1);
  if (required.some(name => !name.trim())) throw new Error('A name is required.');
  if (data.note !== undefined && (typeof data.note !== 'string' || data.note.length > 5000)) throw new Error('Invalid note.');
  if (typeof data.submissionId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(data.submissionId)) throw new Error('Invalid submission ID.');
  if (data.device !== undefined && !['mobile', 'pc'].includes(data.device)) throw new Error('Invalid device.');
}

function safeCell(value) {
  const text = String(value).trim();
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function jsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
