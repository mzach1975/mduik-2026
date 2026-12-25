import { Hono } from 'hono';
import { authMiddleware, requireRoles, encryptIc, hashIc, revokeAllSessions } from '../lib/auth.js';
import { id, nowIso, readJson, bad, json, pageParams, pagingMeta, stripIc, normalizeIc, validIc, upperName } from '../lib/util.js';
import {
  planParent,
  planFailure,
  linkParentToStudent,
  findParentByIc,
  parentInSchool,
  publicParent,
  normalizePhone,
  registerParent,
  ensureParentLogin,
} from '../lib/parents.js';
import { EMAIL_RE, message } from '../lib/people.js';
import { registerTeacher, findTeacherByIc, publicTeacher, teacherSchools, membership } from '../lib/teachers.js';
import { audit } from '../lib/audit.js';
import { PLACEMENTS, newStudentFields, activeClass, registrationDateError, studentFieldMessage } from '../lib/students.js';

const records = new Hono();
records.use('*', authMiddleware);

const staffOnly = requireRoles('school_admin');

records.get('/students', staffOnly, async (c) => {
  const auth = c.get('auth');
  const { page, pageSize, offset } = pageParams(c);
  const where = ['s.school_id = ?'];
  const binds = [auth.activeSchool];
  const q = String(c.req.query('q') || '').trim();
  if (q) {
    // A full IC / Passport No. is matched by its keyed hash; names by text.
    const icHash = validIc(q) ? await hashIc(c.env, q) : '';
    where.push('(s.full_name LIKE ? OR s.ic_hash = ?)');
    binds.push(`%${q}%`, icHash);
  }
  if (c.req.query('status')) {
    where.push('s.status = ?');
    binds.push(c.req.query('status'));
  }
  if (c.req.query('classId')) {
    where.push('s.class_id = ?');
    binds.push(c.req.query('classId'));
  }
  if (PLACEMENTS.includes(c.req.query('placement'))) {
    where.push('s.placement = ?');
    binds.push(c.req.query('placement'));
  }
  const w = where.join(' AND ');
  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM students s WHERE ${w}`).bind(...binds).first();
  const { results } = await c.env.DB.prepare(
    `SELECT s.*, (SELECT cl.name FROM classes cl WHERE cl.id = s.class_id) AS class_name
     FROM students s
     WHERE ${w} ORDER BY s.full_name LIMIT ? OFFSET ?`,
  )
    .bind(...binds, pageSize, offset)
    .all();
  return json({
    students: results.map(publicStudent),
    ...pagingMeta(count?.n || 0, page, pageSize),
  });
});

/** Student fields for the client: no IC hash/ciphertext. */
function publicStudent(s) {
  return stripIc(s);
}

records.get('/students/:id', staffOnly, async (c) => {
  const auth = c.get('auth');
  const studentId = c.req.param('id');
  const student = await c.env.DB.prepare(
    `SELECT s.*, (SELECT cl.name FROM classes cl WHERE cl.id = s.class_id) AS class_name
     FROM students s WHERE s.id = ? AND s.school_id = ?`,
  )
    .bind(studentId, auth.activeSchool)
    .first();
  if (!student) return bad('Pelajar tidak dijumpai. / Student not found.', 404);
  // Linked parents and guardians, read only: links are managed on the parent page.
  const parents = await c.env.DB.prepare(
    `SELECT p.id, p.full_name, p.ic_masked, p.phone, p.email, p.status, ps.relationship
     FROM parents p JOIN parent_students ps ON ps.parent_id = p.id WHERE ps.student_id = ? ORDER BY p.full_name`,
  )
    .bind(studentId)
    .all();
  return json({
    student: publicStudent(student),
    parents: parents.results,
  });
});

records.post('/students', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const body = await readJson(c);
  const fullName = upperName(body.fullName);
  if (!fullName) return bad('Nama pelajar diperlukan. / Student name is required.');
  const icError = studentIcError(body.ic);
  if (icError) return icError;
  const status = body.status || 'active';
  if (!['active', 'withdrawn', 'graduated', 'applicant'].includes(status)) return bad('Status tidak sah. / Invalid status.');
  const fields = await newStudentFields(c.env, auth.activeSchool, body);
  if (fields.error) return fields.error;
  const { class_name: className, ...extra } = fields.values;
  const ic = await encryptIc(c.env, body.ic);
  // Students are not unique by IC (warn only): the admin confirms to continue.
  const matches = await studentIcMatches(c.env, ic.hash, auth.activeSchool);
  if (matches.length && body.allowDuplicateIc !== true) {
    return json({ error: STUDENT_IC_EXISTS, code: 'student_ic_exists', matches }, 409);
  }
  const studentId = id('std');
  await c.env.DB.prepare(
    `INSERT INTO students (id, school_id, full_name, ic_hash, ic_enc, ic_masked, dob, gender, address,
      status, registration_date, class_id, placement, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
    .bind(
      studentId,
      auth.activeSchool,
      fullName,
      ic.hash,
      ic.enc,
      ic.masked,
      body.dob || null,
      body.gender || null,
      String(body.address || '').slice(0, 500),
      status,
      extra.registration_date,
      extra.class_id,
      extra.placement,
      nowIso(),
    )
    .run();
  return json({ id: studentId }, 201);
});

const STUDENT_IC_EXISTS =
  'No. IC / Pasport ini sudah wujud untuk pelajar lain. Semak sebelum meneruskan. / This IC / Passport No. already exists for another student. Check before continuing.';

function studentIcError(value) {
  if (!normalizeIc(value)) return bad('No. IC / Pasport pelajar diperlukan. / Student IC / Passport No. is required.', 400, { code: 'ic_required' });
  if (!validIc(value)) {
    return bad('No. IC / Pasport tidak sah (5–20 huruf atau angka). / Invalid IC / Passport No. (5–20 letters or digits).', 400, { code: 'ic_invalid' });
  }
  return null;
}

/** Students with the same IC hash. Another school's student shows only the school name. */
async function studentIcMatches(env, icHash, schoolId, excludeId = '') {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.full_name, s.status, s.school_id, sc.name AS school_name FROM students s JOIN schools sc ON sc.id = s.school_id
     WHERE s.ic_hash = ? AND s.id != ? LIMIT 5`,
  )
    .bind(icHash, excludeId)
    .all();
  return results.map((r) =>
    r.school_id === schoolId
      ? { id: r.id, full_name: r.full_name, status: r.status, school_name: r.school_name, sameSchool: true }
      : { school_name: r.school_name, sameSchool: false },
  );
}

records.patch('/students/:id', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const studentId = c.req.param('id');
  const student = await c.env.DB.prepare('SELECT * FROM students WHERE id = ? AND school_id = ?')
    .bind(studentId, auth.activeSchool)
    .first();
  if (!student) return bad('Not found', 404);
  const body = await readJson(c);
  const allowed = ['full_name', 'dob', 'gender', 'address', 'status'];
  const updates = {};
  for (const f of allowed) if (body[f] !== undefined) updates[f] = body[f];
  if (updates.full_name !== undefined) {
    updates.full_name = upperName(updates.full_name);
    if (!updates.full_name) return bad('Nama pelajar diperlukan. / Student name is required.');
  }
  if (body.status && !['active', 'withdrawn', 'graduated', 'applicant'].includes(body.status)) return bad('Status tidak sah. / Invalid status.');
  // CR-PR 2026-11-18: class (required once sent), placement and registration date; class changes are audited by name.
  let classNames = null;
  if (body.classId !== undefined) {
    if (!body.classId) return bad(studentFieldMessage('class_required'), 400, { code: 'class_required' });
    if (body.classId !== student.class_id) {
      const cls = await activeClass(c.env, auth.activeSchool, body.classId);
      if (!cls) return bad(studentFieldMessage('class_invalid'), 400, { code: 'class_invalid' });
      const old = student.class_id ? await c.env.DB.prepare('SELECT name FROM classes WHERE id = ?').bind(student.class_id).first() : null;
      classNames = { before: old?.name || null, after: cls.name };
      updates.class_id = cls.id;
    }
  }
  if (body.placement !== undefined) {
    if (!body.placement) return bad(studentFieldMessage('placement_required'), 400, { code: 'placement_required' });
    if (!PLACEMENTS.includes(body.placement)) return bad(studentFieldMessage('placement_invalid'), 400, { code: 'placement_invalid' });
    if (body.placement !== student.placement) updates.placement = body.placement;
  }
  if (body.registrationDate !== undefined) {
    const err = registrationDateError(body.registrationDate);
    if (err) return bad(studentFieldMessage(err), 400, { code: err });
    if (body.registrationDate !== student.registration_date) updates.registration_date = body.registrationDate;
  }
  if (body.ic !== undefined) {
    const icError = studentIcError(body.ic);
    if (icError) return icError;
    const ic = await encryptIc(c.env, body.ic);
    updates.ic_enc = ic.enc;
    updates.ic_hash = ic.hash;
    updates.ic_masked = ic.masked;
  }
  if (!Object.keys(updates).length) return bad('Tiada perubahan. / Nothing to update.');
  const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
  await c.env.DB.prepare(`UPDATE students SET ${sets}, updated_at = ? WHERE id = ?`)
    .bind(...Object.values(updates), nowIso(), studentId)
    .run();
  const before = {};
  for (const k of Object.keys(updates)) before[k] = student[k];
  const after = { ...updates };
  if (classNames) {
    before.class_name = classNames.before;
    after.class_name = classNames.after;
  }
  await audit(c, 'update', 'student', studentId, { before, after });
  return json({ ok: true });
});

/* ------------------------------ Classes (CR-PR 2026-11-18) ------------------------------ */
// A class is a label on the student (no fee effect). Names are unique per school (case-insensitive).
const CLASS_NOT_FOUND = 'Kelas tidak dijumpai. / Class not found.';

function classInput(body) {
  const name = String(body.name ?? '').trim().slice(0, 80);
  const description = String(body.description ?? '').trim().slice(0, 300);
  return { name, description };
}

async function classNameTaken(env, schoolId, name, excludeId = '') {
  return env.DB.prepare('SELECT 1 AS ok FROM classes WHERE school_id = ? AND lower(name) = lower(?) AND id != ?').bind(schoolId, name, excludeId).first();
}

const CLASS_EXISTS = 'Nama kelas sudah wujud di madrasah ini. / A class with this name already exists at this madrasah.';

records.get('/classes', staffOnly, async (c) => {
  const auth = c.get('auth');
  const { results } = await c.env.DB.prepare(
    `SELECT cl.*, (SELECT COUNT(*) FROM students s WHERE s.class_id = cl.id) AS student_count
     FROM classes cl WHERE cl.school_id = ? ORDER BY cl.status, lower(cl.name)`,
  )
    .bind(auth.activeSchool)
    .all();
  return json({ classes: results });
});

records.post('/classes', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const { name, description } = classInput(await readJson(c));
  if (!name) return bad('Nama kelas diperlukan. / Class name is required.', 400, { code: 'name_required' });
  if (await classNameTaken(c.env, auth.activeSchool, name)) return bad(CLASS_EXISTS, 409, { code: 'class_exists' });
  const classId = id('cls');
  await c.env.DB.prepare("INSERT INTO classes (id, school_id, name, description, status, created_at) VALUES (?,?,?,?,'active',?)")
    .bind(classId, auth.activeSchool, name, description || null, nowIso())
    .run();
  return json({ id: classId }, 201);
});

records.patch('/classes/:id', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const cls = await c.env.DB.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').bind(c.req.param('id'), auth.activeSchool).first();
  if (!cls) return bad(CLASS_NOT_FOUND, 404);
  const body = await readJson(c);
  const updates = {};
  if (body.name !== undefined) {
    const { name } = classInput(body);
    if (!name) return bad('Nama kelas diperlukan. / Class name is required.', 400, { code: 'name_required' });
    if (await classNameTaken(c.env, auth.activeSchool, name, cls.id)) return bad(CLASS_EXISTS, 409, { code: 'class_exists' });
    if (name !== cls.name) updates.name = name;
  }
  if (body.description !== undefined) {
    const description = classInput(body).description || null;
    if (description !== cls.description) updates.description = description;
  }
  if (body.status !== undefined) {
    if (!['active', 'inactive'].includes(body.status)) return bad('Status tidak sah. / Invalid status.');
    if (body.status !== cls.status) updates.status = body.status;
  }
  if (!Object.keys(updates).length) return json({ ok: true });
  const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
  await c.env.DB.prepare(`UPDATE classes SET ${sets}, updated_at = ? WHERE id = ?`).bind(...Object.values(updates), nowIso(), cls.id).run();
  const before = {};
  for (const k of Object.keys(updates)) before[k] = cls[k];
  await audit(c, 'update', 'class', cls.id, { before, after: updates });
  return json({ ok: true });
});

records.delete('/classes/:id', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const cls = await c.env.DB.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').bind(c.req.param('id'), auth.activeSchool).first();
  if (!cls) return bad(CLASS_NOT_FOUND, 404);
  const used = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM students WHERE class_id = ?').bind(cls.id).first();
  if (used?.n) {
    return bad(
      `Kelas ini mempunyai ${used.n} pelajar. Pindahkan pelajar atau nyahaktifkan kelas. / This class has ${used.n} students. Move them or deactivate the class.`,
      409,
      { code: 'class_in_use', students: used.n },
    );
  }
  await c.env.DB.prepare('DELETE FROM classes WHERE id = ?').bind(cls.id).run();
  await audit(c, 'delete', 'class', cls.id, { before: { name: cls.name, description: cls.description, status: cls.status } });
  return json({ ok: true });
});

/* ----------------------------- Teachers ----------------------------- */
/** Teachers who are members of the active school (one record per teacher across schools). */
records.get('/teachers', staffOnly, async (c) => {
  const auth = c.get('auth');
  const { results } = await c.env.DB.prepare(
    `SELECT t.*, tm.status AS status, u.email AS login_email, u.status AS user_status, u.must_change_password,
       (SELECT GROUP_CONCAT(s.name, ', ') FROM teacher_schools m JOIN schools s ON s.id = m.school_id
        WHERE m.teacher_id = t.id AND m.status = 'active') AS schools
     FROM teacher_schools tm JOIN teachers t ON t.id = tm.teacher_id LEFT JOIN users u ON u.id = t.user_id
     WHERE tm.school_id = ? ORDER BY t.full_name`,
  )
    .bind(auth.activeSchool)
    .all();
  return json({ teachers: results.map(publicTeacher) });
});

/** IC / Passport No. search for the add teacher form. Only the keyed hash is queried. */
records.get('/teachers/lookup', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const ic = c.req.query('ic') || '';
  if (!validIc(ic)) return bad(message('ic_invalid'), 400, { code: 'ic_invalid' });
  const teacher = await findTeacherByIc(c.env, ic);
  await audit(c, 'ic_lookup', 'teacher', teacher?.id || null, { after: { matched: !!teacher } });
  if (!teacher) return json({ match: null });
  const schools = await teacherSchools(c.env, teacher.id);
  return json({
    match: {
      ...publicTeacher(teacher),
      schools,
      memberHere: schools.some((s) => s.school_id === auth.activeSchool && s.status === 'active'),
    },
  });
});

/**
 * Add teacher: a login is always created. An IC / Passport No. match adds a
 * membership to this school instead of a new teacher; an email/phone match
 * needs "use existing" or "create anyway" with a reason.
 */
records.post('/teachers', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const body = await readJson(c);
  const r = await registerTeacher(
    c.env,
    {
      teacherId: body.teacherId || null,
      ic: body.ic,
      name: body.fullName,
      email: body.email,
      phone: body.phone,
      createAnyway: body.createAnyway === true,
      duplicateReason: body.duplicateReason,
    },
    { schoolId: auth.activeSchool, appUrl: c.env.APP_URL || new URL(c.req.url).origin },
  );
  if (r.response) return r.response;
  if (r.login.error) return bad(message(r.login.error, 'teacher'), 409, { code: r.login.error });
  return json({ id: r.teacher.id, userId: r.login.userId, linked: !r.created, loginCreated: r.login.created }, r.created ? 201 : 200);
});

records.patch('/teachers/:id', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const teacher = await c.env.DB.prepare('SELECT * FROM teachers WHERE id = ?').bind(c.req.param('id')).first();
  const member = teacher && (await membership(c.env, teacher.id, auth.activeSchool));
  if (!member) return bad(message('not_found', 'teacher'), 404);
  const body = await readJson(c);
  const updates = {};
  if (body.full_name !== undefined) {
    if (!String(body.full_name).trim()) return bad(message('name_required'));
    updates.full_name = String(body.full_name).trim().slice(0, 160);
  }
  if (body.email !== undefined) {
    const email = String(body.email).trim().slice(0, 160);
    if (!EMAIL_RE.test(email)) return bad(message('email_invalid'));
    updates.email = email;
  }
  if (body.phone !== undefined) {
    if (!normalizePhone(body.phone)) return bad(message('phone_invalid'));
    updates.phone = String(body.phone).trim().slice(0, 40);
    updates.phone_norm = normalizePhone(updates.phone);
  }
  if (body.ic !== undefined) {
    if (!validIc(body.ic)) return bad(message('ic_invalid'), 400, { code: 'ic_invalid' });
    const ic = await encryptIc(c.env, body.ic);
    const other = await c.env.DB.prepare('SELECT id FROM teachers WHERE ic_hash = ? AND id != ?').bind(ic.hash, teacher.id).first();
    if (other) return bad('No. IC / Pasport ini milik rekod asatizah lain. / This IC / Passport No. belongs to another asatizah record.', 409);
    Object.assign(updates, { ic_hash: ic.hash, ic_enc: ic.enc, ic_masked: ic.masked });
  }
  const status = ['active', 'inactive'].includes(body.status) ? body.status : null;
  if (!Object.keys(updates).length && !status) return bad('Tiada perubahan. / Nothing to update.');
  if (updates.email && teacher.user_id && updates.email.toLowerCase() !== String(teacher.email || '').toLowerCase()) {
    const taken = await c.env.DB.prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?').bind(updates.email, teacher.user_id).first();
    if (taken) return bad('E-mel sudah digunakan. / Email already in use.', 409);
  }
  const stmts = [];
  if (Object.keys(updates).length) {
    const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    stmts.push(c.env.DB.prepare(`UPDATE teachers SET ${sets} WHERE id = ?`).bind(...Object.values(updates), teacher.id));
    if (updates.email && teacher.user_id) stmts.push(c.env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(updates.email, teacher.user_id));
  }
  // Status is per school: it ends or restores this school's membership and teacher role only.
  if (status) {
    stmts.push(c.env.DB.prepare('UPDATE teacher_schools SET status = ? WHERE teacher_id = ? AND school_id = ?').bind(status, teacher.id, auth.activeSchool));
    if (teacher.user_id) {
      stmts.push(
        c.env.DB.prepare("UPDATE user_roles SET status = ?, ended_at = ? WHERE user_id = ? AND school_id = ? AND role = 'teacher'")
          .bind(status, status === 'active' ? null : nowIso(), teacher.user_id, auth.activeSchool),
      );
    }
  }
  await c.env.DB.batch(stmts);
  const before = { status: member.status };
  const after = status ? { status } : {};
  for (const k of Object.keys(updates)) {
    if (k === 'ic_hash' || k === 'ic_enc' || k === 'phone_norm') continue;
    before[k] = teacher[k];
    after[k] = updates[k];
  }
  await audit(c, 'update', 'teacher', teacher.id, { before, after });
  return json({ ok: true });
});

/* ------------------------------ Parents ------------------------------ */
const superOnly = async (c, next) => {
  if (!c.get('auth')?.isSuper) {
    return bad('Hanya Pentadbir Super boleh memadam atau menyahaktifkan akaun ibu bapa. / Only the Super Admin can delete or deactivate a parent account.', 403);
  }
  return next();
};

const NOT_YOUR_PARENT =
  'Anda hanya boleh mengemas kini ibu bapa yang mempunyai anak di madrasah ini. / You can only edit a parent who has a child at this madrasah.';

records.get('/parents', staffOnly, async (c) => {
  const auth = c.get('auth');
  const q = String(c.req.query('q') || '').trim();
  const { results } = await c.env.DB.prepare(
    `SELECT p.*,
       (SELECT COUNT(*) FROM parent_students ps JOIN students s ON s.id = ps.student_id
        WHERE ps.parent_id = p.id AND (?1 IS NULL OR s.school_id = ?1)) AS children,
       (SELECT COUNT(DISTINCT s.school_id) FROM parent_students ps JOIN students s ON s.id = ps.student_id
        WHERE ps.parent_id = p.id) AS schools
     FROM parents p
     WHERE (?1 IS NULL OR p.id IN (SELECT ps.parent_id FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE s.school_id = ?1))
       AND (?2 = '' OR p.full_name LIKE ?2 OR p.email LIKE ?2 OR p.phone LIKE ?2 OR p.ic_hash = ?3)
     ORDER BY p.full_name LIMIT 300`,
  )
    .bind(auth.activeSchool || null, q ? `%${q}%` : '', validIc(q) ? await hashIc(c.env, q) : '')
    .all();
  return json({ parents: results.map(publicParent) });
});

/** IC search for the registration and parent forms. Only the keyed hash is queried. */
records.get('/parents/lookup', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const ic = c.req.query('ic') || '';
  if (!validIc(ic)) return bad(message('ic_invalid'), 400, { code: 'ic_invalid' });
  const parent = await findParentByIc(c.env, ic);
  if (!parent) return json({ match: null });
  const { results: links } = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, s.school_id, sc.name AS school_name, ps.relationship
     FROM parent_students ps JOIN students s ON s.id = ps.student_id JOIN schools sc ON sc.id = s.school_id
     WHERE ps.parent_id = ? ORDER BY sc.name, s.full_name`,
  )
    .bind(parent.id)
    .all();
  const here = auth.isSuper ? links : links.filter((l) => l.school_id === auth.activeSchool);
  return json({
    match: {
      ...publicParent(parent),
      children: here,
      linkedSchools: [...new Set(links.map((l) => l.school_name))],
    },
  });
});

