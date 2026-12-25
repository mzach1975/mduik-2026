import { Hono } from 'hono';
import { authMiddleware } from '../lib/auth.js';
import { json, bad, today, toCsv, downloadHeaders } from '../lib/util.js';
import { toXlsx, XLSX_TYPE } from '../lib/xlsx.js';
import { buildReportPdf } from '../lib/pdf.js';

const PLACEMENT_LABEL = { boarding: 'Boarding / Asrama', day: 'Day / Harian', temp_boarding: 'Temporary Boarding / Asrama Sementara' };

const reports = new Hono();
reports.use('*', authMiddleware);

const REPORT_ROLES = {
  'admissions-funnel': ['school_admin'],
  'interview-results': ['school_admin'],
  'registration-list': ['school_admin'],
  'student-records': ['school_admin'],
  'teacher-records': ['school_admin'],
  'teacher-assignments': ['school_admin'],
  'audit-log': ['school_admin'],
  'state-consolidated': ['super_admin'],
};

reports.get('/', (c) => {
  const auth = c.get('auth');
  const list = Object.keys(REPORT_ROLES).filter((k) => auth.isSuper || REPORT_ROLES[k].includes(auth.roleInSchool));
  return json({ reports: list });
});

reports.get('/:id', async (c) => {
  const auth = c.get('auth');
  const reportId = c.req.param('id');
  const allowed = REPORT_ROLES[reportId];
  if (!allowed) return bad('Laporan tidak dijumpai. / Report not found.', 404);
  if (!auth.isSuper && !allowed.includes(auth.roleInSchool)) return bad('Tiada akses. / No access.', 403);
  // Super Admin: all madrasahs by default, or one picked with ?school=. A NULL
  // school id matches every row (`school_id IS COALESCE(?, school_id)`).
  let schoolId = auth.activeSchool;
  if (auth.isSuper) {
    const picked = c.req.query('school');
    schoolId = picked && picked !== 'all' ? picked : null;
  }
  if (reportId === 'state-consolidated') schoolId = null;
  const db = c.env.DB;
  const from = c.req.query('from') || `${new Date().getUTCFullYear()}-01-01`;
  const to = c.req.query('to') || today();
  let def;

  if (reportId === 'admissions-funnel') {
    const { results } = await db.prepare(
      `SELECT school_id, status, COUNT(*) AS n FROM applications WHERE school_id IS COALESCE(?, school_id) AND submitted_at BETWEEN ? AND ? GROUP BY school_id, status`,
    )
      .bind(schoolId, `${from}T00:00:00`, `${to}T23:59:59`)
      .all();
    const total = results.reduce((s, r) => s + r.n, 0);
    def = {
      title: 'Admissions funnel / Saluran kemasukan',
      columns: [
        { key: 'status', label: 'Status' },
        { key: 'n', label: 'Applications' },
        { key: 'percent', label: '% of total', value: (r) => (total ? Math.round((r.n / total) * 100) : 0) },
      ],
      rows: results,
      summary: [{ label: 'Total applications', value: total }],
    };
  } else if (reportId === 'interview-results') {
    const { results } = await db.prepare(
      `SELECT a.school_id, a.reference, a.student_name, a.status, iv.scheduled_at,
        (SELECT GROUP_CONCAT(u.full_name, ', ') FROM scores sc JOIN users u ON u.id = sc.assessor_id WHERE sc.interview_id = iv.id) AS assessors,
        (SELECT AVG(sc.total) FROM scores sc WHERE sc.interview_id = iv.id) AS final_mark,
        (SELECT COUNT(*) FROM scores sc WHERE sc.interview_id = iv.id) AS scores_in
       FROM applications a JOIN interviews iv ON iv.application_id = a.id
       WHERE a.school_id IS COALESCE(?, a.school_id) AND iv.scheduled_at BETWEEN ? AND ? ORDER BY final_mark DESC`,
    )
      .bind(schoolId, from, `${to}T23:59:59`)
      .all();
    def = {
      title: 'Interview results / Keputusan temuduga',
      columns: [
        { key: 'reference', label: 'Reference' },
        { key: 'student_name', label: 'Applicant' },
        { key: 'scheduled_at', label: 'Interview' },
        { key: 'assessors', label: 'Assessors' },
        { key: 'scores_in', label: 'Scores in' },
        { key: 'final_mark', label: 'Final mark', value: (r) => (r.final_mark === null ? '-' : Number(r.final_mark).toFixed(2)) },
        { key: 'status', label: 'Status' },
      ],
      rows: results,
      summary: [{ label: 'Interviews', value: results.length }],
    };
  } else if (reportId === 'registration-list') {
    const sql = `SELECT s.id, s.school_id, s.full_name, s.status, s.ic_masked, s.created_at, s.registration_date, s.placement,
        (SELECT cl.name FROM classes cl WHERE cl.id = s.class_id) AS class_name,
        (SELECT p.full_name FROM parents p JOIN parent_students ps ON ps.parent_id = p.id WHERE ps.student_id = s.id LIMIT 1) AS parent_name,
        (SELECT p.phone FROM parents p JOIN parent_students ps ON ps.parent_id = p.id WHERE ps.student_id = s.id LIMIT 1) AS parent_phone
      FROM students s WHERE s.school_id IS COALESCE(?, s.school_id) AND s.status IN ('active','withdrawn','graduated')
      ORDER BY s.full_name`;
    const { results } = await db.prepare(sql).bind(schoolId).all();
    def = {
      title: 'Registration list / Senarai pendaftaran',
      columns: [
        { key: 'full_name', label: 'Student' },
        { key: 'ic_masked', label: 'IC / Passport No.' },
        { key: 'registration_date', label: 'Registration date' },
        { key: 'class_name', label: 'Class' },
        { key: 'placement', label: 'Placement', value: (r) => PLACEMENT_LABEL[r.placement] || '' },
        { key: 'parent_name', label: 'Parent' },
        { key: 'parent_phone', label: 'Phone' },
        { key: 'status', label: 'Status' },
      ],
      rows: results,
      summary: [{ label: 'Students', value: results.length }],
    };
  } else if (reportId === 'student-records') {
    const sql = `SELECT s.school_id, s.full_name, s.ic_masked, s.dob, s.gender, s.status, s.registration_date, s.placement,
        (SELECT cl.name FROM classes cl WHERE cl.id = s.class_id) AS class_name
      FROM students s WHERE s.school_id IS COALESCE(?, s.school_id) ORDER BY s.full_name`;
    const { results } = await db.prepare(sql).bind(schoolId).all();
    def = {
      title: 'Student records / Rekod pelajar',
      columns: [
        { key: 'full_name', label: 'Student' },
        { key: 'ic_masked', label: 'IC / Passport No.' },
        { key: 'gender', label: 'Gender' },
        { key: 'registration_date', label: 'Registration date' },
        { key: 'class_name', label: 'Class' },
        { key: 'placement', label: 'Placement', value: (r) => PLACEMENT_LABEL[r.placement] || '' },
        { key: 'status', label: 'Status' },
      ],
      rows: results,
      summary: [{ label: 'Students', value: results.length }],
    };
  } else if (reportId === 'teacher-records') {
    const { results } = await db.prepare(
      `SELECT tm.school_id, t.full_name, t.ic_masked, t.email, t.phone, tm.status,
        (SELECT GROUP_CONCAT(s.name, ', ') FROM teacher_schools m JOIN schools s ON s.id = m.school_id WHERE m.teacher_id = t.id AND m.status = 'active') AS schools
       FROM teacher_schools tm JOIN teachers t ON t.id = tm.teacher_id WHERE tm.school_id IS COALESCE(?, tm.school_id) ORDER BY t.full_name`,
    )
      .bind(schoolId)
      .all();
    def = {
      title: 'Asatizah records / Rekod asatizah',
      columns: [
        { key: 'full_name', label: 'Teacher' },
        { key: 'ic_masked', label: 'IC / Passport No.' },
        { key: 'email', label: 'Email' },
        { key: 'phone', label: 'Phone' },
        { key: 'schools', label: 'Schools' },
        { key: 'status', label: 'Status' },
      ],
      rows: results,
      summary: [{ label: 'Teachers', value: results.length }],
    };
  } else if (reportId === 'teacher-assignments') {
    const { results } = await db.prepare(
      `SELECT t.full_name, t.email, s.name AS school_name, 'teacher' AS role, tm.created_at AS started_at, tm.status
       FROM teacher_schools tm JOIN teachers t ON t.id = tm.teacher_id JOIN schools s ON s.id = tm.school_id
       WHERE tm.teacher_id IN (SELECT teacher_id FROM teacher_schools WHERE school_id IS COALESCE(?, school_id)) ORDER BY t.full_name, s.name`,
    )
      .bind(schoolId)
      .all();
    def = {
      title: 'Asatizah-madrasah assignments / Penugasan asatizah',
      columns: [
        { key: 'full_name', label: 'Teacher' },
        { key: 'school_name', label: 'School' },
        { key: 'role', label: 'Role' },
        { key: 'started_at', label: 'Since' },
        { key: 'status', label: 'Status' },
      ],
      rows: results,
    };
  } else if (reportId === 'audit-log') {
    const { results } = await db.prepare(
      `SELECT school_id, created_at, actor_name, actor_role, action, entity, entity_id, before_json, after_json
       FROM audit_logs WHERE school_id IS COALESCE(?, school_id) AND created_at BETWEEN ? AND ? ORDER BY created_at DESC LIMIT 5000`,
    )
      .bind(schoolId, from, `${to}T23:59:59`)
      .all();
    def = {
      title: 'Audit log / Log audit',
      columns: [
        { key: 'created_at', label: 'Time' },
        { key: 'actor_name', label: 'User' },
        { key: 'actor_role', label: 'Role' },
        { key: 'action', label: 'Action' },
        { key: 'entity', label: 'Entity' },
        { key: 'entity_id', label: 'Record' },
        { key: 'before_json', label: 'Before' },
        { key: 'after_json', label: 'After' },
      ],
      rows: results,
    };
  } else if (reportId === 'state-consolidated') {
    const { results } = await db.prepare(
      `SELECT s.state, s.name AS school_name, s.category,
        (SELECT COUNT(*) FROM students st WHERE st.school_id = s.id AND st.status = 'active') AS students,
        (SELECT COUNT(*) FROM teacher_schools tm WHERE tm.school_id = s.id AND tm.status = 'active') AS teachers
       FROM schools s ORDER BY s.state, s.name`,
    ).all();
    def = {
      title: 'State-level consolidated report / Laporan negeri',
      columns: [
        { key: 'state', label: 'State' },
        { key: 'school_name', label: 'School' },
        { key: 'students', label: 'Students' },
        { key: 'teachers', label: 'Teachers' },
      ],
      rows: results,
    };
  }

  const format = (c.req.query('format') || 'json').toLowerCase();
  // All-madrasah view: lead with the madrasah name so rows can be told apart.
  if (!schoolId && reportId !== 'state-consolidated' && def.rows.some((r) => r.school_id !== undefined)) {
    const { results: names } = await db.prepare('SELECT id, name FROM schools').all();
    const nameOf = Object.fromEntries(names.map((n) => [n.id, n.name]));
    def.rows = def.rows.map((r) => ({ ...r, school_name: r.school_id ? nameOf[r.school_id] || '' : '-' }));
    def.columns = [{ key: 'school_name', label: 'Madrasah' }, ...def.columns];
  }
  if (format === 'json') {
    // Functions do not survive JSON, so apply display formatting here.
    const columns = def.columns.map(({ value, ...col }) => col);
    const rows = def.rows.map((row) => {
      const out = { ...row };
      for (const col of def.columns) if (col.value) out[col.key] = col.value(row);
      return out;
    });
    return json({ report: reportId, ...def, columns, rows, from, to });
  }
  if (format === 'csv') {
    return new Response(toCsv(def.rows, def.columns), {
      headers: downloadHeaders(`${reportId}-${to}.csv`, 'text/csv; charset=utf-8'),
    });
  }
  if (format === 'xls' || format === 'excel') {
    return new Response(toXlsx(def.rows, def.columns, def.title), {
      headers: downloadHeaders(`${reportId}-${to}.xlsx`, XLSX_TYPE),
    });
  }
  if (format === 'pdf') {
    const columns = def.columns.map((col, i) => ({
      label: col.label,
      width: i === 0 ? 130 : 80,
      value: col.value || ((r) => r[col.key]),
    }));
    const bytes = buildReportPdf({
      school: schoolId ? await db.prepare('SELECT * FROM schools WHERE id = ?').bind(schoolId).first() : null,
      title: def.title,
      subtitle: `${from} — ${to}`,
      columns,
      rows: def.rows,
      summary: def.summary || [],
    });
    return new Response(bytes, { headers: downloadHeaders(`${reportId}-${to}.pdf`, 'application/pdf') });
  }
  return bad('Format tidak sah. / Invalid format.', 400);
});

export default reports;
