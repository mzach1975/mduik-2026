import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { useI18n } from '../../i18n';
import { useApi } from '../../hooks';
import Icon from '../../components/Icon';
import {
  Badge,
  Card,
  ErrorState,
  Field,
  Input,
  KeyValue,
  Loading,
  Modal,
  PageHeader,
  Select,
  StatusBadge,
  Textarea,
  useToast,
} from '../../components/ui';
import { placementLabel, useClasses, StudentClassFields, studentFieldsComplete } from '../../components/StudentFields';

export default function StudentDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { t, date } = useI18n();
  const { push } = useToast();
  const { data, loading, error, reload } = useApi(`/students/${id}`);
  const [modal, setModal] = useState(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.isSuper || user?.role === 'school_admin';

  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;

  const { student, parents = [] } = data;

  async function act(fn, message) {
    setBusy(true);
    try {
      await fn();
      push(message);
      setModal(null);
      await reload(true);
    } catch (err) {
      push(err.message, 'danger');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        back={
          <button type="button" className="backlink" onClick={() => navigate('/app/students')}>
            <Icon name="arrowLeft" size={15} /> {t('students.title')}
          </button>
        }
        eyebrow={student.ic_masked || undefined}
        title={student.full_name}
        subtitle={`${t('students.registeredOn')} ${date(student.registration_date || student.created_at)}`}
        actions={
          <>
            <StatusBadge status={student.status} />
            {isAdmin && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setModal('edit')}>
                <Icon name="edit" size={15} /> {t('common.edit')}
              </button>
            )}
          </>
        }
      />

      <div className="detailgrid">
        <div className="stack">
          <Card title={t('students.personalInfo')}>
            <KeyValue
              items={[
                { label: t('students.name'), value: student.full_name },
                { label: t('common.ic'), value: student.ic_masked || '—' },
                { label: t('students.dob'), value: student.dob ? date(student.dob) : '—' },
                { label: t('students.gender'), value: student.gender ? t(student.gender === 'male' ? 'apply.male' : 'apply.female') : '—' },
                { label: t('common.address'), value: student.address || '—' },
                { label: t('students.registrationDate'), value: student.registration_date ? date(student.registration_date) : '—' },
                { label: t('students.class'), value: student.class_name || '—' },
                { label: t('students.placement'), value: placementLabel(t, student.placement) },
              ]}
            />
          </Card>

          <Card title={t('students.parents')} subtitle={t('students.parentsReadOnly')}>
            {!parents.length ? (
              <p className="muted">{t('common.noData')}</p>
            ) : (
              <div className="parentrows">
                {parents.map((p) => (
                  <div className="parentrow" key={p.id}>
                    <span className="avatar avatar--sky">{p.full_name.split(' ').map((x) => x[0]).slice(0, 2).join('')}</span>
                    <div className="parentrow__text">
                      <strong>{p.full_name}</strong>
                      <small>{p.ic_masked || '—'} · {p.email || '—'} · {p.phone || '—'}</small>
                    </div>
                    <Badge tone="sand">{t(`students.${p.relationship === 'mother' ? 'mother' : p.relationship === 'father' ? 'father' : 'guardian'}`)}</Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="stack">
          <Card title={t('students.history')}>
            <div className="historyline">
              <span><Icon name="calendar" size={15} /> {t('students.registeredOn')}</span>
              <strong>{date(student.created_at)}</strong>
            </div>
            {student.application_id && (
              <button type="button" className="cardlink" onClick={() => navigate(`/app/applications/${student.application_id}`)}>
                {t('applications.viewApplication')} <Icon name="arrowRight" size={14} />
              </button>
            )}
          </Card>
        </div>
      </div>

      <EditModal open={modal === 'edit'} onClose={() => setModal(null)} busy={busy} student={student} onSubmit={(payload) => act(() => api.patch(`/students/${id}`, payload), t('students.updated'))} />
    </>
  );
}

function EditModal({ open, onClose, onSubmit, busy, student }) {
  const { t } = useI18n();
  const initial = () => ({
    full_name: student.full_name || '',
    ic: '',
    dob: student.dob || '',
    gender: student.gender || '',
    address: student.address || '',
    status: student.status || 'active',
    registrationDate: student.registration_date || '',
    classId: student.class_id || '',
    placement: student.placement || '',
  });
  const [form, setForm] = useState(initial);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const { active: classes } = useClasses(open);
  // An inactive class stays selectable on the student who already has it.
  const currentClass = student.class_id ? { id: student.class_id, name: student.class_name || '—' } : null;

  useEffect(() => {
    if (open) setForm(initial());
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('students.edit')}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>{t('common.cancel')}</button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || !studentFieldsComplete(form)}
            onClick={() => onSubmit({ ...form, ic: form.ic || undefined })}
          >
            {busy && <span className="spinner spinner--light" />} {t('students.saveStudent')}
          </button>
        </>
      }
    >
      <div className="formgrid">
        <Field label={t('students.name')} className="formgrid__full">
          <Input value={form.full_name} onChange={(e) => set('full_name', e.target.value)} />
        </Field>
        <Field label={t('common.ic')} hint={t('students.icHint')}>
          <Input value={form.ic} onChange={(e) => set('ic', e.target.value)} placeholder={student.ic_masked || ''} />
        </Field>
        <Field label={t('students.dob')}>
          <Input type="date" value={form.dob} onChange={(e) => set('dob', e.target.value)} />
        </Field>
        <Field label={t('students.gender')}>
          <Select value={form.gender} onChange={(e) => set('gender', e.target.value)}>
            <option value="">{t('common.select')}</option>
            <option value="male">{t('apply.male')}</option>
            <option value="female">{t('apply.female')}</option>
          </Select>
        </Field>
        <Field label={t('common.address')} className="formgrid__full">
          <Textarea rows={2} value={form.address} onChange={(e) => set('address', e.target.value)} />
        </Field>
        <Field label={t('common.status')}>
          <Select value={form.status} onChange={(e) => set('status', e.target.value)}>
            <option value="active">{t('common.active')}</option>
            <option value="withdrawn">{t('students.withdrawn')}</option>
            <option value="graduated">{t('students.graduated')}</option>
            <option value="applicant">{t('students.applicantStatus')}</option>
          </Select>
        </Field>
        <StudentClassFields form={form} set={set} classes={classes} currentClass={currentClass} />
      </div>
    </Modal>
  );
}
