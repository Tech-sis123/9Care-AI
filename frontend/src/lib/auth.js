export const setPatientAuth = (accessToken, refreshToken, patient) => {
  // Fresh login: ask "Have you delivered?" and for her WhatsApp number again (both are dismissed per login)
  if (!localStorage.getItem('mc_patient_token')) {
    sessionStorage.removeItem('mc_delivery_prompt_dismissed');
    sessionStorage.removeItem('mc_whatsapp_prompt_dismissed');
    sessionStorage.removeItem('mc_dob_prompt_dismissed');
    sessionStorage.removeItem('mc_tour_shown');
  }
  localStorage.setItem('mc_patient_token', accessToken);
  localStorage.setItem('mc_patient_refresh', refreshToken);
  localStorage.setItem('mc_patient_id', patient.id);
  localStorage.setItem('mc_patient', JSON.stringify(patient));
};

export const setDoctorAuth = (accessToken, refreshToken, doctor) => {
  localStorage.setItem('mc_doctor_token', accessToken);
  localStorage.setItem('mc_doctor_refresh', refreshToken);
  localStorage.setItem('mc_doctor', JSON.stringify(doctor));
};

export const getPatientToken = () => localStorage.getItem('mc_patient_token');
export const getDoctorToken = () => localStorage.getItem('mc_doctor_token');
export const getPatientId = () => localStorage.getItem('mc_patient_id');
// A damaged saved copy must not crash the page: treat it as missing (the app reloads it from the server)
const readJson = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
};
export const getPatientData = () => readJson('mc_patient');
export const getDoctorData = () => readJson('mc_doctor');

export const clearPatientAuth = () => {
  ['mc_patient_token', 'mc_patient_refresh', 'mc_patient_id', 'mc_patient'].forEach(k =>
    localStorage.removeItem(k)
  );
  sessionStorage.removeItem('mc_delivery_prompt_dismissed');
  sessionStorage.removeItem('mc_whatsapp_prompt_dismissed');
  sessionStorage.removeItem('mc_tour_shown');
};

export const clearDoctorAuth = () => {
  ['mc_doctor_token', 'mc_doctor_refresh', 'mc_doctor'].forEach(k =>
    localStorage.removeItem(k)
  );
};

export const isPatientAuthenticated = () => !!localStorage.getItem('mc_patient_token');
export const isDoctorAuthenticated = () => !!localStorage.getItem('mc_doctor_token');

// A page to open after she logs in (e.g. a chat link from an SMS)
const AFTER_LOGIN_KEY = 'mc_after_login';
export const rememberAfterLogin = (path) => {
  try {
    sessionStorage.setItem(AFTER_LOGIN_KEY, path);
  } catch {
    /* ignore */
  }
};
/** The remembered page (once), or the fallback. */
export const takeAfterLogin = (fallback) => {
  try {
    const path = sessionStorage.getItem(AFTER_LOGIN_KEY);
    sessionStorage.removeItem(AFTER_LOGIN_KEY);
    if (path && path.startsWith('/') && !path.startsWith('//')) return path;
  } catch {
    /* ignore */
  }
  return fallback;
};
