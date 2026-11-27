import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getPatientRecords } from '../lib/api';
import { isPatientAuthenticated } from '../lib/auth';

const dateLabel = (iso, withTime = true) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });

const SEVERITY = {
  mild: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  moderate: 'bg-amber-50 text-amber-800 border-amber-200',
  severe: 'bg-rose-50 text-rose-800 border-rose-200',
};

const APPOINTMENT_STATUS = {
  booked: 'Booked',
  completed: 'Completed',
  cancelled: 'Cancelled',
  no_show: 'Missed',
};

const Section = ({ icon, title, empty, items, render }) => (
  <section className="bg-white rounded-xl card-shadow overflow-hidden" aria-labelledby={`rec-${icon}`}>
    <div className="px-5 py-4 border-b border-outline-variant/20 flex items-center gap-2">
      <span className="material-symbols-outlined text-primary" aria-hidden>{icon}</span>
      <h2 id={`rec-${icon}`} className="font-label-sm text-on-surface-variant text-xs uppercase tracking-widest">{title}</h2>
    </div>
    {items.length ? (
      <ul className="divide-y divide-surface-container">{items.map(render)}</ul>
    ) : (
      <p className="px-5 py-5 text-sm text-on-surface-variant">{empty}</p>
    )}
  </section>
);

/** My records: what she has reported and done on 9Care, newest first. */
const PatientRecords = () => {
  const navigate = useNavigate();
  const [records, setRecords] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isPatientAuthenticated()) {
      navigate('/register?mode=login', { replace: true });
      return;
    }
    getPatientRecords()
      .then(({ data }) => setRecords(data))
      .catch(() => setFailed(true));
  }, [navigate]);

  const checks = records
    ? [
        ...(records.health_profile_submitted_at ? [{ id: 'profile', label: 'Health profile submitted', at: records.health_profile_submitted_at }] : []),
        ...records.health_checks.map((c) => ({ id: c.id, label: 'Health check completed', at: c.created_at })),
      ].sort((a, b) => new Date(b.at) - new Date(a.at))
    : [];

  return (
    <div className="min-h-screen bg-surface-container-low pb-16">
      <header className="bg-primary text-on-primary sticky top-0 z-40 px-4 py-3 flex items-center gap-3 shadow-sm">
        <button type="button" onClick={() => navigate('/dashboard')} aria-label="Back" className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/10">
          <span className="material-symbols-outlined">arrow_back</span>
        </button>
        <h1 className="font-headline-md text-lg">My records</h1>
      </header>

      <main className="max-w-[640px] mx-auto px-4 py-6 space-y-5">
        {failed ? (
          <p className="text-center text-on-surface-variant py-10">Could not load your records. Please try again.</p>
        ) : !records ? (
          <p className="text-center text-on-surface-variant py-10">Loading…</p>
        ) : (
          <>
            <Section
              icon="sick"
              title="Symptoms reported"
              empty="You haven't reported any symptoms."
              items={records.symptoms}
              render={(s) => (
                <li key={s.id} className="px-5 py-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-semibold text-on-surface">{s.name}</p>
                    <span className={`text-[11px] font-semibold capitalize px-2 py-0.5 rounded-full border ${SEVERITY[s.severity] || 'bg-surface-container text-on-surface-variant border-outline-variant'}`}>
                      {s.severity}
                    </span>
                  </div>
                  {s.notes && <p className="text-sm text-on-surface-variant mt-1">{s.notes}</p>}
                  <p className="text-xs text-outline mt-1">{dateLabel(s.reported_at)}</p>
                </li>
              )}
            />
            <Section
              icon="calendar_month"
              title="Appointments"
              empty="You have no appointments yet."
              items={records.appointments}
              render={(a) => (
                <li key={a.id} className="px-5 py-4 flex items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-on-surface">{dateLabel(a.slot_start)}</p>
                    {a.doctor_name && <p className="text-sm text-on-surface-variant">{/^dr\.?\s/i.test(a.doctor_name) ? a.doctor_name : `Dr ${a.doctor_name}`}</p>}
                  </div>
                  <span className="text-xs font-semibold text-on-surface-variant">{APPOINTMENT_STATUS[a.status] || a.status}</span>
                </li>
              )}
            />
            <Section
              icon="health_and_safety"
              title="Health checks"
              empty="No health checks yet."
              items={checks}
              render={(c) => (
                <li key={c.id} className="px-5 py-4">
                  <p className="font-semibold text-on-surface">{c.label}</p>
                  <p className="text-xs text-outline mt-1">{dateLabel(c.at)}</p>
                </li>
              )}
            />
          </>
        )}
      </main>
    </div>
  );
};

export default PatientRecords;
