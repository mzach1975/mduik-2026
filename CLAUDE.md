# CLAUDE.md

MDUIK School Administration System: a multi-tenant system for admissions, records and a parent portal (school fees and the Bursar role were removed on 2026-12-25). It runs on Cloudflare Workers with D1 and R2, and the frontend is React 19 + Vite. Production: https://mduik.org (also https://mduik.mohdzakaria.workers.dev; D1 database `mduik-db`).

**At the start of every new session, read `CODE.md`** for the architecture, data model, data flows and business rules before changing code. Keep it up to date when the schema, a flow or a rule changes.

## Commands
- `npm run dev`: Vite frontend
- `npm run worker:dev`: Worker locally (wrangler)
- `npm run build`: frontend build (deploy needs it)
- `npm test`: integration tests (`node --test "tests/**/*.test.mjs"`; needs Node ≥ 22.13 for `node:sqlite`). Use the glob: Node 22 in CI does not accept a folder argument.
- `npx wrangler deploy --dry-run --outdir .wrangler-dry`: check the Worker bundles
- `node scripts/generate-seed.mjs`: regenerate `seed.sql` (reference data only: `retention_config`; no demo data). The first Super Admin comes from the `BOOTSTRAP_ADMIN` secret (`.dev.vars` locally).
- Deploy: a push to `main` runs `.github/workflows/deploy.yml` (npm test → build → D1 export as artifact `d1-backup-<sha>`, kept 30 days → apply `schema.sql` → deploy → smoke test `/api/health`)

## Layout
- `worker/src/routes/*`: Hono routes, mounted under `/api` in `worker/src/index.js` (auth, public, admissions, records, finance, reports, dashboard, admin, tenants)
- `worker/src/lib/people.js`: shared person rules: required fields, email/phone match across parents and teachers, `ensureLogin`, welcome message
- `worker/src/lib/parents.js` / `teachers.js`: parent and teacher services (IC lookup, plan → commit, linking, school memberships)
- `worker/src/lib/auth.js`: sessions, PBKDF2 passwords, IC crypto (`hashIc`, `encryptIc`), first-password sentinel, `must_change_password` gate
- `worker/src/lib/util.js`: `normalizeIc`, `validIc`, `maskIc`, `bad`, ids
- `worker/src/lib/templates.js`: global email templates (defaults + `email_templates` overrides), `getTemplate`, `renderTemplate`. `notify({ template, vars })` uses them.
- `worker/src/lib/xlsx.js`: dependency-free `.xlsx` writer (`toXlsx`, `XLSX_TYPE`) for every Excel export
- `worker/src/lib/migrate.js`: runtime migrations (run once per isolate before each `/api/*` request), including `migrateCr20261109`
- `worker/src/lib/students.js`: student registration date / class / placement rules (CR-PR 2026-11-18)
- `worker/src/lib/maintenance.js`: `nextNumber` (application references), `runDaily`, `purgeAuditLogs`, `flagRetentionRecords`
- `src/pages/*`: React pages. `src/components/ParentPicker.jsx` is the shared IC search and duplicate UI (`kind="parent"|"teacher"`). `src/pages/auth/ForcePassword.jsx` is the forced first-password screen.
- `src/locales/{bm,en}.js`: all UI text (BM is the default; add every key to both files)
- `tests/`: the Worker runs against an in-memory SQLite D1 shim (`tests/helpers.mjs`); `tests/fixtures/schema-v1.sql` is the pre-migration schema. `parents.test.mjs` (parent spec) and `cr-2026-11-09.test.mjs` (CR tests) cover all 18 CR test cases.
- `document/`: SPEC.md, SRS docx, `Change_Request_2026-11-09.md`. The School Admin manual (draft v0.2) is not in the repo.

