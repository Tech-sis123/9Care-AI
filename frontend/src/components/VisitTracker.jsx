import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { recordPatientVisit } from '../lib/api';
import { isPatientAuthenticated } from '../lib/auth';

// A heartbeat while the app is open: the server counts a new visit only after 30+ minutes away,
// and treats her as away (a doctor's reply is then sent by SMS/WhatsApp) after 3 minutes without one
const PING_EVERY_MS = 60 * 1000;
let lastPing = 0;

/**
 * Tells the server a signed-in patient opened the app: on load (including a saved session)
 * and whenever she switches back to the app. Renders nothing.
 */
const VisitTracker = () => {
  const { pathname } = useLocation();

  useEffect(() => {
    const ping = () => {
      if (!isPatientAuthenticated() || pathname.startsWith('/provider')) return;
      const now = Date.now();
      if (now - lastPing < PING_EVERY_MS - 10000) return; // a little slack so each heartbeat gets through
      lastPing = now;
      recordPatientVisit(pathname).catch(() => {});
    };
    ping();
    const onVisible = () => {
      if (document.visibilityState === 'visible') ping();
    };
    document.addEventListener('visibilitychange', onVisible);
    const heartbeat = setInterval(onVisible, PING_EVERY_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(heartbeat);
    };
  }, [pathname]);

  return null;
};

export default VisitTracker;
