import { useState, useRef, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  requestOtp,
  verifyOtp,
  upsertProfile,
  setPatientCredentials,
  patientLogin,
  patientLoginWithPhone,
  registerPatientEmail,
} from '../lib/api';
import { setPatientAuth, isPatientAuthenticated, takeAfterLogin, getPatientData } from '../lib/auth';
import DateOfBirthField from '../components/DateOfBirthField';
import { dateOfBirthIso, DATE_OF_BIRTH_ERROR } from '../lib/dateOfBirth';

// Rounded, softly filled inputs with an icon on the left
const FIELD_CLASS =
  'w-full pl-12 pr-4 py-4 bg-stone-50 border border-stone-200 rounded-2xl text-on-surface placeholder:text-stone-400 focus:ring-2 focus:ring-primary focus:bg-white outline-none';

const RegistrationFlow = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialMode = searchParams.get('mode') === 'login' ? 'login' : 'signup';

  // 'login' | 'signup'. Sign-up: 'phone' (Create Account: Email or Phone tab) → for Phone: 'otp' → 'credentials'
  const [step, setStep] = useState(initialMode === 'login' ? 'login' : 'phone');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [pinId, setPinId] = useState('');
  const [otpCode, setOtpCode] = useState(['', '', '', '', '', '']);
  const [resendTimer, setResendTimer] = useState(45);
  const [otpError, setOtpError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState('');
  const [authChannel, setAuthChannel] = useState('sms'); // how the phone code is sent: sms or whatsapp
  const [signupWith, setSignupWith] = useState('email'); // the Email | Phone tabs on Create Account
  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    dob: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginWith, setLoginWith] = useState('email'); // the Email | Phone tabs on log-in
  const [loginPhone, setLoginPhone] = useState('');
  const [registerPhone, setRegisterPhone] = useState(''); // required on the email sign-up

  const [dob, setDob] = useState({ day: '', month: '', year: '' });

  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const inputRefs = useRef([]);

  useEffect(() => {
    if (isPatientAuthenticated()) {
      navigate(takeAfterLogin('/dashboard'), { replace: true });
    }
  }, [navigate]);

  useEffect(() => {
    if (step === 'otp' && resendTimer > 0) {
      const interval = setInterval(() => {
        setResendTimer((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
      return () => clearInterval(interval);
    }
  }, [step, resendTimer]);

  const formatPhone = (num) => {
    const digits = num.replace(/\D/g, '');
    if (digits.startsWith('234') && digits.length >= 13) return '+' + digits;
    return '+234' + digits.replace(/^0/, '');
  };

  const switchMode = (next) => {
    setApiError('');
    setOtpError(false);
    setStep(next === 'login' ? 'login' : 'phone');
  };

  const handlePhoneSubmit = async (e, channel = 'sms') => {
    if (e && e.preventDefault) e.preventDefault();
    if (phoneNumber.trim().length < 8) return;
    setAuthChannel(channel);
    setLoading(true);
    setApiError('');
    try {
      const { data } = await requestOtp(formatPhone(phoneNumber), channel);
      setPinId(data.pin_id);
      setStep('otp');
      setResendTimer(45);
    } catch (err) {
      const d = err.response?.data;
      const msg =
        d?.issues?.[0]?.message || d?.message || d?.error || 'Failed to send OTP. Try again.';
      if (err.response?.status === 409) {
        setApiError(msg);
        setStep('login');
      } else {
        setApiError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleOtpChange = (index, value) => {
    if (value.length > 1) return;
    const newOtp = [...otpCode];
    newOtp[index] = value;
    setOtpCode(newOtp);
    setOtpError(false);
    if (value && index < 5) inputRefs.current[index + 1]?.focus();
  };

  const handleOtpKeyDown = (index, e) => {
    if (e.key === 'Backspace' && !otpCode[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handleOtpSubmit = async (e) => {
    e.preventDefault();
    const code = otpCode.join('');
    if (code.length < 6) return;
    setLoading(true);
    setOtpError(false);
    try {
      const { data } = await verifyOtp(pinId, code);
      setPatientAuth(data.access_token, data.refresh_token, data.patient);
      // Always collect email + password after OTP sign-up so they can log in without OTP next time
      setStep('credentials');
    } catch (err) {
      const d = err.response?.data;
      const msg = d?.issues?.[0]?.message || d?.message || d?.error;
      if (err.response?.status === 409) {
        setApiError(msg || 'Account already exists. Please log in.');
        setStep('login');
      } else {
        setOtpError(msg || true);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleProfileChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  // The six account fields, checked the same way for email sign-up and after a phone code
  const accountFieldsError = () => {
    if (formData.password !== formData.confirmPassword) return 'Passwords do not match.';
    if (formData.password.length < 6) return 'Password must be at least 6 characters.';
    if (!dateOfBirthIso(dob.day, dob.month, dob.year)) return DATE_OF_BIRTH_ERROR;
    return '';
  };

  const handleCredentialsSubmit = async (e) => {
    e.preventDefault();
    setApiError('');
    const problem = accountFieldsError();
    if (problem) {
      setApiError(problem);
      return;
    }
    const dateOfBirth = dateOfBirthIso(dob.day, dob.month, dob.year);
    setLoading(true);
    try {
      const name = `${formData.firstName} ${formData.lastName}`.trim();

      // The server works out her age from the date of birth
      const { data } = await setPatientCredentials({
        email: formData.email.trim(),
        password: formData.password,
        name: name || undefined,
        date_of_birth: dateOfBirth,
      });

      if (data?.patient) {
        const existing = getPatientData() || {};
        setPatientAuth(
          localStorage.getItem('mc_patient_token'),
          localStorage.getItem('mc_patient_refresh'),
          { ...existing, ...data.patient }
        );
      }

      await upsertProfile({ name: name || undefined, language_preference: 'en' }).catch(() => {});

      // Resume questionnaire if in progress; otherwise start intake
      const status = data?.patient?.intake_status;
      if (status === 'submitted') navigate(takeAfterLogin('/dashboard'));
      else navigate('/intake?from=otp');
    } catch (err) {
      const d = err.response?.data;
      setApiError(d?.issues?.[0]?.message || d?.message || d?.error || 'Failed to save account.');
    } finally {
      setLoading(false);
    }
  };

  const handleEmailRegisterSubmit = async (e) => {
    e.preventDefault();
    setApiError('');
    const problem = accountFieldsError();
    if (problem) {
      setApiError(problem);
      return;
    }
    const phoneDigits = registerPhone.replace(/\D/g, '').replace(/^234/, '').replace(/^0/, '');
    if (phoneDigits.length !== 10) {
      setApiError('Enter your phone number, e.g. 801 234 5678.');
      return;
    }
    setLoading(true);
    try {
      const name = `${formData.firstName} ${formData.lastName}`.trim();
      const { data } = await registerPatientEmail(
        formData.email.trim(),
        formData.password,
        name,
        formatPhone(registerPhone),
        dateOfBirthIso(dob.day, dob.month, dob.year)
      );
      setPatientAuth(data.access_token, data.refresh_token, data.patient);
      navigate('/intake?from=email');
    } catch (err) {
      const d = err.response?.data;
      setApiError(d?.issues?.[0]?.message || d?.message || d?.error || 'Failed to create account.');
    } finally {
      setLoading(false);
    }
  };

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setApiError('');
    try {
      const { data } =
        loginWith === 'phone'
          ? await patientLoginWithPhone(formatPhone(loginPhone), loginPassword)
          : await patientLogin(loginEmail.trim(), loginPassword);
      setPatientAuth(data.access_token, data.refresh_token, data.patient);
      const status = data.patient?.intake_status;
      if (status === 'not_started' || status === 'in_progress' || !status) {
        navigate('/intake?from=email');
      } else {
        navigate(takeAfterLogin('/dashboard'));
      }
    } catch (err) {
      const d = err.response?.data;
      setApiError(d?.issues?.[0]?.message || d?.message || d?.error || 'Invalid login details or password.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (resendTimer > 0) return;
    setLoading(true);
    setApiError('');
    try {
      const { data } = await requestOtp(formatPhone(phoneNumber), authChannel);
      setPinId(data.pin_id);
      setResendTimer(45);
    } catch (err) {
      const d = err.response?.data;
      setApiError(d?.issues?.[0]?.message || d?.message || d?.error || 'Failed to resend OTP.');
    } finally {
      setLoading(false);
    }
  };

  // First name, last name, date of birth, email, password, confirm password
  const passwordToggle = (shown, setShown) => (
    <button
      type="button"
      onClick={() => setShown((prev) => !prev)}
      className="absolute right-4 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600 p-1"
      tabIndex={-1}
      aria-label={shown ? 'Hide password' : 'Show password'}
    >
      <span className="material-symbols-outlined text-[22px]">{shown ? 'visibility_off' : 'visibility'}</span>
    </button>
  );
  const fieldIcon = (name) => (
    <span className="material-symbols-outlined absolute left-4 top-1/2 -translate-y-1/2 text-stone-400 text-[22px] pointer-events-none">
      {name}
    </span>
  );
  // The Email | Phone switch at the top of Create Account and log-in
  // phoneUnavailable: the Phone tab is shown dimmed as "Phone (unavailable)" and can't be picked
  const emailPhoneTabs = (value, setValue, { phoneUnavailable = false } = {}) => (
    <div className="flex rounded-2xl bg-stone-100 p-1 mb-6" role="tablist">
      {[
        ['email', 'Email', false],
        ['phone', phoneUnavailable ? 'Phone (unavailable)' : 'Phone', phoneUnavailable],
      ].map(([key, label, off]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={value === key}
          disabled={off}
          onClick={() => {
            setValue(key);
            setApiError('');
          }}
          className={`flex-1 py-3 rounded-xl text-sm font-bold transition-all ${
            value === key ? 'bg-white text-primary shadow-sm' : off ? 'text-stone-300 cursor-not-allowed' : 'text-stone-500'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  // withPhone: the email sign-up also asks for her phone number (after a phone code we already have it)
  const accountFields = (withPhone) => (
    <>
      <div className="relative">
        {fieldIcon('person')}
        <input
          name="firstName"
          autoComplete="given-name"
          aria-label="First name"
          placeholder="First name (e.g. Amina)"
          value={formData.firstName}
          onChange={handleProfileChange}
          className={FIELD_CLASS}
          required
        />
      </div>
      <div className="relative">
        {fieldIcon('person')}
        <input
          name="lastName"
          autoComplete="family-name"
          aria-label="Last name"
          placeholder="Last name (e.g. Okafor)"
          value={formData.lastName}
          onChange={handleProfileChange}
          className={FIELD_CLASS}
          required
        />
      </div>
      <DateOfBirthField
        value={dob}
        onChange={setDob}
        label="Date of birth"
        placeholders={['DD', 'MM', 'YYYY']}
        labelClassName="text-sm text-on-surface-variant px-1"
        boxClassName="w-full px-3 py-4 text-center bg-stone-50 border border-stone-200 rounded-2xl focus:ring-2 focus:ring-primary focus:bg-white outline-none"
      />
      <div className="relative">
        {fieldIcon('mail')}
        <input
          name="email"
          type="email"
          autoComplete="email"
          aria-label="Email address"
          placeholder="Email address"
          value={formData.email}
          onChange={handleProfileChange}
          className={FIELD_CLASS}
          required
        />
      </div>
      {withPhone && (
        <div className="space-y-1.5">
          <div className="flex gap-2">
            <div className="flex items-center px-4 bg-stone-50 border border-stone-200 rounded-2xl">
              <span className="font-body-md font-bold">+234</span>
            </div>
            <div className="relative flex-grow min-w-0">
              {fieldIcon('call')}
              <input
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                aria-label="Phone number"
                placeholder="Phone number"
                value={registerPhone}
                onChange={(e) => setRegisterPhone(e.target.value)}
                className={FIELD_CLASS}
                required
              />
            </div>
          </div>
          <p className="text-xs text-on-surface-variant flex items-center gap-1 px-1">
            <span className="material-symbols-outlined text-[14px]">chat</span>
            Preferably your WhatsApp number, so your clinic can reach you.
          </p>
        </div>
      )}
      <div className="relative">
        {fieldIcon('lock')}
        <input
          name="password"
          type={showPassword ? 'text' : 'password'}
          autoComplete="new-password"
          aria-label="Password"
          placeholder="Password (6+ characters)"
          value={formData.password}
          onChange={handleProfileChange}
          className={`${FIELD_CLASS} pr-12`}
          minLength={6}
          required
        />
        {passwordToggle(showPassword, setShowPassword)}
      </div>
      <div className="relative">
        {fieldIcon('lock')}
        <input
          name="confirmPassword"
          type={showConfirmPassword ? 'text' : 'password'}
          autoComplete="new-password"
          aria-label="Confirm password"
          placeholder="Confirm password"
          value={formData.confirmPassword}
          onChange={handleProfileChange}
          className={`${FIELD_CLASS} pr-12`}
          minLength={6}
          required
        />
        {passwordToggle(showConfirmPassword, setShowConfirmPassword)}
      </div>
    </>
  );

  return (
    <div className="min-h-screen flex flex-col font-body-md text-on-surface">
      <header className="bg-stone-50/80 backdrop-blur-md border-b border-amber-900/5 sticky top-0 z-50">
        <div className="flex items-center gap-2 w-full px-4 sm:px-6 py-4 max-w-7xl mx-auto">
          {/* Back: to the homepage, or from the code screen back to the phone number */}
          {step !== 'credentials' && (
            <button
              type="button"
              onClick={() => (step === 'otp' ? setStep('phone') : navigate('/'))}
              aria-label="Back"
              className="p-2 -ml-2 rounded-full text-on-surface hover:bg-stone-100 transition-colors flex items-center"
            >
              <span className="material-symbols-outlined">arrow_back</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-2xl font-serif font-bold text-amber-900 flex items-center gap-2 whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>
              pregnant_woman
            </span>
            <span className="font-headline-md">9Care AI</span>
          </button>
        </div>
      </header>

      <main className="flex-grow flex items-center justify-center p-0 md:p-8">
        <div className="w-full max-w-[480px] bg-white md:rounded-xl custom-shadow min-h-screen md:min-h-[auto] px-8 pt-6 pb-8 md:p-12 flex flex-col relative overflow-hidden">

          {/* Log in: email or username + password, or phone + password. No code needed. */}
          {step === 'login' && (
            <section className="animate-fade-in relative">
              <div className="absolute -top-40 -left-40 w-80 h-80 rounded-full bg-primary-fixed/50 pointer-events-none" aria-hidden />
              <div className="relative flex flex-col items-center text-center mb-8">
                <img src="/favicon.svg" alt="" className="w-16 h-16 rounded-2xl shadow-sm mb-2" />
                <span className="font-headline-md text-primary text-lg mb-6">9Care AI</span>
                <h1 className="font-headline-lg text-3xl text-on-surface mb-2">Welcome Back</h1>
                <p className="font-body-md text-on-surface-variant">Log in to continue your pregnancy care</p>
              </div>

              <div className="relative">
                {emailPhoneTabs(loginWith, setLoginWith)}

                <form onSubmit={handleLoginSubmit} className="space-y-5">
                  {loginWith === 'email' ? (
                    <div className="space-y-2">
                      <label htmlFor="login-email" className="block font-bold text-sm text-on-surface">
                        Email or username
                      </label>
                      <div className="relative">
                        {fieldIcon('mail')}
                        <input
                          id="login-email"
                          type="text"
                          autoComplete="username"
                          autoCapitalize="none"
                          placeholder="e.g. amina@example.com"
                          value={loginEmail}
                          onChange={(e) => setLoginEmail(e.target.value)}
                          className={FIELD_CLASS}
                          required
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <label htmlFor="login-phone" className="block font-bold text-sm text-on-surface">
                        Phone number
                      </label>
                      <div className="flex gap-2">
                        <div className="flex items-center px-4 bg-stone-50 border border-stone-200 rounded-2xl">
                          <span className="font-body-md font-bold">+234</span>
                        </div>
                        <div className="relative flex-grow min-w-0">
                          {fieldIcon('call')}
                          <input
                            id="login-phone"
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel-national"
                            placeholder="801 234 5678"
                            value={loginPhone}
                            onChange={(e) => setLoginPhone(e.target.value)}
                            className={FIELD_CLASS}
                            required
                          />
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="space-y-2">
                    <label htmlFor="login-password" className="block font-bold text-sm text-on-surface">
                      Password
                    </label>
                    <div className="relative">
                      {fieldIcon('lock')}
                      <input
                        id="login-password"
                        type={showLoginPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        placeholder="Enter your password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        className={`${FIELD_CLASS} pr-12`}
                        required
                      />
                      {passwordToggle(showLoginPassword, setShowLoginPassword)}
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => navigate('/recover')}
                        className="text-sm text-primary font-bold hover:underline"
                      >
                        Forgot password?
                      </button>
                    </div>
                  </div>
                  {apiError && <p className="text-error font-label-sm text-sm text-center">{apiError}</p>}
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-primary text-white font-bold text-lg py-4 rounded-2xl hover:opacity-90 disabled:opacity-60 shadow-md"
                  >
                    {loading ? 'Logging in…' : 'Log In'}
                  </button>
                  <p className="text-center text-on-surface-variant pt-4">
                    Don&apos;t have an account?{' '}
                    <button type="button" onClick={() => switchMode('signup')} className="text-primary font-bold hover:underline">
                      Create Account
                    </button>
                  </p>
                </form>
              </div>
            </section>
          )}

          {/* Create Account: Email tab = the six account fields; Phone tab = phone code first */}
          {step === 'phone' && (
            <section className="animate-fade-in">
              <div className="text-center mb-8">
                <h1 className="font-headline-lg text-3xl text-primary mb-2">Create Account</h1>
                <p className="font-body-md text-on-surface-variant">
                  Join 9Care AI for support through every stage of your pregnancy
                </p>
              </div>

              {emailPhoneTabs(signupWith, setSignupWith, { phoneUnavailable: true })}

              {signupWith === 'email' ? (
                <form onSubmit={handleEmailRegisterSubmit} className="space-y-4">
                  {accountFields(true)}
                  {apiError && <p className="text-error font-label-sm text-sm text-center">{apiError}</p>}
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-primary text-white font-bold text-lg py-4 rounded-2xl hover:opacity-90 disabled:opacity-60 shadow-md"
                  >
                    {loading ? 'Creating account…' : 'Sign Up'}
                  </button>
                </form>
              ) : (
                <form onSubmit={(e) => handlePhoneSubmit(e, 'sms')} className="space-y-4">
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <div className="flex items-center px-4 bg-stone-50 border border-stone-200 rounded-2xl">
                        <span className="font-body-md font-bold">+234</span>
                      </div>
                      <div className="relative flex-grow min-w-0">
                        <span className="material-symbols-outlined absolute left-4 top-1/2 -translate-y-1/2 text-stone-400 text-[22px] pointer-events-none">
                          call
                        </span>
                        <input
                          type="tel"
                          inputMode="tel"
                          autoComplete="tel-national"
                          aria-label="Phone number"
                          placeholder="801 234 5678"
                          value={phoneNumber}
                          onChange={(e) => setPhoneNumber(e.target.value)}
                          className={FIELD_CLASS}
                          required
                        />
                      </div>
                    </div>
                    <p className="text-xs text-on-surface-variant flex items-center gap-1 px-1">
                      <span className="material-symbols-outlined text-[14px]">chat</span>
                      Use the number you have WhatsApp on, so your clinic can reach you. We will send you a code.
                    </p>
                  </div>
                  {apiError && <p className="text-error font-label-sm text-sm text-center">{apiError}</p>}
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-primary text-white font-bold text-lg py-4 rounded-2xl hover:opacity-90 disabled:opacity-60 shadow-md"
                  >
                    {loading ? 'Sending…' : 'Send verification code'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handlePhoneSubmit(e, 'whatsapp')}
                    className="font-label-sm text-secondary hover:underline w-full flex items-center justify-center gap-2"
                  >
                    <span className="material-symbols-outlined text-sm">chat</span>
                    Use WhatsApp instead
                  </button>
                </form>
              )}

              <p className="text-center text-on-surface-variant mt-8">
                Already have an account?{' '}
                <button type="button" onClick={() => switchMode('login')} className="text-primary font-bold hover:underline">
                  Log in
                </button>
              </p>
            </section>
          )}

          {step === 'otp' && (
            <section className="space-y-8">
              <div className="text-center">
                <h1 className="font-headline-lg text-primary mb-2">Enter your code</h1>
                <p className="font-body-md text-on-surface-variant">
                  We sent a 6-digit code to <span className="font-bold text-on-surface">+234 {phoneNumber}</span>
                </p>
              </div>
              <form onSubmit={handleOtpSubmit}>
                <div className="flex justify-between gap-2 mb-6">
                  {otpCode.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => (inputRefs.current[idx] = el)}
                      type="text"
                      inputMode="numeric"
                      maxLength="1"
                      value={digit}
                      onChange={(e) => handleOtpChange(idx, e.target.value.replace(/\D/g, ''))}
                      onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                      className="otp-input w-[52px] h-[52px] text-center font-headline-md border border-outline-variant rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                  ))}
                </div>
                {otpError && (
                  <p className="text-error font-label-sm text-center mb-4">
                    {typeof otpError === 'string' ? otpError : 'Invalid code. Please check and try again.'}
                  </p>
                )}
                <div className="text-center space-y-6">
                  <p className="font-label-sm text-on-surface-variant">
                    Resend in{' '}
                    <span className="text-primary">
                      {resendTimer > 0 ? `0:${resendTimer.toString().padStart(2, '0')}` : '0:00'}
                    </span>
                  </p>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-primary text-white font-label-sm py-4 rounded-lg flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {loading ? 'Verifying…' : 'Confirm code'}
                  </button>
                  {apiError && <p className="text-error font-label-sm text-sm">{apiError}</p>}
                  {resendTimer === 0 && (
                    <button type="button" onClick={handleResend} className="font-label-sm text-secondary underline">
                      Resend code
                    </button>
                  )}
                </div>
              </form>
            </section>
          )}

          {/* After the phone code: the same six account fields */}
          {step === 'credentials' && (
            <section className="animate-fade-in">
              <div className="text-center mb-8">
                <h1 className="font-headline-lg text-3xl text-primary mb-2">Create Account</h1>
                <p className="font-body-md text-on-surface-variant">
                  Your phone number is confirmed. Now fill in your details so you can log in with your email next time.
                </p>
              </div>
              <form onSubmit={handleCredentialsSubmit} className="space-y-4">
                {accountFields(false)}
                {apiError && <p className="text-error font-label-sm text-sm text-center">{apiError}</p>}
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-primary text-white font-bold text-lg py-4 rounded-2xl hover:opacity-90 disabled:opacity-60 shadow-md"
                >
                  {loading ? 'Saving…' : 'Sign Up'}
                </button>
              </form>
            </section>
          )}

          <div className="absolute -bottom-12 -right-12 opacity-5 pointer-events-none">
            <span className="material-symbols-outlined text-[160px] text-primary">pregnant_woman</span>
          </div>
        </div>
      </main>
    </div>
  );
};

export default RegistrationFlow;
