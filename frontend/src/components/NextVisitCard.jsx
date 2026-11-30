import { useMemo, useState } from 'react';
import { bookNextVisit } from '../lib/api';

const PRESETS = [
  { id: '1w', label: '1 week', weeks: 1 },
  { id: '2w', label: '2 weeks', weeks: 2 },
  { id: '4w', label: '4 weeks', weeks: 4 },
  { id: 'other', label: 'Other (type weeks or days)' },
];

const LAGOS = 'Africa/Lagos';
const dateLabel = (d) =>
  d.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: LAGOS });

/** Same calculation as the server: today in Lagos + the interval, at the chosen Lagos time. */
function previewDate({ weeks, days, time }) {
  const add = weeks != null ? weeks * 7 : days;
  if (!add || add < 1) return null;
  const now = new Date(Date.now() + 3600 * 1000); // Lagos is UTC+1
  const [h, m] = time.split(':').map(Number);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + add, h - 1, m));
}

/**
 * Book next visit (doctor): 1, 2 or 4 weeks, or a typed number of weeks or days.
 * Moves her upcoming visit if she has one; she sees it on her home screen and can reschedule.
 */
const NextVisitCard = ({ patientId, bookings, onBooked }) => {
  // Her next booked visit, if any (moved rather than duplicated when the doctor books again)
  const [now] = useState(Date.now);
  const upcoming = useMemo(
    () =>
      (bookings || [])
        .filter((a) => a.status === 'booked' && Date.parse(a.slot_start) > now)
        .sort((a, b) => Date.parse(a.slot_start) - Date.parse(b.slot_start))[0],
    [bookings, now]
  );
  const [preset, setPreset] = useState('2w');
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState('weeks');
  const [time, setTime] = useState('09:00');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  // Collapsed like the other sections on the patient page; tap the header to open
  const [open, setOpen] = useState(false);

  const interval = useMemo(() => {
    const p = PRESETS.find((x) => x.id === preset);
    if (p?.weeks) return { weeks: p.weeks };
    const n = Number(amount);
    if (!Number.isInteger(n) || n < 1) return null;
    if (unit === 'weeks' ? n > 20 : n > 140) return null;
    return unit === 'weeks' ? { weeks: n } : { days: n };
  }, [preset, amount, unit]);

  const date = interval ? previewDate({ ...interval, time }) : null;

  const book = async () => {
    if (!interval) return;
    setBusy(true);
    setMsg(null);
    try {
      const { data } = await bookNextVisit(patientId, { ...interval, time });
      setMsg({ ok: true, text: `${data.moved ? 'Next visit moved to' : 'Next visit booked for'} ${dateLabel(new Date(data.appointment.slot_start))}. She has been sent an SMS.` });
      onBooked?.(data.appointment);
    } catch (err) {
      setMsg({ ok: false, text: err.response?.data?.issues?.[0]?.message || err.response?.data?.error || 'Could not book the visit. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bg-white border border-outline-variant/40 rounded-xl overflow-hidden shadow-sm" aria-labelledby="next-visit-title">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between p-4 text-left hover:bg-surface-container-low transition-colors"
      >
        <span id="next-visit-title" className="font-label-sm text-on-surface font-semibold text-sm flex items-center gap-2">
          Book next visit
          {upcoming && (
            <span className="font-label-sm text-[10px] px-2 py-0.5 rounded-full bg-primary/10 text-primary">
              {new Date(upcoming.slot_start).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: LAGOS })}
            </span>
          )}
        </span>
        <span className={`material-symbols-outlined text-on-surface-variant transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden>
          expand_more
        </span>
      </button>
      {open && (
      <div className="px-4 pb-4 pt-3 border-t border-outline-variant/25 space-y-3">
      {upcoming && (
        <p className="text-sm text-on-surface-variant">
          Upcoming visit: <span className="font-semibold text-on-surface">{dateLabel(new Date(upcoming.slot_start))}</span>. Booking again moves it.
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
        <label className="block">
          <span className="text-xs font-semibold text-on-surface-variant">Next visit in</span>
          <select value={preset} onChange={(e) => setPreset(e.target.value)} className="mt-1 w-full px-3 py-2.5 rounded-lg border border-outline-variant bg-white text-sm">
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-on-surface-variant">Time</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value || '09:00')} className="mt-1 w-full px-3 py-2 rounded-lg border border-outline-variant text-sm" />
        </label>
      </div>
      {preset === 'other' && (
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="text-xs font-semibold text-on-surface-variant">Number</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={unit === 'weeks' ? 20 : 140}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g. 3"
              className="mt-1 w-full px-3 py-2 rounded-lg border border-outline-variant text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-on-surface-variant">Weeks or days</span>
            <select value={unit} onChange={(e) => setUnit(e.target.value)} className="mt-1 w-full px-3 py-2.5 rounded-lg border border-outline-variant bg-white text-sm">
              <option value="weeks">Weeks</option>
              <option value="days">Days</option>
            </select>
          </label>
        </div>
      )}
      <p className="text-sm text-on-surface">
        {date ? (
          <>
            Date: <span className="font-semibold">{dateLabel(date)}</span>
          </>
        ) : (
          <span className="text-on-surface-variant">Enter 1 to 20 weeks or 1 to 140 days.</span>
        )}
      </p>
      {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>{msg.text}</p>}
      <button
        type="button"
        onClick={book}
        disabled={busy || !interval}
        className="w-full py-3 rounded-lg bg-primary text-white text-sm font-semibold disabled:opacity-50"
      >
        {busy ? 'Booking…' : upcoming ? 'Move next visit' : 'Book next visit'}
      </button>
      </div>
      )}
    </section>
  );
};

export default NextVisitCard;
