import type { AssistantHtmlRuntimeManifest } from '../../types/assistantArtifact';
import { sanitizeUserFacingText } from '../../services/displayTextSanitizer';
import { validateAssistantHtmlPayload } from './assistantHtmlValidation';

export function formatHtmlAnswers(manifest: AssistantHtmlRuntimeManifest, payload: Record<string, unknown>) {
  const clean = (value: string) => sanitizeUserFacingText(value, [], { preserveLineBreaks: true });
  const fields = manifest.submission!.fields.map((field, index) => {
    const value = payload[field.name];
    const text = typeof value === 'boolean' ? (value ? '是' : '否')
      : Array.isArray(value) ? value.join('、')
        : value == null || value === '' ? '未填写' : String(value);
    return `${clean(field.label || '') || `第 ${index + 1} 项`}：${clean(text)}`;
  });
  return fields.join('\n');
}

export function formatAssistantHtmlSubmission(title: string, manifest: AssistantHtmlRuntimeManifest, input: unknown) {
  const payload = validateAssistantHtmlPayload(manifest, input);
  return `已提交「${sanitizeUserFacingText(title, [], { preserveLineBreaks: true })}」：\n${formatHtmlAnswers(manifest, payload)}`;
}