records.get('/parents/:id', staffOnly, async (c) => {
  const auth = c.get('auth');
  const parent = await c.env.DB.prepare('SELECT * FROM parents WHERE id = ?').bind(c.req.param('id')).first();
  if (!parent) return bad('Not found', 404);
  const { results: children } = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, s.ic_masked, s.status, s.school_id, ps.relationship, sc.name AS school_name,
       (SELECT COUNT(*) FROM parent_students x WHERE x.student_id = s.id) AS link_count
     FROM parent_students ps JOIN students s ON s.id = ps.student_id
     JOIN schools sc ON sc.id = s.school_id WHERE ps.parent_id = ? ORDER BY sc.name, s.full_name`,
  )
    .bind(parent.id)
    .all();
  if (!children.some((ch) => ch.school_id === auth.activeSchool) && !auth.isSuper) return bad('Forbidden', 403);
  const visible = auth.isSuper ? children : children.filter((ch) => ch.school_id === auth.activeSchool);
  const isAdmin = auth.isSuper || auth.roleInSchool === 'school_admin';
  return json({
    parent: publicParent(parent),
    children: visible.map((ch) => ({ ...ch, last_link: ch.link_count <= 1 })),
    canEdit: isAdmin,
    canLink: isAdmin && !!auth.activeSchool,
    canDeactivate: auth.isSuper,
  });
});

/**
 * Add parent: name, IC / Passport No., email and phone are required. An IC
 * match uses the existing parent; an email/phone match (parent or teacher)
 * needs "use existing" or "create anyway" with a reason. A login is created
 * with the IC / Passport No. as its first password.
 */
records.post('/parents', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const body = await readJson(c);
  let student = null;
  if (body.studentId) {
    student = await c.env.DB.prepare('SELECT * FROM students WHERE id = ? AND school_id = ?').bind(body.studentId, auth.activeSchool).first();
    if (!student) return bad('Pelajar tidak dijumpai. / Student not found.', 404);
  } else if (!auth.isSuper) {
    return bad('Pilih anak untuk dipautkan. / Choose a child to link.', 400, { code: 'student_required' });
  }
  if (!auth.activeSchool) return bad('Pilih madrasah dahulu. / Select a madrasah first.');
  const r = await registerParent(
    c.env,
    {
      parentId: body.parentId || null,
      ic: body.ic,
      name: body.fullName,
      email: body.email,
      phone: body.phone,
      address: body.address,
      createAnyway: body.createAnyway === true,
      duplicateReason: body.duplicateReason,
    },
    {
      schoolId: auth.activeSchool,
      appUrl: c.env.APP_URL || new URL(c.req.url).origin,
      studentIds: student ? [student.id] : [],
      relationship: body.relationship,
    },
  );
  if (r.response) return r.response;
  const { parent, plan, login } = r;
  if (!plan.create) {
    await audit(c, 'link', 'parent', parent.id, { after: { via: 'manual', studentId: student?.id || null, matchedByIc: !!plan.matchedByIc } });
  }
  return json({ id: parent.id, linked: !plan.create, userId: login.userId, loginCreated: login.created, loginError: login.error || null }, plan.create ? 201 : 200);
});

/** School Admin edits only parents with a child at their school. */
records.patch('/parents/:id', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const parent = await c.env.DB.prepare('SELECT * FROM parents WHERE id = ?').bind(c.req.param('id')).first();
  if (!parent) return bad('Not found', 404);
  if (!auth.isSuper && !(await parentInSchool(c.env, parent.id, auth.activeSchool))) return bad(NOT_YOUR_PARENT, 403);
  const body = await readJson(c);
  const updates = {};
  if (body.fullName !== undefined) {
    if (!String(body.fullName).trim()) return bad('Nama diperlukan. / Name is required.');
    updates.full_name = upperName(body.fullName);
  }
  // Email and phone are mandatory, so they can be changed but not cleared.
  if (body.email !== undefined) {
    const email = String(body.email).trim().slice(0, 160);
    if (!EMAIL_RE.test(email)) return bad(message('email_invalid'));
    updates.email = email;
  }
  if (body.phone !== undefined) {
    if (!normalizePhone(body.phone)) return bad(message('phone_invalid'));
    updates.phone = String(body.phone).trim().slice(0, 40);
    updates.phone_norm = normalizePhone(updates.phone);
  }
  if (body.address !== undefined) updates.address = String(body.address).slice(0, 500);
  if (body.ic !== undefined) {
    if (!validIc(body.ic)) return bad(message('ic_invalid'), 400, { code: 'ic_invalid' });
    const ic = await encryptIc(c.env, body.ic);
    const other = await c.env.DB.prepare('SELECT id FROM parents WHERE ic_hash = ? AND id != ?').bind(ic.hash, parent.id).first();
    if (other) return bad('No. IC / Pasport ini milik rekod ibu bapa lain. / This IC / Passport No. belongs to another parent record.', 409);
    Object.assign(updates, { ic_hash: ic.hash, ic_enc: ic.enc, ic_masked: ic.masked });
  }
  if (!Object.keys(updates).length) return bad('Tiada perubahan. / Nothing to update.');
  if (updates.email && parent.user_id && updates.email.toLowerCase() !== String(parent.email || '').toLowerCase()) {
    const taken = await c.env.DB.prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?').bind(updates.email, parent.user_id).first();
    if (taken) return bad('E-mel sudah digunakan. / Email already in use.', 409);
  }
  const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
  const stmts = [c.env.DB.prepare(`UPDATE parents SET ${sets}, updated_at = ? WHERE id = ?`).bind(...Object.values(updates), nowIso(), parent.id)];
  if (updates.email && parent.user_id) stmts.push(c.env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(updates.email, parent.user_id));
  await c.env.DB.batch(stmts);
  const before = {};
  const after = {};
  for (const k of Object.keys(updates)) {
    if (k === 'ic_hash' || k === 'ic_enc' || k === 'phone_norm') continue;
    before[k] = parent[k];
    after[k] = updates[k];
  }
  await audit(c, 'update', 'parent', parent.id, { before, after });
  return json({ ok: true });
});

/**
 * Link child (parent page only). The child must be a student of the admin's
 * own school; the link records that school. A parent can have children at
 * several schools, each linked by that school's admin.
 */
records.post('/parents/:id/link', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const body = await readJson(c);
  const student = await c.env.DB.prepare('SELECT * FROM students WHERE id = ? AND school_id = ?')
    .bind(body.studentId || '', auth.activeSchool)
    .first();
  if (!student) return bad('Pelajar tidak dijumpai di madrasah ini. / Student not found at this madrasah.', 404);
  const plan = await planParent(
    c.env,
    { parentId: c.req.param('id'), ic: body.parentIc, email: body.email, phone: body.phone },
    { schoolId: auth.activeSchool },
  );
  const failure = planFailure(plan);
  if (failure) return failure;
  const added = await linkParentToStudent(c.env, plan.parent.id, student.id, auth.activeSchool, body.relationship);
  if (!added) return bad('Anak ini sudah dipautkan. / This child is already linked.', 409, { code: 'already_linked' });
  const login = await ensureParentLogin(c.env, plan.parent, auth.activeSchool, { appUrl: c.env.APP_URL || new URL(c.req.url).origin });
  await audit(c, 'link', 'parent', plan.parent.id, {
    after: { studentId: student.id, schoolId: auth.activeSchool, relationship: body.relationship || 'guardian' },
  });
  return json({ ok: true, loginCreated: login.created });
});

/**
 * Remove link: deletes only the parent_students row (never the parent account
 * or the student). Removing a child's last link needs confirmLastLink.
 */
records.delete('/parents/:id/links/:studentId', requireRoles('school_admin'), async (c) => {
  const auth = c.get('auth');
  const parentId = c.req.param('id');
  const studentId = c.req.param('studentId');
  const link = await c.env.DB.prepare(
    `SELECT ps.*, s.school_id AS student_school, s.full_name AS student_name FROM parent_students ps
     JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = ? AND ps.student_id = ?`,
  )
    .bind(parentId, studentId)
    .first();
  if (!link) return bad('Pautan tidak dijumpai. / Link not found.', 404);
  if (!auth.isSuper && link.student_school !== auth.activeSchool) {
    return bad('Anda hanya boleh membuang pautan pelajar madrasah anda. / You can only remove links for students in your own madrasah.', 403);
  }
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM parent_students WHERE student_id = ?').bind(studentId).first();
  const lastLink = (count?.n || 0) <= 1;
  const body = await readJson(c);
  if (lastLink && body.confirmLastLink !== true) {
    return bad(
      'Ini pautan terakhir pelajar ini; pelajar tidak akan mempunyai ibu bapa atau penjaga. Sahkan untuk meneruskan. / This is the student’s last link; the student will have no parent or guardian. Confirm to continue.',
      409,
      { code: 'last_link' },
    );
  }
  await c.env.DB.prepare('DELETE FROM parent_students WHERE id = ?').bind(link.id).run();
  await audit(c, 'unlink', 'parent', parentId, {
    before: { studentId, studentName: link.student_name, relationship: link.relationship, schoolId: link.student_school },
    after: { lastLink },
  });
  return json({ ok: true, lastLink });
});

/** Ends (or restores) the parent's portal role. A login with other active roles stays open. */
async function setParentLogin(env, parent, active) {
  if (!parent.user_id) return;
  await env.DB.prepare("UPDATE user_roles SET status = ?, ended_at = ? WHERE user_id = ? AND role = 'parent'")
    .bind(active ? 'active' : 'inactive', active ? null : nowIso(), parent.user_id)
    .run();
  if (active) {
    await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(parent.user_id).run();
    return;
  }
  const other = await env.DB.prepare(
    "SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role != 'parent' AND status = 'active' AND ended_at IS NULL LIMIT 1",
  )
    .bind(parent.user_id)
    .first();
  if (!other) await env.DB.prepare("UPDATE users SET status = 'inactive' WHERE id = ?").bind(parent.user_id).run();
  await revokeAllSessions(env, parent.user_id);
}

records.post('/parents/:id/status', superOnly, async (c) => {
  const parent = await c.env.DB.prepare('SELECT * FROM parents WHERE id = ?').bind(c.req.param('id')).first();
  if (!parent) return bad('Not found', 404);
  const body = await readJson(c);
  if (!['active', 'inactive'].includes(body.status)) return bad('Status tidak sah. / Invalid status.');
  await c.env.DB.prepare('UPDATE parents SET status = ?, updated_at = ? WHERE id = ?').bind(body.status, nowIso(), parent.id).run();
  await setParentLogin(c.env, parent, body.status === 'active');
  await audit(c, body.status === 'active' ? 'activate' : 'deactivate', 'parent', parent.id, {
    before: { status: parent.status },
    after: { status: body.status },
  });
  return json({ ok: true, status: body.status });
});

records.delete('/parents/:id', superOnly, async (c) => {
  const parent = await c.env.DB.prepare('SELECT * FROM parents WHERE id = ?').bind(c.req.param('id')).first();
  if (!parent) return bad('Not found', 404);
  await setParentLogin(c.env, parent, false);
  const stmts = [
    c.env.DB.prepare('DELETE FROM parent_students WHERE parent_id = ?').bind(parent.id),
    c.env.DB.prepare('DELETE FROM parents WHERE id = ?').bind(parent.id),
  ];
  if (parent.user_id) stmts.push(c.env.DB.prepare('UPDATE users SET parent_id = NULL WHERE id = ? AND parent_id = ?').bind(parent.user_id, parent.id));
  await c.env.DB.batch(stmts);
  await audit(c, 'delete', 'parent', parent.id, { before: { full_name: parent.full_name, ic_masked: parent.ic_masked } });
  return json({ ok: true });
});

/* --------------------------- Parent portal --------------------------- */
/** One card per linked child (across madrasahs): name, madrasah, class, placement, status. */
records.get('/portal/children', requireRoles('parent'), async (c) => {
  const auth = c.get('auth');
  if (!auth.parent) return json({ children: [] });
  const { results: children } = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, s.status, s.school_id, s.placement, s.registration_date, sc.name AS school_name, sc.category,
       (SELECT cl.name FROM classes cl WHERE cl.id = s.class_id) AS class_name
     FROM parent_students ps JOIN students s ON s.id = ps.student_id JOIN schools sc ON sc.id = s.school_id
     WHERE ps.parent_id = ? ORDER BY sc.name, s.full_name`,
  )
    .bind(auth.parent.id)
    .all();
  return json({ children });
});

