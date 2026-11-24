import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import { api, openFile } from '../api';
import { useApi, useDebounced, buildQuery, formatBytes } from '../hooks';
import Icon from '../components/Icon';
import {
  Alert,
  Badge,
  Card,
  ConfirmDialog,
  DataTable,
  ErrorState,
  Field,
  KeyValue,
  Modal,
  PageHeader,
  Pagination,
  SearchBox,
  Select,
  StatCard,
  Textarea,
  useToast,
} from '../components/ui';

// CR-PR 2026-11-21 CR-2: Super Admin feedback dashboard.
const STATUS_TONE = { active: 'amber', resolved: 'green', kiv: 'slate' };
const TYPE_TONE = { improvement: 'teal', complaint: "rose" };

export default function Feedback() {
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [group, setGroup] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const query = useMemo(() => buildQuery({ status, type, group, q, page, pageSize: 25 }), [status, type, group, q, page]);
  const { data, loading, error, reload } = useApi(`/feedback${query}`);
  const s = data?.summary || { total: 0, status: {}, type: {}, group: {} };

  function filter(setter) {
    return (e) => {
      setter(e.target.value);
      setPage(1);
    };
  }

  return (
    <>
      <PageHeader
        title={t('feedback.adminTitle')}
        subtitle={t('feedback.adminSubtitle')}
        actions={
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => reload()}>
            <Icon name="refresh" size={15} /> {t('common.refresh')}
          </button>
        }
      />

      <div className="statgrid statgrid--4">
        <StatCard label={t('feedback.total')} value={s.total} icon="message" />
        <StatCard label={t('feedback.statuses.active')} value={s.status.active || 0} icon="alert" tone="amber" />
        <StatCard label={t('feedback.statuses.resolved')} value={s.status.resolved || 0} icon="checkCircle" tone="green" />
        <StatCard label={t('feedback.statuses.kiv')} value={s.status.kiv || 0} icon="clock" tone="slate" />
      </div>
      <div className="statgrid statgrid--5">
        <StatCard label={t('feedback.types.improvement')} value={s.type.improvement || 0} icon="edit" />
        <StatCard label={t('feedback.types.complaint')} value={s.type.complaint || 0} icon="alert" tone="rose" />
        <StatCard label={t('feedback.groups.parent')} value={s.group.parent || 0} icon="parent" />
        <StatCard label={t('feedback.groups.asatizah')} value={s.group.asatizah || 0} icon="teacher" />
        <StatCard label={t('feedback.groups.public')} value={s.group.public || 0} icon="users" />
      </div>

      <Card padded={false}>
        <div className="toolbar toolbar--wrap">
          <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={t('feedback.searchPlaceholder')} />
          <div className="toolbar__filters">
            <Field label={t('common.status')}>
              <Select value={status} onChange={filter(setStatus)}>
                <option value="">{t('common.all')}</option>
                {['active', 'resolved', 'kiv'].map((k) => <option key={k} value={k}>{t(`feedback.statuses.${k}`)}</option>)}
              </Select>
            </Field>
            <Field label={t('feedback.type')}>
              <Select value={type} onChange={filter(setType)}>
                <option value="">{t('common.all')}</option>
                {['improvement', 'complaint'].map((k) => <option key={k} value={k}>{t(`feedback.types.${k}`)}</option>)}
              </Select>
            </Field>
            <Field label={t('feedback.group')}>
              <Select value={group} onChange={filter(setGroup)}>
                <option value="">{t('common.all')}</option>
                {['parent', 'asatizah', 'public'].map((k) => <option key={k} value={k}>{t(`feedback.groups.${k}`)}</option>)}
              </Select>
            </Field>
          </div>
        </div>
        {error ? (
          <div className="pad"><ErrorState error={error} onRetry={reload} /></div>
        ) : (
          <>
            <DataTable
              rows={data?.feedback || []}
              loading={loading}
              empty={t('feedback.none')}
              onRowClick={(row) => setSelected(row.id)}
              columns={[
                { key: 'reference', label: t('feedback.referenceNo'), render: (r) => <span className="mono cell-strong">{r.reference}</span> },
                { key: 'created_at', label: t('feedback.date'), render: (r) => <DateCell value={r.created_at} /> },
                { key: 'type', label: t('feedback.type'), render: (r) => <Badge tone={TYPE_TONE[r.type]}>{t(`feedback.types.${r.type}`)}</Badge> },
                { key: 'feedback_group', label: t('feedback.group'), render: (r) => t(`feedback.groups.${r.feedback_group}`) },
                {
                  key: 'description',
                  label: t('feedback.description'),
                  render: (r) => (
                    <span className="stack-cell">
                      <span>{r.description.length > 90 ? `${r.description.slice(0, 90)}…` : r.description}</span>
                      {r.document_count > 0 && <small><Icon name="file" size={12} /> {r.document_count}</small>}
                    </span>
                  ),
                },
                { key: 'status', label: t('common.status'), render: (r) => <Badge tone={STATUS_TONE[r.status]} dot>{t(`feedback.statuses.${r.status}`)}</Badge> },
                { key: 'go', label: '', align: 'right', render: () => <span className="rowaction"><Icon name="chevronRight" size={17} /></span> },
              ]}
            />
            <Pagination page={data?.page || 1} pageCount={data?.pages || 1} total={data?.total || 0} pageSize={data?.pageSize || 25} onPage={setPage} />
          </>
        )}
      </Card>

      {selected && (
        <FeedbackDetail
          id={selected}
          onClose={() => setSelected(null)}
          onChanged={() => reload()}
        />
      )}
    </>
  );
}

