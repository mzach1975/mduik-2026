import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { useAuth } from '../auth';
import { api } from '../api';
import Icon from './Icon';
import { Alert, Field, Modal, Select, Textarea } from './ui';

// CR-PR 2026-11-21 CR-2: feedback form, next to the language toggle (public and signed-in users).
const MAX_FILES = 3;
const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';
const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return new Promise((resolve, reject) => {
    let s = document.querySelector(`script[src="${TURNSTILE_SRC}"]`);
    if (!s) {
      s = document.createElement('script');
      s.src = TURNSTILE_SRC;
      s.async = true;
      document.head.appendChild(s);
    }
    s.addEventListener('load', () => resolve(window.turnstile));
    s.addEventListener('error', reject);
  });
}

/** The group a signed-in parent or asatizah gets automatically (same rule as the server). */
export function roleGroup(user) {
  const roles = (user?.schools || []).map((s) => s.role).concat(user?.role || []);
  if (roles.includes('parent')) return 'parent';
  if (roles.includes('teacher')) return 'asatizah';
  return null;
}

export default function FeedbackButton({ dark = false }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`langtoggle feedbackbtn ${dark ? "langtoggle--dark" : ""}`.trim()}
        onClick={() => setOpen(true)}
        title={t('feedback.button')}
        aria-label={t('feedback.button')}
      >
        <Icon name="message" size={16} />
        <span className="feedbackbtn__label">{t('feedback.button')}</span>
      </button>
      {open && <FeedbackModal onClose={() => setOpen(false)} />}
    </>
  );
}

function FeedbackModal({ onClose }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const fixedGroup = user ? roleGroup(user) : null;
  const [type, setType] = useState('');
  const [group, setGroup] = useState(fixedGroup || (user ? '' : 'public'));
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [siteKey, setSiteKey] = useState(null);
  const [token, setToken] = useState('');
  const widgetRef = useRef(null);
  const widgetId = useRef(null);

  // Anonymous users solve a Cloudflare Turnstile captcha (when the site key is configured).
  useEffect(() => {
    if (user) return undefined;
    let cancelled = false;
    api.get('/public/feedback/config').then((cfg) => !cancelled && setSiteKey(cfg?.siteKey || null)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!siteKey || done) return undefined;
    let cancelled = false;
    loadTurnstile()
      .then((ts) => {
        if (cancelled || !widgetRef.current || widgetId.current !== null) return;
        widgetId.current = ts.render(widgetRef.current, {
          sitekey: siteKey,
          callback: (v) => setToken(v),
          'expired-callback': () => setToken(''),
          'error-callback': () => setToken(''),
        });
      })
      .catch(() => setError(t('feedback.captchaLoadFailed')));
    return () => {
      cancelled = true;
      if (widgetId.current !== null && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, done, t]);

  function pickFiles(e) {
    const list = Array.from(e.target.files || []);
    e.target.value = '';
    const next = [...files, ...list];
    if (next.length > MAX_FILES) return setError(t('feedback.tooManyFiles'));
    if (list.some((f) => f.size > MAX_BYTES)) return setError(t('feedback.fileTooLarge'));
    if (list.some((f) => !ACCEPT.split(',').includes(f.type))) return setError(t('feedback.fileType'));
    setError('');
    setFiles(next);
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!type || !group) return setError(t('feedback.required'));
    if (description.trim().length < 10) return setError(t('feedback.descriptionShort'));
    if (siteKey && !user && !token) return setError(t('feedback.captchaRequired'));
    const form = new FormData();
    form.append('type', type);
    form.append('group', group);
    form.append('description', description.trim());
    if (token) form.append('turnstileToken', token);
    files.forEach((f) => form.append('files', f));
    setBusy(true);
    try {
      const res = await api.upload('/public/feedback', form);
      setDone(res.reference);
    } catch (err) {
      setError(err.message);
      if (widgetId.current !== null && window.turnstile) window.turnstile.reset(widgetId.current);
      setToken('');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Modal
        open
        onClose={onClose}
        title={t('feedback.title')}
        footer={<button type="button" className="btn btn--primary" onClick={onClose}>{t('common.close')}</button>}
      >
        <Alert tone="success" title={t('feedback.thanks')}>{t('feedback.reference', { ref: done })}</Alert>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('feedback.title')}
      subtitle={t('feedback.subtitle')}
      persistent={busy}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
          <button type="submit" form="feedback-form" className="btn btn--primary" disabled={busy}>
            <Icon name="send" size={15} /> {busy ? t("common.submitting") : t('feedback.submit')}
          </button>
        </>
      }
    >
      <form id="feedback-form" className="formgrid" onSubmit={submit}>
        {error && <div className="formgrid__full"><Alert tone="danger">{error}</Alert></div>}
        <Field label={t('feedback.type')} required>
          <Select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">{t('feedback.choose')}</option>
            <option value="improvement">{t('feedback.types.improvement')}</option>
            <option value="complaint">{t('feedback.types.complaint')}</option>
          </Select>
        </Field>
        <Field label={t('feedback.group')} required hint={fixedGroup ? t('feedback.groupFromRole') : undefined}>
          <Select value={group} onChange={(e) => setGroup(e.target.value)} disabled={!!fixedGroup}>
            <option value="">{t('feedback.choose')}</option>
            <option value="parent">{t('feedback.groups.parent')}</option>
            <option value="asatizah">{t('feedback.groups.asatizah')}</option>
            <option value="public">{t('feedback.groups.public')}</option>
          </Select>
        </Field>
        <Field label={t("feedback.description")} required className="formgrid__full">
          <Textarea rows={5} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={t("feedback.documents")} hint={t("feedback.documentsHint")} className="formgrid__full">
          <span className="filefield">
            <input type="file" accept={ACCEPT} multiple onChange={pickFiles} disabled={files.length >= MAX_FILES} />
            <span className="btn btn--ghost btn--sm"><Icon name="upload" size={16} /> {t('common.upload')}</span>
          </span>
        </Field>
        {files.length > 0 && (
          <ul className="filelist">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`}>
                <Icon name="file" size={15} /> {f.name}
                <button type="button" className="btn btn--ghost btn--icon btn--sm" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={t('common.remove')}>
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {!user && siteKey && <div className="formgrid__full" ref={widgetRef} />}
      </form>
    </Modal>
  );
}