records.get('/portal/children/:id', requireRoles('parent'), async (c) => {
  const auth = c.get('auth');
  const studentId = c.req.param('id');
  const link = await c.env.DB.prepare('SELECT 1 FROM parent_students WHERE parent_id = ? AND student_id = ?')
    .bind(auth.parent?.id, studentId)
    .first();
  if (!link) return bad('Forbidden', 403);
  const student = await c.env.DB.prepare('SELECT s.*, (SELECT cl.name FROM classes cl WHERE cl.id = s.class_id) AS class_name, sc.name AS school_name, sc.phone AS school_phone, sc.email AS school_email FROM students s JOIN schools sc ON sc.id = s.school_id WHERE s.id = ?')
    .bind(studentId)
    .first();
  return json({ student: stripIc(student) });
});

records.get('/portal/applications', requireRoles('parent'), async (c) => {
  const auth = c.get('auth');
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.reference, a.student_name, a.status, a.offer_status, a.offer_deadline, a.submitted_at, s.name AS school_name
     FROM applications a JOIN schools s ON s.id = a.school_id
     WHERE lower(a.parent_email) = lower(?) ORDER BY a.submitted_at DESC`,
  )
    .bind(auth.user.email)
    .all();
  return json({ applications: results });
});

records.patch('/portal/contact', requireRoles('parent'), async (c) => {
  const auth = c.get('auth');
  if (!auth.parent) return bad('Profil ibu bapa tidak dijumpai. / Parent profile not found.', 404);
  const body = await readJson(c);
  const updates = {};
  for (const f of ['phone', 'address', 'email']) if (body[f] !== undefined && body[f] !== '') updates[f] = String(body[f]).trim().slice(0, f === 'address' ? 500 : 160);
  if (!Object.keys(updates).length) return bad('Tiada perubahan. / Nothing to update.');
  if (updates.email) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email)) return bad('E-mel tidak sah. / Invalid email.');
    const taken = await c.env.DB.prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?').bind(updates.email, auth.user.id).first();
    if (taken) return bad('E-mel sudah digunakan. / Email already in use.', 409);
  }
  const fields = { ...updates };
  if (updates.phone !== undefined) fields.phone_norm = normalizePhone(updates.phone);
  const sets = Object.keys(fields).map((k) => `${k} = ?`).join(', ');
  const stmts = [c.env.DB.prepare(`UPDATE parents SET ${sets}, updated_at = ? WHERE id = ?`).bind(...Object.values(fields), nowIso(), auth.parent.id)];
  if (updates.email) stmts.push(c.env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(updates.email, auth.user.id));
  await c.env.DB.batch(stmts);
  return json({ ok: true });
});

export default records;