function DateCell({ value }) {
  const { dateTime } = useI18n();
  return <span className="smalltext">{dateTime(value)}</span>;
}

function FeedbackDetail({ id, onClose, onChanged }) {
  const { t, dateTime } = useI18n();
  const { push } = useToast();
  const { data, loading, error } = useApi(`/feedback/${id}`);
  const [status, setStatus] = useState('');
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const f = data?.feedback;

  useEffect(() => {
    if (f) {
      setStatus(f.status);
      setRemark(f.remark || '');
    }
  }, [f]);

  async function save() {
    setBusy(true);
    setSaveError('');
    try {
      await api.patch(`/feedback/${id}`, { status, remark });
      push(t('feedback.saved'), 'success');
      onChanged();
      onClose();
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api.del(`/feedback/${id}`);
      push(t('feedback.deleted'), 'success');
      onChanged();
      onClose();
    } catch (err) {
      setSaveError(err.message);
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal
        open
        size="lg"
        onClose={onClose}
        title={f ? f.reference : t('feedback.adminTitle')}
        footer={
          f && (
            <>
              <button type="button" className="btn btn--danger btn--ghost" onClick={() => setConfirmDelete(true)} disabled={busy}>
                {t('common.delete')}
              </button>
              <span className="feedback__spacer" />
              <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
              <button type="button" className="btn btn--primary" onClick={save} disabled={busy}>{t('common.save')}</button>
            </>
          )
        }
      >
        {error && <ErrorState error={error} />}
        {loading && !f && <p className="muted">{t('common.loading')}</p>}
        {f && (
          <>
            {saveError && <Alert tone="danger">{saveError}</Alert>}
            <KeyValue
              items={[
                { label: t('feedback.date'), value: dateTime(f.created_at) },
                { label: t('feedback.type'), value: t(`feedback.types.${f.type}`) },
                { label: t('feedback.group'), value: t(`feedback.groups.${f.feedback_group}`) },
                { label: t('feedback.submittedBy'), value: f.submitter_name ? `${f.submitter_name}${f.submitter_email ? ` (${f.submitter_email})` : ''}` : t('feedback.anonymous') },
                ...(f.updated_at ? [{ label: t('feedback.lastUpdated'), value: `${dateTime(f.updated_at)} · ${f.updated_by || ''}` }] : []),
              ]}
            />
            <h4 className="feedback__section">{t('feedback.description')}</h4>
            <p className="detailtext">{f.description}</p>
            <h4 className="feedback__section">{t('feedback.documents')}</h4>
            {data.documents.length ? (
              <ul className="filelist">
                {data.documents.map((d) => (
                  <li key={d.id}>
                    <Icon name="file" size={15} />
                    <button type="button" className="linkbtn" onClick={() => openFile(`/documents/${d.id}`)}>{d.filename}</button>
                    <small className="muted">{formatBytes(d.size)}</small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{t('common.none')}</p>
            )}
            <div className="formgrid">
              <Field label={t('common.status')} required>
                <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                  {['active', 'resolved', 'kiv'].map((k) => <option key={k} value={k}>{t(`feedback.statuses.${k}`)}</option>)}
                </Select>
              </Field>
              <Field label={t('feedback.remark')} className="formgrid__full">
                <Textarea rows={3} maxLength={2000} value={remark} onChange={(e) => setRemark(e.target.value)} />
              </Field>
            </div>
          </>
        )}
      </Modal>
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={remove}
        title={t('feedback.deleteTitle')}
        message={t('feedback.deleteConfirm', { ref: f?.reference || '' })}
        confirmLabel={t('common.delete')}
        busy={busy}
      />
    </>
  );
}
