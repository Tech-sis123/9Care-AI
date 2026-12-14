import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getChatUnread } from '../lib/api';
import { isPatientAuthenticated, rememberAfterLogin } from '../lib/auth';

/**
 * Floating "Chat with a doctor" button with its speech bubble. Opens the chat on
 * 9Care (signed-out visitors log in first, then land in the chat). `draft` pre-fills
 * her message, e.g. the lesson she was reading.
 */
export default function ChatContact({ bubbleText, draft, initialBubble = true, side = 'left' }) {
  const navigate = useNavigate();
  const [showBubble, setShowBubble] = useState(initialBubble);
  const [unread, setUnread] = useState(0);
  const signedIn = isPatientAuthenticated();

  useEffect(() => {
    if (!signedIn) return;
    getChatUnread()
      .then(({ data }) => setUnread(data.unread || 0))
      .catch(() => {});
  }, [signedIn]);

  const open = () => {
    if (!signedIn) {
      rememberAfterLogin('/chat');
      navigate('/register?mode=login');
      return;
    }
    navigate('/chat', draft ? { state: { draft } } : undefined);
  };

  return (
    <div className={`fixed bottom-24 z-50 flex flex-col select-none ${side === 'right' ? 'right-5 items-end' : 'left-5 items-start'}`}>
      {showBubble && (
        <div className="relative mb-2.5 max-w-[210px] animate-fade-in">
          <button
            type="button"
            onClick={open}
            className="flex items-start gap-2.5 bg-white text-stone-800 px-3.5 py-2.5 rounded-2xl shadow-xl border border-stone-200/90 hover:bg-stone-50 transition-all text-left"
            style={{ filter: 'drop-shadow(0 4px 14px rgba(0,0,0,0.15))' }}
          >
            <span className="relative flex h-2.5 w-2.5 shrink-0 mt-1">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
            </span>
            <span className="pr-2">
              <span className="block text-[11.5px] font-bold text-stone-900 leading-tight">{bubbleText || 'Interact with 9Care AI or chat with a doctor'}</span>
              <span className="block text-[10px] text-stone-500 leading-tight mt-0.5">Online · Ask anything</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShowBubble(false)}
            aria-label="Dismiss chat bubble"
            className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-500 hover:text-stone-800 text-[10px] font-bold flex items-center justify-center border border-stone-300 shadow-xs cursor-pointer transition-colors"
          >
            ×
          </button>
          <div className={`absolute ${side === 'right' ? 'right-6' : 'left-6'} -bottom-1.5 w-3 h-3 bg-white border-r border-b border-stone-200/90 transform rotate-45 pointer-events-none`} />
        </div>
      )}

      <button
        type="button"
        onClick={open}
        aria-label={unread ? `Chat with a doctor, ${unread} new ${unread === 1 ? 'reply' : 'replies'}` : 'Chat with a doctor'}
        className="relative w-14 h-14 rounded-full bg-primary shadow-2xl flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
      >
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
            {unread}
          </span>
        )}
        <span className="material-symbols-outlined text-white text-[28px]" aria-hidden>chat</span>
      </button>
    </div>
  );
}