## Conventions
- Email: Cloudflare Email Service binding `EMAIL`, sender `MAIL_FROM` (`no_reply@mduik.org`). `/api/auth/forgot` sends only if a user has that email.
- Every school-owned query filters by `auth.activeSchool`. Super Admin (`auth.isSuper`) bypasses role checks.
- API error messages are bilingual: `'Mesej BM. / English message.'`, returned via `bad(msg, status, extra)`; person-rule messages come from `message(code, kind)` in people.js.
- `schema.sql` is re-applied on every deploy and must stay idempotent. Never put `ALTER TABLE` there. Add new columns to the `CREATE TABLE` (for fresh databases) and to `migrate.js` (for existing ones), and create indexes on new columns only in `migrate.js`. Destructive migrations back up to `migration_backups` first and are guarded by a `settings` marker.
- ICs are stored as `ic_hash` (peppered SHA-256), `ic_enc` (AES-GCM) and `ic_masked`. Search only by the hash. Never return `ic_hash`/`ic_enc` to clients (`publicParent`, `publicTeacher`, `stripIc`; import `report_json` stays server side).
- Use `audit(c, action, entity, id, { before, after })` for writes, except the actions CR-PR 2026-11-20 CR-5 removed (record creation, views, imports, retention, announcements update/delete, uploads, profile/password, see below). Don't re-add them.
- Some files use CRLF; edit with CRLF-safe tools. Python is not installed (use Node for scripts).
- Make small, targeted edits. Run `npm test` and `npm run build` after changes.

## Business rules: parents (spec, Nov 2026)
- One parent record per person, linked to many students across schools; `parent_students.school_id` stores the school on each link.
- Parent records and logins are created or linked only by School Admin (registration of an accepted applicant, Add parent, Users, import). The public form creates neither.
- IC match → use the existing parent. New IC with an email/phone match (any parent or teacher) → 409 `duplicate_contact`; the admin chooses "Use existing" (same kind only) or `createAnyway` with a reason of at least 5 characters. Applies to registration, `POST /parents`, `POST /teachers`, `POST /users` (role parent/teacher) and CSV import (`duplicateAction` on confirm).
- School Admin edits a parent only if the parent has a child at their school. Delete/deactivate is Super Admin only, enforced server-side.
- Portal: one card per child (name, madrasah, class, placement, status) across madrasahs.

