import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { getChat, getChats, patientApi, sendChatMessage, startChat } from '../lib/api';
import NotificationPrompt from '../components/NotificationPrompt';
import { isPatientAuthenticated, rememberAfterLogin } from '../lib/auth';
import { useAiConsent } from '../lib/aiConsent';
import ConsentNotice from '../components/ConsentNotice';
import WhatsAppIcon from '../components/WhatsAppIcon';
import { supportWhatsappHref } from '../lib/whatsapp';

const POLL_MS = 5000;

const timeLabel = (iso) => {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

const errorText = (err, fallback) => {
  const d = err?.response?.data;
  return d?.issues?.[0]?.message || d?.error || fallback;
};

/** Runs fn now and every few seconds while the page is visible. */
function usePolling(fn, ms, deps) {
  useEffect(() => {
    let stopped = false;
    const tick = () => {
      if (!stopped && document.visibilityState === 'visible') fn();
    };
    tick();
    const t = setInterval(tick, ms);
    document.addEventListener('visibilitychange', tick);
    return () => {
      stopped = true;
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

const Composer = ({ placeholder, onSend, initial = '', busy }) => {
  const [text, setText] = useState(initial);
  const submit = async (e) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    if (await onSend(body)) setText('');
  };
  return (
    <form onSubmit={submit} className="flex items-end gap-2">
      <label className="sr-only" htmlFor="chat-message">{placeholder}</label>
      <textarea
        id="chat-message"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) submit(e);
        }}
        rows={2}
        maxLength={4000}
        placeholder={placeholder}
        className="flex-1 resize-none rounded-2xl border border-outline-variant bg-white px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-primary/30"
      />
      <button
        type="submit"
        disabled={busy || !text.trim()}
        aria-label="Send"
        className="w-12 h-12 shrink-0 rounded-full bg-primary text-white flex items-center justify-center disabled:opacity-40"
      >
        <span className="material-symbols-outlined">{busy ? 'progress_activity' : 'send'}</span>
      </button>
    </form>
  );
};

const Shell = ({ title, subtitle, onBack, children, footer }) => (
  <div className="min-h-[100dvh] flex flex-col bg-surface-container-low">
    <header className="bg-primary text-on-primary sticky top-0 z-40 px-4 py-3 flex items-center gap-3 shadow-sm">
      <button type="button" onClick={onBack} aria-label="Back" className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/10">
        <span className="material-symbols-outlined">arrow_back</span>
      </button>
      <div className="min-w-0">
        <h1 className="font-headline-md text-lg leading-tight truncate">{title}</h1>
        {subtitle && <p className="text-xs text-white/80 truncate">{subtitle}</p>}
      </div>
    </header>
    <main className="flex-1 w-full max-w-[640px] mx-auto px-4 py-4">{children}</main>
    {footer && (
      <div className="sticky bottom-0 bg-surface-container-low/95 backdrop-blur border-t border-outline-variant/30">
        <div className="max-w-[640px] mx-auto px-4 py-3 space-y-2">{footer}</div>
      </div>
    )}
  </div>
);

const EmergencyNote = () => (
  <p className="text-[11px] text-on-surface-variant text-center">In an emergency, don&apos;t wait for a reply. Go to the nearest hospital.</p>
);

/** The clinic's WhatsApp, for mothers who prefer it to chatting here */
const WhatsAppOption = () => (
  <a
    href={supportWhatsappHref()}
    target="_blank"
    rel="noopener noreferrer"
    className="flex items-center justify-center gap-2 py-2.5 rounded-xl border border-[#25D366]/50 text-sm font-semibold text-[#128C4A] bg-white hover:bg-[#25D366]/10"
  >
    <WhatsAppIcon className="w-4 h-4 shrink-0" /> Prefer WhatsApp? Click to send a message
  </a>
);

/** The "turn on notifications" card on her chat screens (the clinical team's wording) */
const ReplyNotificationPrompt = ({ className = '' }) => (
  <NotificationPrompt
    who="patient"
    api={patientApi}
    keyMoment
    className={className}
    title="Turn on notifications to know when a doctor replies"
    text="We will tell you on this phone as soon as a doctor answers, even when 9Care is closed."
  />
);

/** /chat: her previous chats on top, a box for a new message at the bottom. */
const ChatList = () => {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [chats, setChats] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const consent = useAiConsent();

  usePolling(() => getChats().then(({ data }) => setChats(data.conversations || [])).catch(() => setChats((c) => c || [])), 15000, []);

  const send = (body) =>
    consent.run(async () => {
      setBusy(true);
      setError('');
      try {
        const { data } = await startChat(body);
        navigate(`/chat/${data.conversation.id}`);
        return true;
      } catch (err) {
        setError(errorText(err, 'Could not send your message. Please try again.'));
        return false;
      } finally {
        setBusy(false);
      }
    });

  const hasChats = chats && chats.length > 0;

  return (
    <Shell
      title="Chat with a doctor"
      subtitle="A doctor on the 9Care team will reply here"
      onBack={() => navigate('/dashboard')}
      footer={
        <>
          {error && <p className="text-sm text-error">{error}</p>}
          <Composer placeholder={hasChats ? 'Send a new message' : 'Type your message'} initial={state?.draft || ''} onSend={send} busy={busy} />
          <EmergencyNote />
        </>
      }
    >
      <ReplyNotificationPrompt className="mb-4" />
      {chats === null ? (
        <p className="text-sm text-on-surface-variant text-center py-10">Loading…</p>
      ) : !hasChats ? (
        <div className="text-center py-12 px-4 space-y-3">
          <div className="w-16 h-16 rounded-full bg-tertiary-fixed flex items-center justify-center mx-auto">
            <span className="material-symbols-outlined text-primary text-3xl" aria-hidden>forum</span>
          </div>
          <h2 className="font-headline-md text-xl text-primary">How are you feeling?</h2>
          <p className="text-base text-on-surface-variant">
            Tell us how you are feeling or what you need. A doctor will read it and reply here.
          </p>
        </div>
      ) : (
        <section aria-labelledby="previous-chats" className="space-y-3">
          <h2 id="previous-chats" className="font-label-sm text-xs uppercase tracking-widest text-on-surface-variant">Previous chats</h2>
          {chats.map((c) => {
            const closed = c.status === 'closed';
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => navigate(`/chat/${c.id}`)}
                className={`w-full text-left flex items-center gap-3 p-4 rounded-2xl border bg-white card-shadow ${
                  closed ? 'opacity-55 border-surface-container' : 'border-primary/15 hover:border-primary/40'
                }`}
              >
                <span className="w-11 h-11 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-primary" aria-hidden>{c.doctor_name ? 'stethoscope' : 'hourglass_top'}</span>
                </span>
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="font-semibold text-on-surface truncate">
                      {c.doctor_name ? `Chat with ${c.doctor_name}` : 'Waiting for a doctor'}
                    </span>
                    {closed && <span className="text-[10px] font-semibold uppercase text-outline">Closed</span>}
                  </span>
                  {c.last_message && <span className="block text-sm text-on-surface-variant truncate">{c.last_message.body}</span>}
                </span>
                <span className="flex flex-col items-end gap-1 shrink-0">
                  <span className="text-[11px] text-outline">{timeLabel(c.last_message_at)}</span>
                  {c.unread && <span className="w-2.5 h-2.5 rounded-full bg-secondary" aria-label="New reply" />}
                </span>
              </button>
            );
          })}
        </section>
      )}
      {chats !== null && (
        <div className="pt-6">
          <WhatsAppOption />
        </div>
      )}
      <ConsentNotice {...consent.notice} />
    </Shell>
  );
};

