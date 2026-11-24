// CR-PR 2026-11-21: student and parent names in capitals (CR-1); feedback form
// and Super Admin feedback dashboard (CR-2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';
import worker from '../worker/src/index.js';
import { signToken, SESSION_COOKIE } from '../worker/src/lib/auth.js';
import { ensureSchema } from '../worker/src/lib/migrate.js';

const base = { ic: '150101-14-1234', classId: 'cls_a', placement: 'boarding' };

/** POST /public/feedback as multipart, optionally signed in. */
async function sendFeedback(t, fields, { who, files = [], env } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append('files', f);
  const headers = {};
  if (who) {
    const u = t.users[who] || who;
    headers.cookie = `${SESSION_COOKIE}=${await signToken(t.env, { sub: u.id, sch: u.school || null })}`;
  }
  const res = await worker.fetch(new Request('http://test/api/public/feedback', { method: 'POST', body: form, headers }), env || t.env, { waitUntil() {} });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const pdf = (name = 'a.pdf', size = 10) => new File([new Uint8Array(size)], name, { type: 'application/pdf' });

test('CR-1: student and parent names are stored in capitals (create, edit)', async () => {
  const t = await setup();
  const s = await t.call('adminA', 'POST', '/students', { ...base, fullName: '  Ali bin Abu ' });
  assert.equal(s.status, 201);
  assert.equal(t.one('SELECT full_name FROM students WHERE id = ?', s.data.id).full_name, 'ALI BIN ABU');
  assert.equal((await t.call('adminA', 'PATCH', `/students/${s.data.id}`, { full_name: 'Ali bin Ahmad' })).status, 200);
  assert.equal(t.one('SELECT full_name FROM students WHERE id = ?', s.data.id).full_name, 'ALI BIN AHMAD');

  const p = await t.call('adminA', 'POST', '/parents', {
    studentId: s.data.id, fullName: 'Siti Aminah', ic: '800101-14-1111', email: 'Siti@Test.my', phone: '012-1111111', relationship: 'mother',
  });
  assert.equal(p.status, 201, JSON.stringify(p.data));
  const par = t.one("SELECT id, full_name, email, user_id FROM parents WHERE email LIKE 'siti@%' COLLATE NOCASE");
  assert.equal(par.full_name, 'SITI AMINAH');
  assert.notEqual(par.email, par.email.toUpperCase()); // email is not uppercased
  assert.equal(t.one('SELECT full_name FROM users WHERE id = ?', par.user_id).full_name, 'SITI AMINAH');
  assert.equal((await t.call('adminA', 'PATCH', `/parents/${par.id}`, { fullName: 'Siti Aminah binti Ali' })).status, 200);
  assert.equal(t.one('SELECT full_name FROM parents WHERE id = ?', par.id).full_name, 'SITI AMINAH BINTI ALI');

  // Asatizah names are unchanged (CR-1 covers students and parents only).
  const tc = await t.call('adminA', 'POST', '/teachers', { fullName: 'Ustaz Ahmad', ic: '700101-14-2222', email: 'ahmad@test.my', phone: '013-2222222' });
  assert.equal(tc.status, 201, JSON.stringify(tc.data));
  assert.equal(t.one("SELECT full_name FROM teachers WHERE email = 'ahmad@test.my'").full_name, 'Ustaz Ahmad');
});

test('CR-1: migration converts existing student, parent and parent-login names once', async () => {
  const t = await setup();
  t.sql("INSERT INTO students (id, school_id, full_name, status, created_at) VALUES ('std_x','sch_a','Ali Abu','active','2026-01-01')");
  t.sql("INSERT INTO parents (id, full_name, email, created_at) VALUES ('par_x','Siti Aminah','s@test','2026-01-01')");
  t.sql("INSERT INTO users (id, email, full_name, password_hash, status, parent_id, created_at) VALUES ('usr_p','s@test','Siti Aminah','x','active','par_x','2026-01-01')");
  await ensureSchema(t.env);
  assert.equal(t.one("SELECT full_name FROM students WHERE id = 'std_x'").full_name, 'ALI ABU');
  assert.equal(t.one("SELECT full_name FROM parents WHERE id = 'par_x'").full_name, 'SITI AMINAH');
  assert.equal(t.one("SELECT full_name FROM users WHERE id = 'usr_p'").full_name, 'SITI AMINAH');
  assert.equal(t.one("SELECT full_name FROM users WHERE id = 'usr_adminA'").full_name, 'adminA'); // staff untouched
  assert.ok(t.one("SELECT 1 AS ok FROM settings WHERE key = 'migration:cr-2026-11-21-upper-names'"));
});

test('CR-2: anonymous feedback with documents; validation; Turnstile when configured', async () => {
  const t = await setup();
  const ok = await sendFeedback(t, { type: 'complaint', group: 'public', description: 'Sistem lambat semasa log masuk.' }, { files: [pdf(), pdf('b.pdf')] });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.match(ok.data.reference, /^FB-\d{6}-[0-9A-F]{6}$/);
  const row = t.one('SELECT * FROM feedback WHERE id = ?', ok.data.id);
  assert.equal(row.status, 'active');
  assert.equal(row.feedback_group, 'public');
  assert.equal(row.user_id, null);
  assert.equal(t.one("SELECT COUNT(*) AS n FROM documents WHERE owner_type = 'feedback' AND owner_id = ?", ok.data.id).n, 2);

  assert.equal((await sendFeedback(t, { type: 'praise', group: 'public', description: 'x'.repeat(20) })).data.code, 'type_invalid');
  assert.equal((await sendFeedback(t, { type: 'complaint', group: 'staff', description: 'x'.repeat(20) })).data.code, 'group_invalid');
  assert.equal((await sendFeedback(t, { type: 'complaint', group: 'public', description: 'short' })).data.code, 'description_required');
  const four = await sendFeedback(t, { type: 'complaint', group: 'public', description: 'x'.repeat(20) }, { files: [pdf(), pdf(), pdf(), pdf()] });
  assert.equal(four.data.code, 'too_many_files');
  const html = new File(['<b>'], 'x.html', { type: 'text/html' });
  assert.equal((await sendFeedback(t, { type: 'complaint', group: 'public', description: 'x'.repeat(20) }, { files: [html] })).data.code, 'file_type');
  const big = await sendFeedback(t, { type: 'complaint', group: 'public', description: 'x'.repeat(20) }, { files: [pdf('big.pdf', 5 * 1024 * 1024 + 1)] });
  assert.equal(big.data.code, 'file_size');

  // With a Turnstile secret, anonymous submissions need a valid token.
  const env = { ...t.env, TURNSTILE_SECRET: 'secret', TURNSTILE_SITE_KEY: 'site' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /turnstile\/v0\/siteverify/);
    return new Response(JSON.stringify({ success: init.body.get('response') === 'good' }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const fields = { type: 'improvement', group: 'public', description: 'Tambah carian pelajar.' };
    assert.equal((await sendFeedback(t, fields, { env })).data.code, 'captcha_failed');
    assert.equal((await sendFeedback(t, { ...fields, turnstileToken: 'bad' }, { env })).data.code, 'captcha_failed');
    assert.equal((await sendFeedback(t, { ...fields, turnstileToken: 'good' }, { env })).status, 201);
    // Signed-in users skip the captcha.
    assert.equal((await sendFeedback(t, fields, { env, who: 'adminA' })).status, 201);
  } finally {
    globalThis.fetch = realFetch;
  }
  const cfg = await worker.fetch(new Request('http://test/api/public/feedback/config'), env, { waitUntil() {} });
  assert.deepEqual(await cfg.json(), { siteKey: 'site' });
});

test('CR-2: group comes from the role of a signed-in parent or asatizah', async () => {
  const t = await setup();
  t.sql("INSERT INTO users (id, email, full_name, password_hash, status, created_at) VALUES ('usr_par','p@test','P','x','active','2026-01-01')");
  t.sql("INSERT INTO user_roles (id, user_id, school_id, role, started_at, status) VALUES ('url_par','usr_par','sch_a','parent','2026-01-01','active')");
  t.sql("INSERT INTO users (id, email, full_name, password_hash, status, created_at) VALUES ('usr_tch','t@test','T','x','active','2026-01-01')");
  t.sql("INSERT INTO user_roles (id, user_id, school_id, role, started_at, status) VALUES ('url_tch','usr_tch','sch_a','teacher','2026-01-01','active')");
  const fields = { type: 'improvement', group: 'public', description: 'Cadangan penambahbaikan.' };
  const p = await sendFeedback(t, fields, { who: { id: 'usr_par', school: 'sch_a' } });
  const tc = await sendFeedback(t, fields, { who: { id: 'usr_tch', school: 'sch_a' } });
  const a = await sendFeedback(t, { ...fields, group: 'parent' }, { who: 'adminA' });
  assert.equal(t.one('SELECT feedback_group, user_id FROM feedback WHERE id = ?', p.data.id).feedback_group, 'parent');
  assert.equal(t.one('SELECT feedback_group FROM feedback WHERE id = ?', tc.data.id).feedback_group, 'asatizah');
  assert.equal(t.one('SELECT feedback_group, user_id FROM feedback WHERE id = ?', a.data.id).user_id, 'usr_adminA');
});

test('CR-2: Super Admin dashboard: list, summary, status with remark (audited), delete', async () => {
  const t = await setup();
  const a = await sendFeedback(t, { type: 'complaint', group: 'public', description: 'Aduan pertama sistem.' }, { files: [pdf()] });
  await sendFeedback(t, { type: 'improvement', group: 'asatizah', description: 'Cadangan kedua sistem.' });

  assert.equal((await t.call('adminA', 'GET', '/feedback')).status, 403);
  assert.equal((await t.call('adminA', 'PATCH', `/feedback/${a.data.id}`, { status: 'resolved' })).status, 403);
  assert.equal((await t.call('adminA', 'DELETE', `/feedback/${a.data.id}`)).status, 403);

  const list = await t.call('super', 'GET', '/feedback');
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 2);
  assert.deepEqual(list.data.summary.status, { active: 2 });
  assert.deepEqual(list.data.summary.type, { complaint: 1, improvement: 1 });
  assert.equal((await t.call('super', 'GET', '/feedback?type=complaint')).data.feedback.length, 1);
  assert.equal((await t.call('super', 'GET', '/feedback?q=Cadangan')).data.feedback.length, 1);

  const detail = await t.call('super', 'GET', `/feedback/${a.data.id}`);
  assert.equal(detail.data.documents.length, 1);
  assert.equal((await t.call('super', 'GET', `/documents/${detail.data.documents[0].id}`)).status !== 403, true);

  assert.equal((await t.call('super', 'PATCH', `/feedback/${a.data.id}`, { status: 'done' })).data.code, 'status_invalid');
  assert.equal((await t.call('super', 'PATCH', `/feedback/${a.data.id}`, { status: 'kiv', remark: 'Tunggu bajet.' })).status, 200);
  const row = t.one('SELECT status, remark, updated_by FROM feedback WHERE id = ?', a.data.id);
  assert.deepEqual({ ...row }, { status: 'kiv', remark: 'Tunggu bajet.', updated_by: 'super' });
  const log = t.one("SELECT before_json, after_json, school_id FROM audit_logs WHERE entity = 'feedback' AND action = 'update'");
  assert.equal(JSON.parse(log.after_json).status, 'kiv');
  assert.equal(log.school_id, null);
  assert.equal((await t.call('super', 'GET', '/feedback?status=kiv')).data.feedback.length, 1);

  assert.equal((await t.call('super', 'DELETE', `/feedback/${a.data.id}`)).status, 200);
  assert.equal(t.one('SELECT COUNT(*) AS n FROM feedback').n, 1);
  assert.equal(t.one("SELECT COUNT(*) AS n FROM documents WHERE owner_type = 'feedback'").n, 0);
  assert.ok(t.one("SELECT 1 AS ok FROM audit_logs WHERE entity = 'feedback' AND action = 'delete'"));
});
