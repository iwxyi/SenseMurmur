// The host owns the budget and network. Only the independent worker builds
// the prompt and interprets the answer. No retry after a missing receipt.
import { model, outputLimit } from './societyBudget.mjs';

export function residentFunding(ledger, trial, transport) {
  return (roomId, wake) => {
    const permit = ledger.authorizeDecision(trial, roomId, wake);
    return {
      reserve: () => permit.reserve(),
      settled: () => permit.settled(),
      async request(id, prompt, signal) {
        signal.throwIfAborted();
        if (!permit.active()) throw Error('Private decision permission expired');
        const { usage, model: served, choices } = await transport({
          model, max_tokens: outputLimit, temperature: 0.35, thinking: { type: 'disabled' },
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: prompt.systemPrompt }, ...prompt.messages],
        }, signal);
        ledger.settle(id, usage, served);
        const content = choices?.[0]?.message?.content;
        if (typeof content !== 'string') throw Error('Missing private decision');
        return content;
      },
    };
  };
}

export function liveResidentFunding(ledger) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key || process.env.SOCIETY_LIVE !== '1') throw Error('Missing laboratory funding');
  return residentFunding(ledger, 'resident-personal-v1', async (body, signal) => {
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', signal, redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error('Model HTTP ' + response.status);
    return response.json();
  });
}
