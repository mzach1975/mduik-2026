import { id, nowIso } from './util.js';
import { AUDIT_RETENTION_MONTHS } from './migrate.js';

/** Allocate the next sequential document number for a school. */
export async function nextNumber(env, schoolId, kind, prefix, year = new Date().getFullYear()) {
  const key = `${kind}:${year}`;
  const row = await env.DB.prepare(
    `INSERT INTO counters (school_id, name, value) VALUES (?, ?, 1)
     ON CONFLICT(school_id, name) DO UPDATE SET value = value + 1
     RETURNING value`,
  )
    .bind(schoolId, key)
    .first();
  return `${prefix}/${year}/${String(row.value).padStart(5, '0')}`;
}

/** Daily job: retention flagging (1st of the month) and audit purge. */
export async function runDaily(env) {
  const day = new Date().getUTCDate();
  const { results: schools } = await env.DB.prepare("SELECT id FROM schools WHERE status = 'active'").all();
  const summary = { schools: schools.length, retention: 0, auditPurged: 0 };
  if (day === 1) {
    for (const school of schools) summary.retention += await flagRetentionRecords(env, school.id);
  }
  summary.auditPurged = await purgeAuditLogs(env);
  return summary;
}

/** CR-PR 2026-11-20 CR-3: delete audit entries older than 3 months (no archive). */
export async function purgeAuditLogs(env) {
  const res = await env.DB.prepare(
    `DELETE FROM audit_logs WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${AUDIT_RETENTION_MONTHS} months')`,
  ).run();
  return res?.meta?.changes ?? 0;
}

/** Flag records past retention (FR-RET-05) - nothing deleted automatically. */
export async function flagRetentionRecords(env, schoolId) {
  const cutoff = new Date(Date.now() - 365 * 86400000).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT * FROM applications WHERE school_id = ? AND status = 'not_accepted'
     AND NOT EXISTS (SELECT 1 FROM retention_records rr WHERE rr.entity = 'application' AND rr.entity_id = applications.id)
     AND id IN (SELECT application_id FROM decisions WHERE decision = 'not_accepted' AND decided_at < ?)`,
  )
    .bind(schoolId, cutoff)
    .all();
  for (const app of results) {
    await env.DB.prepare(
      'INSERT INTO retention_records (id, school_id, entity, entity_id, label, flagged_at, status) VALUES (?,?,?,?,?,?,?)',
    )
      .bind(id('ret'), schoolId, 'application', app.id, `${app.reference} — ${app.student_name}`, nowIso(), 'pending')
      .run();
  }
  return results.length;
}
