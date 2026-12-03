import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { flushPendingIntake, patientApi, recordPatientVisit } from '../lib/api';
import { syncPushSubscription } from '../lib/push';
import { getPatientId, isPatientAuthenticated } from '../lib/auth';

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

  // Health-profile answers saved on the phone during bad network go up whenever the app opens
  // or the connection comes back, on any page (not only while the questionnaire is open)
  useEffect(() => {
    const send = () => {
      const id = getPatientId();
      if (isPatientAuthenticated() && id) flushPendingIntake(id).catch(() => {});
    };
    send();
    // Notifications already on for this device: make sure they go to whoever is signed in now
    if (isPatientAuthenticated() && !window.location.pathname.startsWith('/provider')) syncPushSubscription(patientApi);
    window.addEventListener('online', send);
    return () => window.removeEventListener('online', send);
  }, []);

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
