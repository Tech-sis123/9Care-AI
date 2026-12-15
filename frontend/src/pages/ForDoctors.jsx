import { useNavigate } from 'react-router-dom';

/**
 * For doctors only: what the clinician dashboard does, and the way in to it.
 * Not linked from the patients' homepage, so patients don't land here by mistake.
 */
export default function ForDoctors() {
  const navigate = useNavigate();
  return (
    <div className="bg-surface font-body-md text-on-surface min-h-screen flex flex-col">
      <nav className="bg-stone-50/80 backdrop-blur-md border-b border-amber-900/5 sticky top-0 z-50">
        <div className="flex justify-between items-center w-full px-6 py-4 max-w-7xl mx-auto">
          <button onClick={() => navigate('/')} className="text-2xl font-serif font-bold text-amber-900 flex items-center gap-2">
            <span className="material-symbols-outlined text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>
              pregnant_woman
            </span>
            <span className="font-headline-md">9Care AI</span>
          </button>
          <button
            onClick={() => navigate('/provider')}
            className="bg-primary text-on-primary px-6 py-2.5 rounded-full font-body-md font-bold hover:opacity-90 transition-all"
          >
            Log in
          </button>
        </div>
      </nav>

      <main className="flex-1">
        <section className="py-24 bg-surface-container overflow-hidden">
          <div className="max-w-7xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-2 gap-20 items-center">
            <div>
              <h1 className="font-display-xl text-4xl md:text-display-xl text-primary mb-8 leading-tight">
                See your patients <br />
                before they walk in.
              </h1>
              <p className="text-on-surface-variant font-body-lg mb-8">
                Our clinician dashboard gives obstetricians a real-time view
                of all patients. Prioritize high-risk patients and
                respond to alerts in seconds.
              </p>
              <ul className="space-y-4">
                <li className="flex items-center gap-3">
                  <span className="material-symbols-outlined text-primary">
                    check_circle
                  </span>
                  <span className="font-body-md">Automated triage workflow</span>
                </li>
                <li className="flex items-center gap-3">
                  <span className="material-symbols-outlined text-primary">
                    check_circle
                  </span>
                  <span className="font-body-md">
                    Real-time danger sign telemetry
                  </span>
                </li>
                <li className="flex items-center gap-3">
                  <span className="material-symbols-outlined text-primary">
                    check_circle
                  </span>
                  <span className="font-body-md">
                    Integrated patient medical history
                  </span>
                </li>
              </ul>
              <button
                onClick={() => navigate('/provider?mode=register')}
                className="mt-10 bg-primary text-on-primary px-8 py-4 rounded-lg font-body-md font-bold hover:opacity-95 transition-all"
              >
                Create an account
              </button>
              <p className="mt-4 text-on-surface-variant font-body-md">
                Already have an account?{' '}
                <button onClick={() => navigate('/provider')} className="text-primary font-bold hover:underline">
                  Log in
                </button>
              </p>
            </div>
            <div className="relative">
              <div className="bg-[#1A1A18] rounded-2xl p-6 shadow-2xl">
                <div className="flex justify-between items-center mb-6 pb-4 border-b border-white/10">
                  <h4 className="text-white font-headline-md">Patient Queue</h4>
                  <span className="text-stone-400 font-label-sm">
                    LIVE
                  </span>
                </div>
                <div className="space-y-4">
                  {/* High Risk Item */}
                  <div className="bg-white/5 border-l-4 border-secondary p-4 flex justify-between items-center">
                    <div>
                      <p className="text-white font-bold">Patience Okon</p>
                      <p className="text-stone-400 text-xs">
                        BP: 160/100 · High Risk
                      </p>
                    </div>
                    <span className="bg-secondary text-white text-[10px] px-2 py-1 rounded uppercase">
                      Critical
                    </span>
                  </div>
                  {/* Low Risk Item */}
                  <div className="bg-white/5 border-l-4 border-primary p-4 flex justify-between items-center">
                    <div>
                      <p className="text-white font-bold">Blessing Osagie</p>
                      <p className="text-stone-400 text-xs">
                        Normal vitals · Low Risk
                      </p>
                    </div>
                    <span className="bg-primary text-white text-[10px] px-2 py-1 rounded uppercase">
                      Routine
                    </span>
                  </div>
                  {/* Med Risk Item */}
                  <div className="bg-white/5 border-l-4 border-tertiary p-4 flex justify-between items-center opacity-60">
                    <div>
                      <p className="text-white font-bold">Efe Williams</p>
                      <p className="text-stone-400 text-xs">
                        Med Risk · Review Pending
                      </p>
                    </div>
                    <span className="bg-tertiary text-white text-[10px] px-2 py-1 rounded uppercase">
                      Pending
                    </span>
                  </div>
                </div>
                <div className="mt-8">
                  <img
                    className="w-full h-40 object-cover rounded-lg"
                    alt="Medical dashboard with patient queue"
                    src="https://lh3.googleusercontent.com/aida-public/AB6AXuDLZwidpfVMAvaTu44VwejXH-KVNcsJJyyZutvVTI3ZXcI5UYVte9aLnlXp3tHLZTzHaoxcD4EOitz9lgR6aUpbnMOObevQ85lw0KRCd32nmmRLKjCGyOt-2o2j8LGuPsCVgRiLIGjYTUxsRbCbxmv3QChg8EZmERYyGcDEjzc7cij3sUMeSwzIMDCl0uH63VmV3vvB98DbCFVkAwNd_npHByNEAJmkN9WWhIaip0m_2FBluWbnFmXddCi0W1JVT8jWH0lAnD0BTCI"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-primary text-on-primary">
        <div className="px-8 py-10 max-w-7xl mx-auto text-center md:text-left font-serif text-sm tracking-wide opacity-80">
          © 2026 9Care AI. For doctors and midwives.
        </div>
      </footer>
    </div>
  );
}
