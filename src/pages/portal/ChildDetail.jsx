import { useNavigate, useParams } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { useApi } from '../../hooks';
import Icon from '../../components/Icon';
import { placementLabel } from '../../components/StudentFields';
import {
  Card,
  ErrorState,
  KeyValue,
  Loading,
  PageHeader,
  StatusBadge,
} from '../../components/ui';

export default function ChildDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t, date } = useI18n();
  const { data, loading, error, reload } = useApi(`/portal/children/${id}`);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;

  const { student } = data;

  return (
    <>
      <PageHeader
        back={
          <button type="button" className="backlink" onClick={() => navigate('/app/portal')}>
            <Icon name="arrowLeft" size={15} /> {t('portal.title')}
          </button>
        }
        eyebrow={student.school_name}
        title={student.full_name}
        subtitle={[
          `${t('students.registeredOn')} ${date(student.registration_date || student.created_at)}`,
          student.class_name && `${t('students.class')}: ${student.class_name}`,
          student.placement && `${t('students.placement')}: ${placementLabel(t, student.placement)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={<StatusBadge status={student.status} />}
      />

      <div className="detailgrid">
        <div className="stack">
          <Card title={student.full_name}>
            <KeyValue
              items={[
                { label: t('common.school'), value: student.school_name || '—' },
                { label: t('students.class'), value: student.class_name || '—' },
                { label: t('students.placement'), value: student.placement ? placementLabel(t, student.placement) : '—' },
                { label: t('students.registeredOn'), value: date(student.registration_date || student.created_at) },
                { label: t('common.status'), value: <StatusBadge status={student.status} /> },
              ]}
            />
          </Card>
        </div>

        <div className="stack">
          <Card title={t('portal.contactTitle')}>
            <p className="muted">{t('portal.contactSchool')}</p>
          </Card>
        </div>
      </div>
    </>
  );
}
