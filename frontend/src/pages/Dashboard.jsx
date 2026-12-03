import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, CalendarDays, BookOpen, AlertTriangle, ClipboardList, ChevronRight, Heart, Bot, Send, X, MessageCircle, Sparkles, Video,
} from 'lucide-react';
import { getPatientDashboard, getPatientMe, askPatientAI, getChatUnread } from '../lib/api';
import { getPatientData, isPatientAuthenticated } from '../lib/auth';
import { TOUR_SHOWN_KEY, useTour } from '../lib/tour';
import EmailPrompt from '../components/EmailPrompt';
import DeliveryModal from '../components/DeliveryModal';
import WhatsAppNumberModal from '../components/WhatsAppNumberModal';
import DateOfBirthModal from '../components/DateOfBirthModal';
import { POSTPARTUM_DAYS } from '../lib/delivery';
import { useAiConsent } from '../lib/aiConsent';
import ConsentNotice from '../components/ConsentNotice';
import ChatContact from '../components/ChatContact';
import WhatsAppIcon from '../components/WhatsAppIcon';
import { localWhatsappLabel, supportWhatsappHref } from '../lib/whatsapp';
import PatientBottomNav from '../components/PatientBottomNav';

/** AI answer text with line breaks and **bold** kept (the model writes light markdown) */
const AnswerText = ({ text }) => (
  <div className="whitespace-pre-line">
    {String(text || '')
      .replace(/^#+\s*/gm, '')
      .split(/(\*\*[^*]+\*\*)/g)
      .map((part, i) => (/^\*\*[^*]+\*\*$/.test(part) ? <strong key={i}>{part.slice(2, -2)}</strong> : part))}
  </div>
);

/**
 * Under every answer: a link to a doctor (urgent styling for danger signs) and the clinic's
 * own lessons on the topic, from the server.
 */
const AnswerFollowUp = ({ followUp, lessons }) => {
  const navigate = useNavigate();
  const toDoctor = () => navigate('/chat', { state: { draft: followUp.doctor_draft } });
  return (
    <div className="mt-3 space-y-2">
      {lessons?.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-on-surface-variant mb-1">Learn more on 9Care</p>
          <div className="space-y-1.5">
            {lessons.map((l) => (
              <button
                key={l.id}
                type="button"
                onClick={() => navigate(`/education/${l.id}`)}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-outline-variant/40 text-left text-xs font-semibold text-primary hover:bg-primary/5"
              >
                {l.type === 'video' ? <Video className="w-4 h-4 flex-shrink-0" /> : <BookOpen className="w-4 h-4 flex-shrink-0" />}
                <span className="flex-1">{l.title}</span>
                <span className="text-[10px] font-normal text-on-surface-variant">{l.type === 'video' ? 'Video' : 'Lesson'}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {followUp.urgent ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
          <p className="flex items-start gap-2 text-xs font-semibold text-rose-800">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            This may need care now. If you have a danger sign, go to the nearest hospital now.
          </p>
          <button type="button" onClick={toDoctor} className="mt-2 w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-rose-700 text-white text-xs font-semibold">
            <MessageCircle className="w-4 h-4" /> Message a doctor now
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={toDoctor}
          className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-primary/30 text-primary text-xs font-semibold hover:bg-primary/5"
        >
          <MessageCircle className="w-4 h-4" /> Chat with a doctor about this
        </button>
      )}
    </div>
  );
};

const AIChatPanel = ({ onClose }) => {
  const [messages, setMessages] = useState([
    { role: 'ai', text: 'Hi! I\'m your 9Care AI assistant. Ask me anything about your pregnancy, symptoms, or health.' },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const consent = useAiConsent();

  // Her first question waits for her agreement that chats improve 9Care AI
  const send = () => {
    const q = input.trim();
    if (!q || q.length < 2 || loading) return;
    consent.run(() => ask(q));
  };

  const ask = async (q) => {
    // The conversation so far (not the opening greeting or error notes), so follow-ups make sense
    const history = messages
      .slice(1)
      .filter(m => !m.error)
      .map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }))
      .slice(-6);
    setInput('');
    setMessages(prev => [...prev, { role: 'user', text: q }]);
    setLoading(true);
    try {
      const { data } = await askPatientAI(q, history);
      setMessages(prev => [...prev, { role: 'ai', text: data.answer, followUp: data.follow_up, lessons: data.lessons || [] }]);
    } catch (err) {
      const msg = err.response?.status === 404
        ? 'Please complete your profile first so I can give personalised advice.'
        : 'Sorry, I couldn\'t reach the AI right now. Please try again.';
      // The unanswered question stays on screen but is left out of the conversation sent next time
      setMessages(prev => [
        ...prev.map((m, i) => (i === prev.length - 1 && m.role === 'user' ? { ...m, error: true } : m)),
        { role: 'ai', text: msg, error: true },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  };

  return (
    <div className="fixed inset-0 z-[70] flex flex-col justify-end bg-black/40" onClick={onClose}>
      <div
        className="bg-white rounded-t-3xl w-full max-w-[640px] mx-auto flex flex-col shadow-2xl"
        style={{ maxHeight: '85vh' }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-surface-container">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full bg-primary flex items-center justify-center">
              <Bot className="w-5 h-5 text-white" />
            </div>
            <div>
              <p className="font-headline-md text-sm text-primary">9Care AI</p>
            </div>
          </div>
          <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-surface-container">
            <X className="w-4 h-4 text-outline" />
          </button>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {messages.map((m, i) => (
            <div key={i} className={`flex gap-3 ${m.role === 'user' ? 'flex-row-reverse' : ''}`}>
              {m.role === 'ai' && (
                <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0 mt-1">
                  <Bot className="w-4 h-4 text-primary" />
                </div>
              )}
              <div
                className={`max-w-[78%] px-4 py-3 rounded-2xl font-body-md text-sm leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-primary text-white rounded-tr-sm'
                    : 'bg-surface-container text-on-surface rounded-tl-sm'
                }`}
              >
                <AnswerText text={m.text} />
                {m.followUp && <AnswerFollowUp followUp={m.followUp} lessons={m.lessons} />}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex gap-3">
              <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
                <Bot className="w-4 h-4 text-primary" />
              </div>
              <div className="bg-surface-container px-4 py-3 rounded-2xl rounded-tl-sm flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-primary/40 animate-bounce" style={{ animationDelay: '0ms' }} />
                <span className="w-2 h-2 rounded-full bg-primary/40 animate-bounce" style={{ animationDelay: '150ms' }} />
                <span className="w-2 h-2 rounded-full bg-primary/40 animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Input */}
        <div className="px-4 pb-8 pt-3 border-t border-surface-container flex items-end gap-3">
          <textarea
            rows={1}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKey}
            placeholder="Ask about your pregnancy…"
            className="flex-1 resize-none rounded-2xl border border-surface-container bg-surface-container-low px-4 py-3 font-body-md text-sm focus:outline-none focus:border-primary transition-colors"
            style={{ maxHeight: '120px', overflowY: 'auto' }}
          />
          <button
            onClick={send}
            disabled={input.trim().length < 3 || loading}
            className="w-11 h-11 bg-primary rounded-full flex items-center justify-center flex-shrink-0 disabled:opacity-40 transition-opacity"
          >
            <Send className="w-4 h-4 text-white" />
          </button>
        </div>
      </div>
      <div onClick={(e) => e.stopPropagation()}>
        <ConsentNotice {...consent.notice} />
      </div>
    </div>
  );
};

const trimesterLabel = (weeks) => {
  if (weeks == null || Number.isNaN(Number(weeks))) return null;
  const w = Number(weeks);
  if (w <= 12) return 'First trimester';
  if (w <= 27) return 'Second trimester';
  return 'Third trimester';
};

const PatientDashboard = () => {
  const navigate = useNavigate();
  const [dashData, setDashData] = useState(null);
  const [patientData, setPatientData] = useState(getPatientData());
  // "Ask AI" in the bottom menu of another page lands here and opens the AI chat
  const location = useLocation();
  const [showAI, setShowAI] = useState(() => !!location.state?.openAI);
  useEffect(() => {
    if (location.state?.openAI) navigate('/dashboard', { replace: true, state: null });
  }, [location.state, navigate]);
  const [loadingEga, setLoadingEga] = useState(true);
  const [showEmailPrompt, setShowEmailPrompt] = useState(false);
  // null | 'prompt' (Have you delivered?) | 'form'
  const [deliveryModal, setDeliveryModal] = useState(null);
  // After account recovery: ask for her WhatsApp number at each login until she saves one
  const [showWhatsappPrompt, setShowWhatsappPrompt] = useState(false);
  // Older accounts with no age: ask for her date of birth (shown before the other pop-ups)
  const [showDobPrompt, setShowDobPrompt] = useState(false);
  const { active: tourActive, shownThisSession: tourSession, start: startTour } = useTour();
  // Doctor replies she hasn't read (checked every 30 s while the page is open)
  const [chatUnread, setChatUnread] = useState(0);
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      getChatUnread()
        .then(({ data }) => setChatUnread(data.unread || 0))
        .catch(() => {});
    };
    check();
    const t = setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  useEffect(() => {
    if (!isPatientAuthenticated()) {
      navigate('/register');
      return;
    }
    let pending = 2;
    const done = () => {
      pending -= 1;
      if (pending <= 0) setLoadingEga(false);
    };
    getPatientDashboard()
      .then(r => {
        setDashData(r.data);
        const dismissed = sessionStorage.getItem('mc_email_prompt_dismissed') === '1';
        if (!dismissed && (r.data?.needs_email || (r.data?.email_verified === false && !r.data?.username))) {
          setShowEmailPrompt(true);
        }
        // From 30 weeks: ask once per login until she enters her delivery details
        if (r.data?.delivery_prompt && sessionStorage.getItem('mc_delivery_prompt_dismissed') !== '1') {
          setDeliveryModal('prompt');
        }
        if (r.data?.whatsapp?.prompt && sessionStorage.getItem('mc_whatsapp_prompt_dismissed') !== '1') {
          setShowWhatsappPrompt(true);
        }
        if (r.data?.needs_date_of_birth && sessionStorage.getItem('mc_dob_prompt_dismissed') !== '1') {
          setShowDobPrompt(true);
        }
        // Guided tour: once per account (saved on the server), first thing after login
        if (r.data?.tutorial?.show && sessionStorage.getItem(TOUR_SHOWN_KEY) !== '1') {
          startTour({ postpartum: !!r.data?.delivery?.delivered });
        }
      })
      .catch(() => {})
      .finally(done);
    getPatientMe()
      .then(r => {
        setPatientData(r.data);
        const dismissed = sessionStorage.getItem('mc_email_prompt_dismissed') === '1';
        if (!dismissed && (r.data?.needs_email || (r.data?.email_verified === false && !r.data?.username))) {
          setShowEmailPrompt(true);
        }
      })
      .catch(() => {})
      .finally(done);
  }, [navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  const firstName = patientData?.name?.split(' ')[0] || 'Mama';
  const pregnancy =
    patientData?.pregnancies?.[0] ||
    patientData?.pregnancy_record ||
    patientData?.latest_pregnancy;
  // API returns current_ega on both /dashboard and /me — never invent Week 12
  const ega =
    dashData?.current_ega ||
    dashData?.gestational_age ||
    dashData?.ega ||
    patientData?.current_ega ||
    null;
  const weeksRaw =
    ega?.weeks ??
    pregnancy?.current_ega_weeks ??
    pregnancy?.gestational_age?.weeks ??
    null;
  const delivery = dashData?.delivery || patientData?.delivery || null;
  const delivered = !!delivery?.delivered;
  const postpartum = delivered ? delivery.postpartum : null;
  // Gestational age is not shown once she has delivered
  const weeks =
    !delivered && weeksRaw != null && !Number.isNaN(Number(weeksRaw)) ? Number(weeksRaw) : null;
  const trimester = trimesterLabel(weeks);
  const postpartumPct = postpartum ? Math.min(100, Math.round((postpartum.days / POSTPARTUM_DAYS) * 100)) : 0;
  const canReportDelivery = !delivered && !!dashData?.delivery_prompt;

  const refreshAfterDelivery = (saved) => {
    setDeliveryModal(null);
    setDashData((prev) => ({ ...prev, delivery: saved, delivery_prompt: false, current_ega: null }));
    setPatientData((prev) => ({ ...prev, delivery: saved, current_ega: null }));
    getPatientDashboard().then((r) => setDashData(r.data)).catch(() => {});
  };
  const progressPct =
    weeks != null ? Math.min(100, Math.max(0, Math.round((weeks / 40) * 100))) : 0;

  const nextAppt = dashData?.next_appointment;
  const eduModule =
    dashData?.education_module ||
    dashData?.educational_module ||
    dashData?.recommended_module;
  // Show complete-profile CTA only when intake is not finished (not a full retake)
  const intakeStatus =
    patientData?.intake_status ||
    dashData?.intake_status ||
    getPatientData()?.intake_status ||
    'not_started';
  // Stays on the dashboard (no dismiss) until she submits her health profile
  const needsProfileCompletion = !loadingEga && intakeStatus !== 'submitted';

  // One pop-up at a time. The tour comes first; on the login it ran, the delivery question
  // follows it, and the WhatsApp and email pop-ups wait for her next login.
  const popup = (() => {
    if (tourActive) return null;
    const order = tourSession ? ['delivery', 'dob'] : ['dob', 'whatsapp', 'email', 'delivery'];
    const wanted = { dob: showDobPrompt, whatsapp: showWhatsappPrompt, email: showEmailPrompt, delivery: !!deliveryModal };
    return order.find((k) => wanted[k]) || null;
  })();

  const nextApptLabel = (() => {
    if (!nextAppt) return null;
    const raw = nextAppt.slot_start || nextAppt.date;
    if (!raw) return null;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    const datePart = d.toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'short',
    });
    const timePart = d.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `${datePart} · ${timePart}`;
  })();

  return (
    <div className="min-h-screen text-on-surface font-body-md selection:bg-secondary/20">
      {/* Navbar & Header Cluster */}
      <header className="bg-primary pt-5 pb-10 px-6 sticky top-0 z-40">
        <div className="max-w-[640px] mx-auto">
          <nav className="flex justify-between items-center mb-5">
            <div className="flex items-center gap-2 text-on-primary font-headline-md text-xl">
              <Heart className="w-5 h-5 text-on-primary fill-current" />
              <span>9Care AI</span>
            </div>
            <button className="relative w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors">
              <Bell className="w-5 h-5 text-white" />
              <span className="absolute top-2 right-2 w-2.5 h-2.5 bg-secondary rounded-full border-2 border-primary"></span>
            </button>
          </nav>
          <div className="space-y-1">
            <h1 className="font-headline-md text-headline-md text-white">Hello, {firstName} 👋</h1>
            {loadingEga ? (
              <div className="flex items-center gap-2 text-white/80 pt-1">
                <span
                  className="inline-block w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"
                  aria-hidden
                />
                <span className="font-body-md text-sm">Loading pregnancy week…</span>
              </div>
            ) : (
              <p className="font-body-md text-white/80">
                {postpartum
                  ? postpartum.completed
                    ? postpartum.label
                    : `${postpartum.label} · Postpartum period`
                  : weeks != null
                  ? `Week ${weeks}${trimester ? ` · ${trimester}` : ''}`
                  : 'Pregnancy week unavailable'}
              </p>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-[640px] mx-auto px-4 -mt-6 pb-32 space-y-4">
        {needsProfileCompletion && (
          <section
            className="relative z-10 bg-secondary-container/60 border border-secondary/30 rounded-xl p-5 card-shadow flex gap-4 items-start"
            aria-labelledby="complete-profile-title"
          >
            <span className="material-symbols-outlined text-secondary text-3xl shrink-0" aria-hidden>assignment_late</span>
            <div className="flex-1 min-w-0">
              <h2 id="complete-profile-title" className="font-headline-md text-body-lg text-on-surface">
                {intakeStatus === 'in_progress' ? 'Finish your health profile' : 'Complete your health profile'}
              </h2>
              <p className="font-body-md text-sm text-on-surface-variant mt-1">
                {intakeStatus === 'in_progress'
                  ? 'You have started it. Pick up where you stopped so your doctors can check you and your baby properly.'
                  : 'It helps your doctors spot any risk early and shows your pregnancy week. It takes about 5 minutes.'}
              </p>
              <button
                onClick={() => navigate('/intake')}
                className="mt-3 inline-flex items-center gap-1 px-4 py-2 rounded-full bg-primary text-white text-sm font-semibold hover:opacity-95"
              >
                {intakeStatus === 'in_progress' ? 'Continue health profile' : 'Complete health profile'}
                <span className="material-symbols-outlined text-base" aria-hidden>arrow_forward</span>
              </button>
            </div>
          </section>
        )}
        {/* Pregnancy Progress Card */}
        <section className="bg-surface-container-lowest rounded-xl px-6 py-5 card-shadow border border-surface-container">
          {loadingEga ? (
            <div className="flex flex-col items-center justify-center py-8 gap-3" role="status" aria-live="polite">
              <span
                className="inline-block w-8 h-8 border-2 border-primary/20 border-t-primary rounded-full animate-spin"
                aria-hidden
              />
              <p className="font-body-md text-sm text-on-surface-variant">Loading pregnancy progress…</p>
            </div>
          ) : postpartum ? (
            <div>
              <p className="font-label-sm text-outline uppercase text-[10px] tracking-widest mb-1">After delivery</p>
              <h3 className="font-headline-md text-body-lg text-primary mb-1">{postpartum.label}</h3>
              <p className="font-body-md text-sm text-on-surface-variant mb-5">
                {postpartum.completed
                  ? 'Your 6-week postpartum period is complete. Keep attending your clinic check-ups.'
                  : 'The postpartum period is the first 6 weeks after delivery. Rest, eat well, and go to your check-ups.'}
              </p>
              <div className="overflow-hidden h-2 text-xs flex rounded-full bg-surface-container">
                <div className="bg-primary" style={{ width: `${postpartumPct}%` }} />
              </div>
              <div className="flex justify-between mt-2 text-[10px] font-label-sm text-outline">
                <span>Delivery</span>
                <span>6 weeks</span>
              </div>
            </div>
          ) : weeks == null ? (
            <div className="py-4">
              <h3 className="font-headline-md text-body-lg text-primary mb-2">Pregnancy progress</h3>
              <p className="font-body-md text-sm text-on-surface-variant">
                We need your LMP date to calculate your week. Complete your health profile to see progress.
              </p>
            </div>
          ) : (
            <>
              <h3 className="font-headline-md text-body-lg text-primary mb-4">Week {weeks} of 40</h3>
              <div className="relative pt-1">
                <div className="overflow-hidden h-2 mb-6 text-xs flex rounded-full bg-surface-container">
                  <div
                    className="shadow-none flex flex-col text-center whitespace-nowrap text-white justify-center bg-primary"
                    style={{ width: `${progressPct}%` }}
                  ></div>
                </div>
                <div className="flex justify-between relative">
                  <div className="text-center">
                    <div className="w-3 h-3 bg-primary rounded-full mx-auto mb-2"></div>
                    <p className="text-[10px] font-label-sm text-outline">
                      Week 1<br />Start
                    </p>
                  </div>
                  <div className="text-center absolute -translate-x-1/2" style={{ left: `${progressPct}%` }}>
                    <div className="w-5 h-5 bg-primary rounded-full mx-auto mb-1 flex items-center justify-center ring-4 ring-secondary/20">
                      <div className="w-2 h-2 bg-white rounded-full"></div>
                    </div>
                    <p className="text-[10px] font-label-sm text-primary">
                      Week {weeks}<br />You are here
                    </p>
                  </div>
                  <div className="text-center">
                    <div className="w-3 h-3 bg-surface-container rounded-full mx-auto mb-2"></div>
                    <p className="text-[10px] font-label-sm text-outline">
                      Week 40<br />Due date
                    </p>
                  </div>
                </div>
              </div>
            </>
          )}
        </section>

        {canReportDelivery && (
          <section className="bg-tertiary-fixed rounded-xl p-5 card-shadow border border-primary/10 flex items-center gap-4">
            <div className="w-11 h-11 rounded-full bg-white/70 flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-primary">child_care</span>
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-headline-md text-sm text-primary">Has your baby arrived?</p>
              <p className="text-xs text-on-surface-variant">Tell us so we can show you care after delivery.</p>
            </div>
            <button
              type="button"
              onClick={() => setDeliveryModal('form')}
              className="px-3 py-2 rounded-lg bg-primary text-white text-xs font-semibold shrink-0"
            >
              I have delivered
            </button>
          </section>
        )}

        {/* This week's tip */}
        <button
          type="button"
          data-tour="learn"
          onClick={() => navigate(eduModule?.id ? `/education/${eduModule.id}` : '/education')}
          className="group w-full text-left bg-primary rounded-2xl px-5 py-4 card-shadow relative overflow-hidden transition-transform active:scale-[0.99]"
        >
          <div className="absolute right-0 bottom-0 top-0 w-1/2" aria-hidden>
            <img
              className="w-full h-full object-cover opacity-40 mix-blend-overlay"
              alt=""
              src="https://lh3.googleusercontent.com/aida-public/AB6AXuA5HHI9tMOcn_iIL9yyXOxfjbRdmAe3YRJb7vslOBZzelayBjtLz-Ez5iW2AfuXYgrnJ4-eFLj2sUpvtmDLe_PadQK3DsJuf9eiqpU7gxuO7OCJOXM9b-UZ3965xwiJffo3bmlAOA8CTX6cmss20jb_I7hqEDwGDBZ3EtbnTSNcAeEky2UPy_e7Yc7BZkm1iJmdH6U8_UiRPixcbo6YPEQ31QwCyOObcWtbOj8h_TYImZyFYBkNwxqKpg0L2IKUIbhlEwZxx1pcFq8"
            />
          </div>
          <div className="relative z-10 max-w-[78%]">
            <span className="inline-flex items-center gap-1.5 bg-white/15 text-white text-xs font-semibold px-3 py-1 rounded-full mb-2">
              <BookOpen className="w-3.5 h-3.5" />
              {loadingEga
                ? 'Weekly tip'
                : delivered
                  ? 'Postpartum tip'
                  : weeks != null
                  ? `Week ${weeks} tip`
                  : 'Pregnancy tip'}
            </span>
            <h3 className="font-headline-md text-lg leading-snug text-white line-clamp-2">
              {eduModule?.title || (delivered ? 'Caring for yourself after delivery' : 'What happens to your body this week?')}
            </h3>
            <span className="mt-3 inline-flex items-center gap-1 bg-white text-primary text-sm font-semibold px-3.5 py-1.5 rounded-full shadow-sm group-hover:gap-2 transition-all">
              Read full article
              <ChevronRight className="w-4 h-4" />
            </span>
          </div>
        </button>

        {/* Chat with a doctor (on 9Care; a dot shows when a reply is waiting) */}
        <button
          type="button"
          onClick={() => navigate('/chat')}
          className="group w-full text-left flex items-center gap-4 bg-surface-container-lowest rounded-2xl p-5 card-shadow border-2 border-primary/40 hover:border-primary transition-colors active:scale-[0.99]"
        >
          <span className="relative w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
            <MessageCircle className="w-6 h-6 text-primary" />
            {chatUnread > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-5 h-5 px-1 rounded-full bg-secondary text-white text-[11px] font-bold flex items-center justify-center ring-2 ring-white">
                {chatUnread}
              </span>
            )}
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-headline-md text-lg text-on-surface">Chat with a doctor</span>
            <span className="block text-sm text-on-surface-variant">
              {chatUnread > 0 ? `A doctor has replied. Tap to read.` : 'Need help? Send a message'}
            </span>
          </span>
          <ChevronRight className="w-5 h-5 text-primary shrink-0 group-hover:translate-x-0.5 transition-transform" />
        </button>

        {/* Or the clinic's WhatsApp, for mothers who prefer it (the clinical team asked to keep both) */}
        <a
          href={supportWhatsappHref(dashData?.support_whatsapp)}
          target="_blank"
          rel="noopener noreferrer"
          className="group flex items-center gap-4 bg-surface-container-lowest rounded-2xl p-5 card-shadow border border-[#25D366]/40 hover:border-[#25D366] transition-colors active:scale-[0.99]"
        >
          <span className="w-12 h-12 rounded-full bg-[#25D366]/15 flex items-center justify-center shrink-0">
            <WhatsAppIcon className="w-6 h-6 text-[#128C4A]" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-headline-md text-lg text-on-surface">Chat on WhatsApp</span>
            <span className="block text-sm text-on-surface-variant">Message the clinic on WhatsApp: {localWhatsappLabel(dashData?.support_whatsapp)}</span>
          </span>
          <ChevronRight className="w-5 h-5 text-[#128C4A] shrink-0 group-hover:translate-x-0.5 transition-transform" />
        </a>

        {/* Ask 9Care AI */}
        <button
          type="button"
          onClick={() => setShowAI(true)}
          className="group w-full text-left flex items-center gap-4 bg-gradient-to-br from-tertiary-fixed to-surface-container-lowest rounded-2xl p-5 card-shadow border border-primary/15 hover:border-primary/40 transition-colors active:scale-[0.99]"
        >
          <span className="w-12 h-12 rounded-full bg-primary flex items-center justify-center shrink-0 shadow-sm">
            <Sparkles className="w-6 h-6 text-white" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-headline-md text-lg text-on-surface">Ask 9Care AI</span>
            <span className="block text-sm text-on-surface-variant">Get instant answers, any time of day</span>
          </span>
          <ChevronRight className="w-5 h-5 text-primary shrink-0 group-hover:translate-x-0.5 transition-transform" />
        </button>

        {/* Virtual consultations and records */}
        <section className="grid grid-cols-2 gap-4">
          {/* Not available yet: shown dimmed */}
          <div
            aria-disabled="true"
            className="bg-surface-container-lowest p-4 rounded-xl border border-surface-container flex flex-col items-center gap-2 text-center opacity-50 cursor-not-allowed select-none"
          >
            <div className="w-10 h-10 bg-primary/10 rounded-full flex items-center justify-center">
              <Video className="w-5 h-5 text-primary" />
            </div>
            <span className="font-label-sm text-xs text-on-surface">Virtual consultations</span>
            <span className="text-[10px] text-outline">Coming soon</span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/records')}
            className="bg-surface-container-lowest p-4 rounded-xl card-shadow border border-surface-container flex flex-col items-center gap-2 text-center transition-transform active:scale-95 hover:border-primary/20 hover:shadow-md"
          >
            <div className="w-10 h-10 bg-primary/10 rounded-full flex items-center justify-center">
              <ClipboardList className="w-5 h-5 text-primary" />
            </div>
            <span className="font-label-sm text-xs text-on-surface">My records</span>
          </button>
        </section>

        {/* Report symptoms */}
        <button
          type="button"
          data-tour="report-symptoms"
          onClick={() => navigate('/emergency')}
          className="w-full bg-[#FCEBEB] py-4 px-5 rounded-xl card-shadow border border-secondary/20 flex items-center justify-center gap-2 transition-transform active:scale-[0.99] hover:bg-secondary/10"
        >
          <AlertTriangle className="w-5 h-5 text-secondary" />
          <span className="font-label-sm text-sm font-semibold text-secondary">Report symptoms</span>
        </button>

        {/* Next appointment: booking with doctors isn't open yet, so with none booked the card is dimmed */}
        {nextApptLabel ? (
          <section className="bg-surface-container-lowest rounded-xl p-5 card-shadow border border-surface-container">
            <div className="flex items-center gap-4 mb-4">
              <div className="w-11 h-11 bg-surface-container-low rounded-lg flex items-center justify-center shrink-0">
                <CalendarDays className="w-5 h-5 text-primary" />
              </div>
              <div className="min-w-0">
                <p className="font-label-sm text-outline text-xs uppercase">Next appointment</p>
                <p className="font-headline-md text-lg text-primary">{nextApptLabel}</p>
                {nextAppt?.doctor?.name && (
                  <p className="text-sm text-on-surface-variant">
                    {nextAppt.doctor.name.toLowerCase().startsWith('dr') ? nextAppt.doctor.name : `Dr. ${nextAppt.doctor.name}`}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate('/appointments', { state: { appointment_id: nextAppt?.id, doctor_id: nextAppt?.doctor_id } })}
              className="w-full py-2.5 border border-outline rounded-lg text-sm font-label-sm text-on-surface-variant hover:bg-surface-container transition-colors"
            >
              Reschedule
            </button>
          </section>
        ) : (
          <section aria-disabled="true" className="bg-surface-container-lowest rounded-xl p-5 border border-surface-container opacity-50 select-none">
            <div className="flex items-center gap-4 mb-4">
              <div className="w-11 h-11 bg-surface-container-low rounded-lg flex items-center justify-center shrink-0">
                <CalendarDays className="w-5 h-5 text-outline" />
              </div>
              <div>
                <p className="font-label-sm text-outline text-xs uppercase">Next appointment</p>
                <p className="font-headline-md text-lg text-on-surface-variant">No upcoming appointment</p>
              </div>
            </div>
            <button type="button" disabled className="w-full py-2.5 border border-outline-variant rounded-lg text-sm font-label-sm text-outline cursor-not-allowed">
              Reschedule
            </button>
          </section>
        )}
      </main>

      {/* Footer Copyright */}
      <footer className="max-w-[640px] mx-auto px-8 py-16 text-center border-t border-primary/10 bg-surface-container-low mb-20">
        <div className="font-headline-md text-xl font-bold text-primary mb-4">9Care AI</div>
        <p className="font-body-md text-sm text-outline tracking-wide leading-relaxed">
          © 2026 9Care AI. Safe pregnancies, every time.
        </p>
        <div className="flex justify-center gap-6 mt-8 flex-wrap">
          <a href="#" className="text-outline text-xs font-label-sm hover:text-primary underline underline-offset-4">
            Privacy Policy
          </a>
          <a href="#" className="text-outline text-xs font-label-sm hover:text-primary underline underline-offset-4">
            Terms
          </a>
          <a href="#" className="text-outline text-xs font-label-sm hover:text-primary underline underline-offset-4">
            Contact
          </a>
        </div>
      </footer>

      <PatientBottomNav active="home" onAskAI={() => setShowAI(true)} />

      {/* Same speech bubble as on the other pages; on the right so it doesn't cover the cards' text */}
      <ChatContact side="right" />

      {/* AI Chat Panel */}
      {showAI && <AIChatPanel onClose={() => setShowAI(false)} />}

      {popup === 'dob' ? (
        <DateOfBirthModal
          onLater={() => {
            sessionStorage.setItem('mc_dob_prompt_dismissed', '1');
            setShowDobPrompt(false);
          }}
          onSaved={(p) => {
            setShowDobPrompt(false);
            if (p) setPatientData((prev) => ({ ...prev, date_of_birth: p.date_of_birth, age: p.age }));
          }}
        />
      ) : null}

      {popup === 'whatsapp' ? (
        <WhatsAppNumberModal
          phoneNumber={dashData?.whatsapp?.phone_number}
          onLater={() => {
            sessionStorage.setItem('mc_whatsapp_prompt_dismissed', '1');
            setShowWhatsappPrompt(false);
          }}
          onSaved={(whatsapp) => {
            setShowWhatsappPrompt(false);
            setDashData((prev) => ({ ...prev, whatsapp }));
          }}
        />
      ) : null}

      {popup === 'delivery' ? (
        <DeliveryModal
          step={deliveryModal}
          pregnancyStart={dashData?.pregnancy_start}
          onNotYet={() => {
            sessionStorage.setItem('mc_delivery_prompt_dismissed', '1');
            setDeliveryModal(null);
          }}
          onClose={() => {
            sessionStorage.setItem('mc_delivery_prompt_dismissed', '1');
            setDeliveryModal(null);
          }}
          onSaved={refreshAfterDelivery}
        />
      ) : null}

      {popup === 'email' ? (
        <EmailPrompt
          mode={patientData?.needs_email || dashData?.needs_email ? 'add' : 'verify'}
          initialEmail={patientData?.email || dashData?.email || ''}
          onClose={() => {
            sessionStorage.setItem('mc_email_prompt_dismissed', '1');
            setShowEmailPrompt(false);
          }}
          onSaved={(p) => {
            if (p) setPatientData((prev) => ({ ...prev, ...p }));
          }}
        />
      ) : null}
    </div>
  );
};

export default PatientDashboard;