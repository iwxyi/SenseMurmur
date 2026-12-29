import { useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { ReplyContext } from '../../components/chat/replyContext';
import { useMessageStore } from '../../stores/useMessageStore';
import type { AssistantArtifactVersion, AssistantHtmlRuntimeManifest } from '../../types/assistantArtifact';
import { imagePng } from '../../utils/imageExport';
import { validateAssistantHtmlPayload } from './assistantHtmlValidation';
import { formatHtmlAnswers } from './assistantHtmlSubmission';
import { sanitizeUserFacingText } from '../../services/displayTextSanitizer';

function answers(frame: HTMLIFrameElement, channelToken: string) {
  return new Promise<unknown>((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => { port1.close(); reject(new Error('页面未响应')); }, 5000);
    port1.onmessage = event => { clearTimeout(timer); port1.close(); resolve(event.data); };
    frame.contentWindow?.postMessage({ type: 'preview_answers', channelToken }, '*', [port2]);
  });
}

export default function HtmlFeedback({ frame, version, manifest, channelToken, onSubmit, onCloseFrame, disabled }: {
  frame: RefObject<HTMLIFrameElement | null>;
  version: AssistantArtifactVersion;
  manifest: AssistantHtmlRuntimeManifest;
  channelToken: string;
  onSubmit?: (payload: Record<string, unknown>) => Promise<void>;
  onCloseFrame?: () => void;
  disabled: boolean;
}) {
  const context = useContext(ReplyContext);
  const actor = useMessageStore(state => state.messages.find(item => item.id === version.sourceMessageId)?.senderId);
  const [preview, setPreview] = useState<{ text: string; payload?: Record<string, unknown> }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const active = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  if (!context) return null;
  const snapshot = context.canAttach && context.enabled('snapshots', actor) && /<(svg|canvas)\b/i.test(version.content);
  const form = context.enabled('htmlSubmit', actor) && (manifest.submission || /<(input|select|textarea)\b/i.test(version.content));
  if (!snapshot && !form) return null;
  const draft = (success?: boolean) => {
    if (!success) { setNotice('无法加入草稿，请检查输入框及图片附件余量。'); return; }
    setNotice('');
    setPreview(undefined);
    onCloseFrame?.();
  };
  async function capture(image: boolean) {
    if (!frame.current || busy) return;
    setBusy(true);
    setNotice('');
    try {
      if (image) {
        const blob = await imagePng(frame.current);
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        if (active.current) draft(context?.composer.current?.addFeedback({ kind: 'snapshot', url, size: blob.size }));
      } else {
        const result = await answers(frame.current, channelToken);
        if (!active.current) return;
        if (manifest.submission) {
          const payload = validateAssistantHtmlPayload(manifest, result);
          const text = formatHtmlAnswers(manifest, payload);
          setPreview({ text, payload });
        } else if (typeof result === 'string' && result.trim() && result.length <= 32000) {
          setPreview({ text: sanitizeUserFacingText(result, [], { preserveLineBreaks: true }) });
        } else setNotice('请先填写可见的输入项，或缩短填写内容。');
      }
    } catch {
      setNotice(image ? '未能读取画面，请检查图片大小和跨域资源。' : '请检查必填项和输入格式，确认页面已加载。');
    } finally { setBusy(false); }
  }
  return <Box sx={{ flexShrink: 0, px: 1, py: 0.5 }} onClick={event => event.stopPropagation()}>
    <Stack direction="row" sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      {snapshot && <Button size="small" disabled={busy || disabled} onClick={() => void capture(true)}>快照加入草稿</Button>}
      {form && <Button size="small" disabled={busy || disabled} onClick={() => void capture(false)}>预览填写结果</Button>}
    </Stack>
    {!preview && notice && <Typography role="status" variant="caption">{notice}</Typography>}
    <Dialog open={!!preview} maxWidth="xs" fullWidth onClose={() => !busy && setPreview(undefined)}>
      <DialogTitle>确认填写结果</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview?.text}</Typography>
        {!preview?.payload && <Typography variant="caption" color="text.secondary">仅包含你修改过的可见输入项。加入草稿后可继续编辑。</Typography>}
        {notice && <Typography role="status" color="error">{notice}</Typography>}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button disabled={busy} onClick={() => setPreview(undefined)}>取消</Button>
        <Button disabled={busy || !preview?.text} onClick={() => draft(context.composer.current?.addFeedback('我的填写结果\n' + preview?.text))}>加入草稿</Button>
        {preview?.payload && onSubmit && <Button disabled={busy || disabled} variant="contained" onClick={async () => {
          if (!preview.payload) return;
          setBusy(true);
          try {
            await onSubmit(preview.payload);
            setPreview(undefined);
          } catch { setNotice('提交失败，请重新打开最新版本后再试。'); }
          finally { setBusy(false); }
        }}>{busy ? '正在提交' : '提交给 AI'}</Button>}
      </DialogActions>
    </Dialog>
  </Box>;
}
