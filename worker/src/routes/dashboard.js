import { Hono } from 'hono';
import { authMiddleware } from '../lib/auth.js';
import { json, today, monthOf } from '../lib/util.js';

const dashboard = new Hono();
dashboard.use('*', authMiddleware);

dashboard.get('/dashboard', async (c) => {
  const auth = c.get('auth');
  const db = c.env.DB;
  const role = auth.roleInSchool;
  const schoolId = auth.activeSchool;
  const day = today();
  const month = monthOf(day);

  if (auth.isSuper || role === 'super_admin') {
    const { results: schools } = await db.prepare(
      `SELECT s.id, s.name, s.category, s.state, s.status,
        (SELECT COUNT(*) FROM students st WHERE st.school_id = s.id AND st.status = 'active') AS students,
        (SELECT COUNT(*) FROM teacher_schools tm WHERE tm.school_id = s.id AND tm.status = 'active') AS teachers,
        (SELECT COUNT(*) FROM applications a WHERE a.school_id = s.id) AS applications,
       FROM schools s ORDER BY s.name`,
    ).all();
    const totals = schools.reduce(
      (acc, s) => ({
        schools: acc.schools + 1,
        students: acc.students + s.students,
        applications: acc.applications + s.applications,
      }),
      { schools: 0, students: 0, applications: 0 },
    );
    const { results: states } = await db.prepare(
      `SELECT s.state, COUNT(DISTINCT st.id) AS students, COUNT(DISTINCT t.teacher_id) AS teachers
       FROM schools s LEFT JOIN students st ON st.school_id = s.id AND st.status = 'active'
       LEFT JOIN teacher_schools t ON t.school_id = s.id AND t.status = 'active'
       GROUP BY s.state ORDER BY s.state`,
    ).all();
    return json({ role: 'super_admin', totals, schools, states, month });
  }

  if (!schoolId) return json({ role, empty: true });

  if (role === 'parent') {
    const { results: children } = await db.prepare(
      `SELECT s.id, s.full_name, s.status, sc.name AS school_name, sc.category,
        (SELECT cl.name FROM classes cl WHERE cl.id = s.class_id) AS class_name
       FROM parent_students ps JOIN students s ON s.id = ps.student_id JOIN schools sc ON sc.id = s.school_id
       WHERE ps.parent_id = ? ORDER BY s.full_name`,
    )
      .bind(auth.parent?.id || '')
      .all();
    const unread = await db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .bind(auth.user.id)
      .first();
    return json({ role: 'parent', children, unread: unread.n, month });
  }

  if (role === 'teacher') {
    const { results: upcoming } = await db.prepare(
      `SELECT iv.id, iv.scheduled_at, iv.mode, iv.location, iv.status, a.reference, a.student_name, a.category,
        (SELECT COUNT(*) FROM scores sc WHERE sc.interview_id = iv.id AND sc.assessor_id = ?) AS my_score
       FROM interviews iv JOIN applications a ON a.id = iv.application_id
       WHERE iv.school_id = ? AND iv.id IN (SELECT interview_id FROM interview_assessors WHERE assessor_id = ?)
       ORDER BY iv.scheduled_at ASC LIMIT 20`,
    )
      .bind(auth.user.id, schoolId, auth.user.id)
      .all();
    const pending = upcoming.filter((i) => !i.my_score && i.status !== 'cancelled');
    return json({ role: 'teacher', upcoming, pendingScores: pending.length, month });
  }

  // School Admin
  const { results: funnelRows } = await db.prepare(
    'SELECT status, COUNT(*) AS n FROM applications WHERE school_id = ? GROUP BY status',
  )
    .bind(schoolId)
    .all();
  const funnel = Object.fromEntries(funnelRows.map((r) => [r.status, r.n]));
  const counts = await db.prepare(
    `SELECT
      (SELECT COUNT(*) FROM students WHERE school_id = ? AND status = 'active') AS active_students,
      (SELECT COUNT(*) FROM teacher_schools WHERE school_id = ? AND status = 'active') AS teachers`,
  )
    .bind(schoolId, schoolId)
    .first();
  const { results: recentApps } = await db.prepare(
    'SELECT id, reference, student_name, status, submitted_at FROM applications WHERE school_id = ? ORDER BY submitted_at DESC LIMIT 6',
  )
    .bind(schoolId)
    .all();
  return json({
    role,
    counts,
    funnel,
    recentApplications: recentApps,
    school: {
      name: auth.school?.name,
      category: auth.school?.category,
    },
    month,
    day,
  });
});

export default dashboard;
