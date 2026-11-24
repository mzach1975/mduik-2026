import { Hono } from 'hono';
import { authMiddleware } from '../lib/auth.js';
import { readJson, bad, json, nowIso, pageParams, pagingMeta } from '../lib/util.js';
import { audit } from '../lib/audit.js';
import { FEEDBACK_TYPES, FEEDBACK_GROUPS } from './public.js';

/** CR-PR 2026-11-21 CR-2: feedback dashboard, Super Admin only. Submission is POST /public/feedback. */
const fb = new Hono();
const STATUSES = ['active', 'resolved', 'kiv'];

fb.use('/feedback', authMiddleware);
fb.use('/feedback/*', authMiddleware);
const superOnly = async (c, next) => {
  if (!c.get('auth')?.isSuper) return bad('Hanya Pentadbir Super. / Super Admin only.', 403);
  return next();
};
fb.use('/feedback', superOnly);
fb.use('/feedback/*', superOnly);

fb.get('/feedback', async (c) => {
  const q = c.req.query();
  const where = [];
  const args = [];
  if (STATUSES.includes(q.status)) where.push('f.status = ?') && args.push(q.status);
  if (FEEDBACK_TYPES.includes(q.type)) where.push('f.type = ?') && args.push(q.type);
  if (FEEDBACK_GROUPS.includes(q.group)) where.push('f.feedback_group = ?') && args.push(q.group);
  if (q.q) {
    where.push('(f.reference LIKE ? OR f.description LIKE ?)');
    args.push(`%${q.q}%`, `%${q.q}%`);
  }
  const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { page, pageSize, offset } = pageParams(c);
  const db = c.env.DB;
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM feedback f ${sql}`).bind(...args).first();
  const { results } = await db
    .prepare(
      `SELECT f.id, f.reference, f.type, f.feedback_group, f.description, f.status, f.remark, f.created_at, f.updated_at,
        u.full_name AS submitter_name,
        (SELECT COUNT(*) FROM documents d WHERE d.owner_type = 'feedback' AND d.owner_id = f.id) AS document_count
       FROM feedback f LEFT JOIN users u ON u.id = f.user_id ${sql}
       ORDER BY f.created_at DESC LIMIT ? OFFSET ?`,
    )
    .bind(...args, pageSize, offset)
    .all();
  const { results: counts } = await db
    .prepare('SELECT status, type, feedback_group, COUNT(*) AS n FROM feedback GROUP BY status, type, feedback_group')
    .all();
  const summary = { total: 0, status: {}, type: {}, group: {} };
  for (const r of counts) {
    summary.total += r.n;
    summary.status[r.status] = (summary.status[r.status] || 0) + r.n;
    summary.type[r.type] = (summary.type[r.type] || 0) + r.n;
    summary.group[r.feedback_group] = (summary.group[r.feedback_group] || 0) + r.n;
  }
  return json({ feedback: results, summary, ...pagingMeta(total.n, page, pageSize) });
});

fb.get('/feedback/:id', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT f.id, f.reference, f.type, f.feedback_group, f.description, f.status, f.remark, f.created_at, f.updated_at, f.updated_by,
      u.full_name AS submitter_name, u.email AS submitter_email
     FROM feedback f LEFT JOIN users u ON u.id = f.user_id WHERE f.id = ?`,
  )
    .bind(c.req.param('id'))
    .first();
  if (!row) return bad('Maklum balas tidak dijumpai. / Feedback not found.', 404);
  const { results: documents } = await c.env.DB.prepare(
    "SELECT id, filename, content_type, size FROM documents WHERE owner_type = 'feedback' AND owner_id = ? ORDER BY created_at",
  )
    .bind(row.id)
    .all();
  return json({ feedback: row, documents });
});

fb.patch('/feedback/:id', async (c) => {
  const auth = c.get('auth');
  const row = await c.env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(c.req.param('id')).first();
  if (!row) return bad('Maklum balas tidak dijumpai. / Feedback not found.', 404);
  const body = await readJson(c);
  if (!STATUSES.includes(body.status)) return bad('Status tidak sah. / Invalid status.', 400, { code: 'status_invalid' });
  const remark = body.remark === undefined ? row.remark : String(body.remark || '').trim().slice(0, 2000) || null;
  if (body.status === row.status && remark === row.remark) return bad('Tiada perubahan. / Nothing to update.');
  await c.env.DB.prepare('UPDATE feedback SET status = ?, remark = ?, updated_at = ?, updated_by = ? WHERE id = ?')
    .bind(body.status, remark, nowIso(), auth.user.full_name || auth.user.id, row.id)
    .run();
  await audit(c, 'update', 'feedback', row.id, {
    before: { status: row.status, remark: row.remark },
    after: { status: body.status, remark },
    schoolId: null,
  });
  return json({ ok: true });
});

fb.delete('/feedback/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(c.req.param('id')).first();
  if (!row) return bad('Maklum balas tidak dijumpai. / Feedback not found.', 404);
  const { results: docs } = await c.env.DB.prepare("SELECT id, r2_key FROM documents WHERE owner_type = 'feedback' AND owner_id = ?")
    .bind(row.id)
    .all();
  if (c.env.BUCKET) for (const d of docs) if (d.r2_key) await c.env.BUCKET.delete(d.r2_key);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM documents WHERE owner_type = 'feedback' AND owner_id = ?").bind(row.id),
    c.env.DB.prepare('DELETE FROM feedback WHERE id = ?').bind(row.id),
  ]);
  await audit(c, 'delete', 'feedback', row.id, {
    before: { reference: row.reference, type: row.type, group: row.feedback_group, status: row.status },
    schoolId: null,
  });
  return json({ ok: true });
});

export default fb;
