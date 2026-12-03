import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { closeDoctorChat, doctorApi, getDoctorChat, getDoctorChats, replyDoctorChat } from '../lib/api';
import NotificationPrompt from './NotificationPrompt';

const LIST_POLL_MS = 15000;
const CHAT_POLL_MS = 5000;

const timeLabel = (iso) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

const errorText = (err, fallback) => err?.response?.data?.issues?.[0]?.message || err?.response?.data?.error || fallback;

function usePolling(fn, ms, deps) {
  useEffect(() => {
    const tick = () => document.visibilityState === 'visible' && fn();
    tick();
    const t = setInterval(tick, ms);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

const ChatCard = ({ chat, active, onOpen }) => (
  <button
    type="button"
    onClick={() => onOpen(chat.id)}
    className={`w-full text-left p-4 rounded-xl border transition-colors ${
      active ? 'border-primary bg-primary/5' : 'border-amber-100 bg-white hover:border-primary/40'
    }`}
  >
    <div className="flex items-center justify-between gap-2">
      <p className="font-semibold text-on-surface truncate">{chat.patient.name}</p>
      <span className="flex items-center gap-1.5 shrink-0">
        {chat.unread && <span className="w-2.5 h-2.5 rounded-full bg-secondary" aria-label="New message" />}
        <span className="text-[11px] text-outline">{timeLabel(chat.last_message_at)}</span>
      </span>
    </div>
    <p className="text-sm text-on-surface-variant line-clamp-2 mt-0.5">{chat.preview}</p>
  </button>
);

const ChatDetail = ({ id, onChanged, onGone }) => {
  const [chat, setChat] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const bottomRef = useRef(null);
  const count = chat?.messages.length ?? 0;

  const load = useCallback(
    () =>
      getDoctorChat(id)
        .then(({ data }) => setChat(data.conversation))
        .catch((err) => {
          if ([403, 404].includes(err.response?.status)) onGone(errorText(err, 'This chat is no longer available.'));
        }),
    [id] // eslint-disable-line react-hooks/exhaustive-deps
  );
  usePolling(load, CHAT_POLL_MS, [load]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [count]);

  const send = async (e) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await replyDoctorChat(id, body);
      setText('');
      setChat((c) => ({ ...c, assigned_to_me: true, messages: [...c.messages, data.message] }));
      onChanged();
    } catch (err) {
      if (err.response?.status === 409 || err.response?.status === 404) onGone(errorText(err, 'Another doctor has already replied to this patient.'));
      else setError(errorText(err, 'Could not send. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    setBusy(true);
    try {
      await closeDoctorChat(id);
      onChanged();
      onGone('Conversation closed. The patient can still read it.');
    } catch (err) {
      setError(errorText(err, 'Could not close the conversation.'));
    } finally {
      setBusy(false);
      setConfirmClose(false);
    }
  };

  if (!chat) return <div className="bg-white rounded-xl p-8 text-center text-on-surface-variant">Loading chat…</div>;

  return (
    <div className="bg-white rounded-xl custom-shadow border border-amber-50 flex flex-col min-h-[70vh]">
      <div className="px-5 py-4 border-b border-amber-100 flex items-center justify-between gap-3">
        <div>
          <p className="font-headline-md text-lg text-amber-900">{chat.patient.name}</p>
          <p className="text-xs text-on-surface-variant">
            {chat.assigned_to_me ? 'Your patient for this conversation' : 'Waiting for a doctor. Replying assigns this chat to you.'}
          </p>
        </div>
        {chat.assigned_to_me &&
          (confirmClose ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-on-surface-variant hidden sm:inline">Resolved?</span>
              <button type="button" onClick={() => setConfirmClose(false)} className="px-3 py-1.5 rounded-lg border text-sm">Cancel</button>
              <button type="button" onClick={close} disabled={busy} className="px-3 py-1.5 rounded-lg bg-amber-900 text-white text-sm font-semibold">Close it</button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmClose(true)} className="px-3 py-1.5 rounded-lg border border-amber-200 text-sm font-semibold text-amber-900 hover:bg-amber-50 shrink-0">
              Close conversation
            </button>
          ))}
      </div>

      {/* Her health profile, summarised before replying */}
      <section className="mx-5 mt-4 rounded-xl bg-amber-50/70 border border-amber-100 p-4 space-y-3" aria-label="Patient summary">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-amber-800 flex items-center gap-1.5">
          <span className="material-symbols-outlined text-base" aria-hidden>clinical_notes</span>
          Patient summary
        </p>
        <p className="text-sm text-on-surface leading-relaxed">{chat.summary || 'Writing the AI summary…'}</p>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
          {chat.facts.map((f) => (
            <div key={f.label} className="flex gap-2">
              <dt className="text-on-surface-variant shrink-0">{f.label}:</dt>
              <dd className="text-on-surface font-medium">{f.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <ol className="flex-1 px-5 py-4 space-y-3 overflow-y-auto max-h-[55vh]">
        {chat.messages.map((m) =>
          m.sender === 'system' ? (
            <li key={m.id} className="text-center">
              <span className="inline-block text-xs text-on-surface-variant bg-surface-container rounded-lg px-3 py-1.5">Patient was told: {m.body}</span>
            </li>
          ) : (
            <li key={m.id} className={`flex ${m.sender === 'doctor' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[80%] rounded-2xl px-4 py-2.5 whitespace-pre-wrap break-words ${
                  m.sender === 'doctor' ? 'bg-amber-900 text-white rounded-br-md' : 'bg-surface-container-low text-on-surface rounded-bl-md'
                }`}
              >
                <p className="text-[15px] leading-relaxed">{m.body}</p>
                <p className={`text-[10px] mt-1 text-right ${m.sender === 'doctor' ? 'text-white/70' : 'text-outline'}`}>{timeLabel(m.created_at)}</p>
              </div>
            </li>
          )
        )}
        <li ref={bottomRef} aria-hidden />
      </ol>

      <form onSubmit={send} className="border-t border-amber-100 p-4 space-y-2">
        {error && <p className="text-sm text-rose-700">{error}</p>}
        <div className="flex items-end gap-2">
          <label htmlFor="doctor-reply" className="sr-only">Reply</label>
          <textarea
            id="doctor-reply"
            rows={2}
            value={text}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
            placeholder={chat.assigned_to_me ? 'Write a reply' : 'Write a reply (this assigns the chat to you)'}
            className="flex-1 resize-none rounded-xl border border-amber-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
          <button type="submit" disabled={busy || !text.trim()} className="px-4 py-2.5 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-40">
            Send
          </button>
        </div>
      </form>
    </div>
  );
};

/** Patient chats: messages waiting for any doctor, and this doctor's open conversations. */
const DoctorChats = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get('chat');
  const [lists, setLists] = useState(null);
  const [notice, setNotice] = useState('');

  const loadList = useCallback(() => getDoctorChats().then(({ data }) => setLists(data)).catch(() => setLists((l) => l || { waiting: [], mine: [] })), []);
  usePolling(loadList, LIST_POLL_MS, [loadList]);

  const open = (id) => {
    setNotice('');
    setSearchParams(id ? { tab: 'chats', chat: id } : { tab: 'chats' }, { replace: true });
  };

  const gone = (message) => {
    setNotice(message);
    open(null);
    loadList();
  };

  const section = (title, hint, items, empty) => (
    <section className="space-y-2">
      <div>
        <h3 className="font-label-sm text-on-surface-variant uppercase tracking-widest text-xs">{title} ({items.length})</h3>
        <p className="text-xs text-on-surface-variant/70">{hint}</p>
      </div>
      {items.length ? items.map((c) => <ChatCard key={c.id} chat={c} active={c.id === openId} onOpen={open} />) : <p className="text-sm text-on-surface-variant py-2">{empty}</p>}
    </section>
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-headline-lg text-amber-900 text-2xl">Patient chats</h2>
        <p className="font-body-md text-on-surface-variant/70 mt-1">The first doctor to reply takes the chat. Close it once the patient&apos;s request is resolved.</p>
      </div>
      <NotificationPrompt
        who="doctor"
        api={doctorApi}
        title="Get a notification when a patient sends a message"
        text="New patient chats and messages in your chats will pop up on this phone or computer, even when 9Care is closed."
      />
      {notice && <p className="rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-3">{notice}</p>}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(260px,340px)_1fr] gap-6 items-start">
        <div className={`space-y-6 ${openId ? 'hidden lg:block' : ''}`}>
          {!lists ? (
            <p className="text-sm text-on-surface-variant">Loading…</p>
          ) : (
            <>
              {section('Waiting for a doctor', 'Sent to every doctor', lists.waiting, 'No one is waiting.')}
              {section('My chats', 'Patients you are talking to', lists.mine, 'No open chats.')}
            </>
          )}
        </div>
        <div className={openId ? '' : 'hidden lg:block'}>
          {openId ? (
            <div className="space-y-3">
              <button type="button" onClick={() => open(null)} className="lg:hidden text-sm font-semibold text-primary flex items-center gap-1">
                <span className="material-symbols-outlined text-base">arrow_back</span>
                All chats
              </button>
              <ChatDetail key={openId} id={openId} onChanged={loadList} onGone={gone} />
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-amber-50 p-10 text-center text-on-surface-variant">Choose a chat to read and reply.</div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DoctorChats;