## Business rules: CR 2026-11-09
- No fee plans (all school fees were later removed, see "Finance removed").
- "IC / Passport No." (IC, passport, birth certificate or MyKid) is mandatory for students, parents and teachers. `normalizeIc` = uppercase, spaces and hyphens removed; `validIc` = 5–20 letters/digits; mask `********1234`. Hash is unique on parents and teachers; a student match only warns (409 `student_ic_exists`, then `allowDuplicateIc: true`).
- Add student: no parent section, class, phone, email or fee. Student page shows parents read only; links are made and removed on the Parents page ("Link child" for own-school students; "Remove link" asks again when it is the student's last parent: `confirmLastLink`).
- Teachers: one record and one login per person; schools are rows in `teacher_schools`. An IC match adds a membership. A login is always created.
- Parent/teacher login ID = IC or email. The first password is the IC, stored as the sentinel `idhash$initial` and checked against `users.ic_hash` (no PBKDF2 cost at creation). `users.must_change_password` makes every API call return 403 `password_change_required` until changed; the new password must be ≥ 8 characters and not the IC. The welcome email shows email + masked IC, never a password. Admin logins are unchanged; reset still works.
- Import: no class columns; the dry run flags IC, email and phone duplicates; nothing is created silently.

## Business rules: CR-PR 2026-11-11 (`document/CR-PR-111126.md`)
- PR-1 fixed: the schedule endpoint accepts local and full ISO date-times (the UI sent `toISOString()`, which the old regex rejected).
- Application form: no category field (application takes the school's category); minimum age 7, no maximum; at least one supporting document required (400 `documents_required`).
- On submit: confirmation email to the parent; notice to School Admins and the school contact email.
- Status page: progress steps, "what next" per status, school contact, phone matched loosely, auto-check from the success link.
- Interviews: one or more interviewers (max 10); completed when all have scored. Checklist of 8 items (sections 7 and 8), each with a tick and a remark.

## Business rules: CR-PR 2026-11-14 (`document/CR-PR-14112026.md`)
- PR-1: school create/update validate school and admin email (the due-day/month checks went with the fees on 2026-12-25), admin password (≥ 8) and a unique name (409 `school_exists`). `app.onError` maps SQLite UNIQUE/CHECK/NOT NULL/FK errors to a bilingual 4xx naming the field; only other errors give "System error" (`code: system_error`).
- PR-2: `findTeacherByIc` falls back to the teacher's login (`users.ic_hash`) and backfills `teachers.ic_hash/ic_enc/ic_masked`; the match is shown and "Add to school" adds a membership.
- CR-1: Super Admin edits school name and category (Schools page). CR-2: the Schools modal closes only via Cancel/X (`Modal persistent`).
- CR-3: School Admin cannot change name, short name, category, state or status (`ADMIN_LOCKED`, read-only in Settings). School Admin / Super Admin can change their own login email in Account settings with the current password.
- CR-4: interview location is a dropdown of active schools (default: this school). CR-5: "Add user" shown to Super Admin only. CR-6/7: "Teacher"/"Guru" → "Asatizah" in both locales and server messages; teacher IC label "Asatizah MyKad / Passport No.". Role keys and routes stay `teacher`.

## Business rules: CR-PR 2026-11-17 (`document/CR-PR-17112026.md`)
- CR-1: "school"/"sekolah" → "madrasah" in every UI label (both locales), server messages, emails, PDF footer and page title. Code identifiers, routes (`/schools`), tables and role keys (`school_admin`) are unchanged. Kept "Previous school" (applicant's prior education) and example emails.
- CR-2: landing page is a lead-capture page: hero (copy + Apply/Status) with a sign-in card (`components/LoginForm.jsx`, shared with `/login`), announcements, CTA band. Removed the features, category, how-it-works and parent-portal sections; colours unchanged.
- CR-3: Super Admin can create a Super Admin in Users (`POST /users` role `super_admin`, `school_id` NULL, typed password ≥ 8 required, 400 `password_rule`). School Admin gets 403.
- CR-4: parent portal shows all linked children across madrasahs (server was already cross-madrasah); parents get no madrasah switcher or sidebar madrasah block, no welcome title on the dashboard, no "Update contact details" (button, modal and child-page link removed; `PATCH /portal/contact` kept), no "Public site" in the profile menu.

## Business rules: CR-PR 2026-11-18 (`document/CR-PR-18112026.md`)
- CR-1: student `registration_date` (default today, not in the future, editable, audited; existing rows backfilled from `created_at`).
- CR-2: Settings → Classes tab (School Admin CRUD): name (unique per madrasah) + description + active/inactive. A class with students cannot be deleted (409 `class_in_use`); deactivate instead.
- CR-3/4: `students.class_id` required on Add student, registration and import (active class only); editable on the student page; class changes audited with before/after class names. Column is `class_id` because `migrateCr20261109` drops `class_name`.
- CR-5: `placement` `boarding|day|temp_boarding` (Asrama / Harian / Asrama Sementara), required on create, editable. Import accepts the key or the BM/EN label.
- `document/CR-PR-18112026.txt` is a different CR (remove login page, demo data, new Super Admin) and is not implemented.

## Business rules: CR-PR 2026-11-20 (`document/CR-PR-20112026.md`)
- PR-1: reports for Super Admin cover all madrasahs (`school_id IS COALESCE(?, school_id)`) with a "Madrasah" column, or one madrasah via `?school=<id>` (picker on Reports). School Admin stays on their active madrasah.
- PR-2: Excel exports (reports, finance exports, ledger) are real `.xlsx` (`lib/xlsx.js`); sheet names are sanitised (no `/`).
- CR-1/CR-2: Super Admin → Email templates (`/app/email-templates`, `GET/PATCH/DELETE /email-templates/:key`): edit BM/EN subject and body with `{{placeholders}}` (unknown ones rejected, `template_unknown_vars`), switch each email on/off, restore default. Every email is bilingual: subject "BM / EN", body BM then EN. Off = portal notification kept, `email_status = 'disabled'`. Account and password-reset templates are `locked` (always on). Only changed text is stored. Edits audited (`update`/`reset` email_template).
- CR-3: audit log retention 3 months: `runDaily` → `purgeAuditLogs` deletes older rows (no archive); `retention_config.audit_log` = 3.
- CR-4: browser tab title and header brand are just "MDUIK".
- CR-5: no longer audited: own email/password change; create/view school; create user (and the teacher/parent it creates); view application/interview/student/parent/portal child/portal receipt/report; schedule interview; registration (parent create/link, register student); create student/class/manual invoice; tracking/reminders toggles; parent IC lookup and create; portal contact update; teacher create/add_membership; announcement update/delete; retention scan/dismiss/delete/anonymise; import dry run/confirm and the records it creates; document upload. Login (raw insert in auth.js) is still recorded.
- CR-6: no `/login` page; `/login` redirects to `/#login` (landing sign-in card). Logout goes to `/`.
- CR-7: `migrateCr20261120` deletes `migration_backups` rows of every migration whose `migration:<name>` marker is set (runs every isolate).
- CR-8: data reset: all tables emptied except `settings` (migration markers only) and `retention_config`; R2 objects deleted. `bootstrapSuperAdmin` (migrate.js) creates the first Super Admin from the `BOOTSTRAP_ADMIN` secret (JSON `{fullName,email,phone,ic,language,password}`) when there is no active Super Admin, with `must_change_password = 1`. Delete the secret afterwards.

## Business rules: CR-PR 2026-11-21 (`document/CR-PR-21112026.md`; the `.txt` of the same date is ignored)
- CR-1: student and parent `full_name` stored in capitals (`upperName` in util.js) on create, edit, registration, import and parent create/edit; also the parent login name. Email and asatizah names unchanged. `migrateCr20261121` uppercased existing rows once (marker `migration:cr-2026-11-21-upper-names`).
- CR-2: feedback button next to the language toggle (public header and app topbar, `components/FeedbackButton.jsx`). `POST /public/feedback` (multipart): type `improvement|complaint`, group `parent|asatizah|public` (set from the role for a signed-in parent/asatizah, otherwise chosen), description 10–5000 chars, up to 3 files (image/PDF, 5 MB each, `documents.owner_type = feedback`). Anonymous allowed; anonymous submits need Cloudflare Turnstile (`TURNSTILE_SECRET` secret, `TURNSTILE_SITE_KEY` var, served by `GET /public/feedback/config`; verification is skipped when the secret is unset). Signed-in users skip the captcha. No emails.
- Super Admin only: `/app/feedback` (`GET /feedback` with summary counts and filters, `GET/PATCH/DELETE /feedback/:id`). Status `active` (default) / `resolved` / `kiv` with a remark; update and delete audited with `school_id` NULL. Delete also removes the files from R2. Not per madrasah; no Excel export.

## Business rules: finance removed (2026-12-25, user request)
- No fees, invoices, payments, receipts, credit, refunds, write-offs, fee adjustments, reminders, finance reports/emails or `opening-balances` import, and no `bursar` role (`POST /users` with role bursar → 403). Don't re-add them.
- `migrateRemoveFinance` (marker `migration:remove-finance-2026-12-25`) drops the finance tables and the fee/schedule/bank/prefix columns of `schools` and fee/tracking columns of `students`, deletes bursar roles (a user left with no role is deactivated), the `financial_record` retention row, finance template overrides and invoice/receipt counters. Existing DBs keep `bursar` in the old `user_roles` CHECK (harmless).
- Parent portal kept: one card per child (name, madrasah, class, placement, status); child page shows student info and madrasah contact.

## Decisions (CR 2026-11-09)
- Kept the peppered SHA-256 `ic_hash` (no HMAC switch yet).
- Initial password verified via the stored IC hash (sentinel) rather than a PBKDF2 hash of the IC, to stay within Workers CPU limits on bulk creation.
- Welcome email shows the email and the masked IC only.
- "Last link" warning is about the student losing their last parent.

## Session log
- 2026-11-04 (`e217536`): parent service, IC lookup, `POST/PATCH/DELETE /parents`, Super-Admin-only delete/deactivate, per-school portal cards, school-scoped credit, 11 tests.
- 2026-11-09 (`61d3554`, `4a872d8`): implemented CR 2026-11-09 end to end (backend, `migrateCr20261109`, UI, locales, forced password screen, logo `public/images/mduik.jpg`, seed, deploy backup + test step); fixed `npm test` for Node 22 in CI. Deploy `42566803089` succeeded; on production the migration ran (marker set, 34 backup rows, `fee_plans` dropped, 4 teacher memberships). 26 tests pass.
- 2026-11-12 (`41ff9fc`, `b0fdc7c`): custom domain `mduik.org` bound (route in wrangler.toml), `APP_URL` = https://mduik.org, secret `MAIL_FROM` = `no_reply@mduik.org` (also the code fallback). Email Service verified: test mail delivered to the owner's Gmail inbox. 33 tests pass.
- 2026-11-14: implemented CR-PR 2026-11-14 (PR-1, PR-2, CR-1..CR-7). Production finding: 4 of 5 teachers had no `ic_hash` (IC only on the login) — root cause of PR-2. 40 tests pass. Not yet committed/deployed.
- 2026-11-18: implemented CR-PR 2026-11-17 (CR-1..CR-4). 44 tests pass. Committed `a5fca17`.
- 2026-11-19: implemented CR-PR 2026-11-18 (classes, registration date, class, placement; `migrateCr20261118`). 51 tests pass. Committed `a1d2e62`.
- 2026-11-20: implemented CR-PR 2026-11-20 (PR-1, PR-2, CR-1..CR-8; `migrateCr20261120`, `bootstrapSuperAdmin`). 57 tests pass. Committed `5ffdc46`, deploy `44705563139` OK. CR-8 done on production: export saved locally to `backups/mduik-db-pre-cr8-2026-11-20.sql` (git-ignored), 1,041 rows and 4 R2 files deleted, Super Admin created via `BOOTSTRAP_ADMIN` (secret deleted afterwards), must change password at first login.
- 2026-12-25: removed school fees and the Bursar role (backend, `migrateRemoveFinance`, UI, locales, tests). Committed `4902a0d`, deploy `51792363672` OK; follow-up fix for the Super Admin dashboard SQL (trailing comma). 59 tests pass.
- 2026-11-24: implemented CR-PR 2026-11-21 (CR-1 uppercase names, CR-2 feedback; `migrateCr20261121`). 62 tests pass. Committed `4466c91`, deploy `45347443498` OK. Turnstile site key in wrangler.toml, `TURNSTILE_SECRET` set.

## Next steps
1. Download the `d1-backup-4a872d8…` artifact from run `42566803089` and store it permanently (expires after 30 days).
2. Click through the new UI in a browser (desktop and phone width): add student (IC warning), Parents add/Link child/Remove link, Teachers add by IC, Users with parent/teacher role, registration with student IC, Schools/Settings (no fee fields), imports, first-login password change, portal cards.
3. Update the School Admin manual to draft v0.2 with new screenshots (the manual is outside the repo).
4. Backfill IC hashes for parents and teachers created before IC was mandatory (IC search can't find them; old passport ICs were hashed digits-only and won't match).
5. Welcome emails for large imports may hit the Workers subrequest limit; consider queueing them.
6. Decide whether to switch `hashIc` to an HMAC with a dedicated secret (needs re-hashing stored ICs).
