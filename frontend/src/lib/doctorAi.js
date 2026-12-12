/** Helpers for the doctors' Clinician Assistant chat (ProviderDashboard → AskAIView). */

// Earlier turns sent with a follow-up: same patient (or none), newest last, kept well under the server's size limit
const HISTORY_TURNS = 10;
const HISTORY_TURN_CHARS = 40000;
const HISTORY_TOTAL_CHARS = 300000;

/** messages: the chat on screen ({ role: 'user' | 'ai', turn?, pid? }); only entries with `turn` were real questions and answers */
export function doctorChatHistory(messages, pid) {
  const turns = messages
    .filter((m) => m.turn && (m.pid || '') === (pid || ''))
    .slice(-HISTORY_TURNS)
    .map((m) => ({ role: m.role === 'ai' ? 'assistant' : 'user', content: m.turn.slice(0, HISTORY_TURN_CHARS) }));
  let total = 0;
  const kept = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    total += turns[i].content.length;
    if (total > HISTORY_TOTAL_CHARS) break;
    kept.unshift(turns[i]);
  }
  return kept;
}

/** What went wrong, in the server's words when it gave a reason */
export function doctorAiErrorText(err) {
  const status = err?.response?.status;
  const data = err?.response?.data || {};
  if (data.error === 'validation_failed') return data.issues?.[0]?.message || 'Please check your question and try again.';
  if (status === 403) return 'Access denied. Only doctors and department heads can use this assistant.';
  if (status === 413) return 'This conversation has grown too long. Reload the page to start a new chat, and ask again.';
  if (typeof data.error === 'string' && data.error && data.error !== 'Internal Server Error') return data.error;
  if ([400, 404, 409].includes(status)) return 'Patient not found. Double-check the patient code or ID.';
  if (err?.code === 'ECONNABORTED' || status >= 500) {
    return 'The answer took too long. Please ask again, or ask about one part of the question at a time.';
  }
  return 'Unable to reach 9Care. Check your internet connection and try again.';
}
