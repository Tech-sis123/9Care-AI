import { useNavigate } from 'react-router-dom';

const ITEMS = [
  { id: 'home', label: 'Home', icon: 'home', to: '/dashboard' },
  { id: 'learn', label: 'Learn', icon: 'auto_stories', to: '/education' },
  { id: 'ask_ai', label: 'Ask AI', icon: 'smart_toy' },
  { id: 'chat', label: 'Chat', icon: 'chat', to: '/chat' },
  { id: 'profile', label: 'Profile', icon: 'person', to: '/profile' },
];

/**
 * The patient app's bottom menu: five equal columns, Ask AI in the middle one.
 * `onAskAI` opens the AI chat on the home screen; elsewhere it goes home and opens it there.
 */
const PatientBottomNav = ({ active, onAskAI }) => {
  const navigate = useNavigate();
  return (
    <nav className="fixed bottom-0 inset-x-0 z-50 bg-white/95 backdrop-blur-md border-t border-surface-container pb-[max(env(safe-area-inset-bottom),12px)]" aria-label="Main">
      <div className="max-w-[640px] mx-auto grid grid-cols-5 items-end pt-2">
        {ITEMS.map((item) => {
          const current = item.id === active;
          if (item.id === 'ask_ai') {
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => (onAskAI ? onAskAI() : navigate('/dashboard', { state: { openAI: true } }))}
                className="flex flex-col items-center gap-1"
              >
                <span className="w-12 h-12 rounded-full bg-primary flex items-center justify-center shadow-lg ring-4 ring-white">
                  <span className="material-symbols-outlined text-white" aria-hidden>{item.icon}</span>
                </span>
                <span className="text-[11px] font-label-sm text-primary font-semibold">{item.label}</span>
              </button>
            );
          }
          return (
            <button
              key={item.id}
              type="button"
              data-tour={item.id === 'profile' ? 'profile' : undefined}
              aria-current={current ? 'page' : undefined}
              onClick={() => !current && navigate(item.to)}
              className={`flex flex-col items-center gap-1 py-1 transition-colors ${current ? 'text-primary' : 'text-outline hover:text-primary'}`}
            >
              <span className="material-symbols-outlined" style={current ? { fontVariationSettings: "'FILL' 1" } : undefined} aria-hidden>
                {item.icon}
              </span>
              <span className={`text-[11px] font-label-sm ${current ? 'font-semibold' : ''}`}>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

export default PatientBottomNav;