/** /chat/:id: one conversation. */
const Conversation = ({ id }) => {
  const navigate = useNavigate();
  const [chat, setChat] = useState(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef(null);
  const consent = useAiConsent();
  const count = chat?.messages.length ?? 0;

  const load = useCallback(
    () =>
      getChat(id)
        .then(({ data }) => setChat(data.conversation))
        .catch((err) => {
          if (err.response?.status === 404) setMissing(true);
        }),
    [id]
  );
  usePolling(load, POLL_MS, [load]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [count]);

  const send = (body) =>
    consent.run(async () => {
      setBusy(true);
      setError('');
      try {
        const { data } = await sendChatMessage(id, body);
        setChat((c) => ({ ...c, messages: [...c.messages, data.message] }));
        return true;
      } catch (err) {
        setError(errorText(err, 'Could not send. Please try again.'));
        if (err.response?.status === 409) load();
        return false;
      } finally {
        setBusy(false);
      }
    });

  if (missing) {
    return (
      <Shell title="Chat with a doctor" onBack={() => navigate('/chat')}>
        <p className="text-center text-on-surface-variant py-10">This chat could not be found.</p>
      </Shell>
    );
  }

  const closed = chat?.status === 'closed';
  return (
    <Shell
      title={chat?.doctor_name ? `Chat with ${chat.doctor_name}` : 'Chat with a doctor'}
      subtitle={chat ? (closed ? 'This chat is closed' : chat.doctor_name ? 'Your doctor will reply here' : 'Waiting for a doctor to reply') : ''}
      onBack={() => navigate('/chat')}
      footer={
        chat &&
        (closed ? (
          <button type="button" onClick={() => navigate('/chat')} className="w-full py-3 rounded-xl bg-primary text-white font-semibold">
            Send a new message
          </button>
        ) : (
          <>
            {error && <p className="text-sm text-error">{error}</p>}
            <Composer placeholder="Type your message" onSend={send} busy={busy} />
            <EmergencyNote />
          </>
        ))
      }
    >
      {chat && !closed && <ReplyNotificationPrompt className="mb-4" />}
      {!chat ? (
        <p className="text-sm text-on-surface-variant text-center py-10">Loading…</p>
      ) : (
        <ol className={`space-y-3 ${closed ? 'opacity-70' : ''}`} aria-live="polite">
          {chat.messages.map((m) =>
            m.sender === 'system' ? (
              <li key={m.id} className="text-center">
                <span className="inline-block max-w-[90%] text-xs text-on-surface-variant bg-surface-container rounded-xl px-3 py-2">{m.body}</span>
              </li>
            ) : (
              <li key={m.id} className={`flex ${m.sender === 'patient' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 whitespace-pre-wrap break-words ${
                    m.sender === 'patient' ? 'bg-primary text-white rounded-br-md' : 'bg-white text-on-surface border border-surface-container rounded-bl-md'
                  }`}
                >
                  {m.sender === 'doctor' && chat.doctor_name && <p className="text-[11px] font-semibold text-primary mb-0.5">{chat.doctor_name}</p>}
                  <p className="text-[15px] leading-relaxed">{m.body}</p>
                  <p className={`text-[10px] mt-1 text-right ${m.sender === 'patient' ? 'text-white/70' : 'text-outline'}`}>{timeLabel(m.created_at)}</p>
                </div>
              </li>
            )
          )}
          <li ref={bottomRef} aria-hidden />
        </ol>
      )}
      <ConsentNotice {...consent.notice} />
    </Shell>
  );
};

const PatientChat = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const signedIn = isPatientAuthenticated();

  useEffect(() => {
    if (!signedIn) {
      // e.g. the link in "A doctor has replied" SMS: log in, then straight back here
      rememberAfterLogin(pathname);
      navigate('/register?mode=login', { replace: true });
    }
  }, [signedIn, pathname, navigate]);

  if (!signedIn) return null;
  return id ? <Conversation key={id} id={id} /> : <ChatList />;
};

export default PatientChat;
