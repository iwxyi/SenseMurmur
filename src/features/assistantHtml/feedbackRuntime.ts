// Only the parent can request a preview. Without a submission declaration,
// collect user-edited visible controls only, never passwords, files or hidden fields.
export const feedbackRuntime = String.raw`
const touched = new WeakSet();
const remember = e => { if (e.isTrusted && e.target instanceof Element) touched.add(e.target); };
document.addEventListener('input', remember, true);
document.addEventListener('change', remember, true);
window.addEventListener('message', e => {
  const port = e.ports[0];
  if (e.source !== parent || e.data?.type !== 'preview_answers' || e.data.channelToken !== config.channelToken || !port || config.readOnly) return;
  if (config.fields.length) {
    const names = new Set(config.fields.map(field => field.name));
    const invalid = controls().find(node => names.has(node.name) && !node.reportValidity());
    port.postMessage(invalid ? null : read());
  } else {
    const answers = [];
    for (const node of document.querySelectorAll('input,textarea,select')) {
      if (!touched.has(node) || node.matches(':disabled') || !node.getClientRects().length ||
          !/^(text|number|search|date|time|range|checkbox|radio|textarea|select-one|select-multiple)$/.test(node.type)) continue;
      if (node.checkVisibility && !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      if (node.type === 'radio' && !node.checked) continue;
      const label = node.labels?.[0]?.textContent?.trim() || node.getAttribute('aria-label') || node.placeholder || '第 ' + (answers.length+1) + ' 项';
      const value = node instanceof HTMLSelectElement ? Array.from(node.selectedOptions, option => option.text).join('、')
        : node.type === 'checkbox' ? (node.checked ? '已选' : '未选') : node.value;
      answers.push(label.slice(0,120) + '：' + value);
    }
    port.postMessage(answers.join('\n'));
  }
  port.close();
});
`;
