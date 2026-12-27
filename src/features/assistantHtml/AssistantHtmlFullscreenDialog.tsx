import { drawingMode, svgDrawing, type SvgEdit } from './svgDrawing';
import ImagePromptDialog from '../../components/common/ImagePromptDialog';
import { useImageFileActions } from '../../components/common/useImageFileActions';
import ImageActionMenu from '../../components/common/ImageActionMenu';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Chip, LinearProgress, Dialog, DialogContent, DialogTitle, IconButton, Stack, Typography } from '@mui/material';
import CloseOutlinedIcon from '@mui/icons-material/CloseOutlined';
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import NavigateBeforeOutlinedIcon from '@mui/icons-material/NavigateBeforeOutlined';
import NavigateNextOutlinedIcon from '@mui/icons-material/NavigateNextOutlined';
import { copyTextToClipboard } from '../../utils/clipboard';
import { ensureAssistantArtifactStoreHydrated, useAssistantArtifactStore } from '../../stores/useAssistantArtifactStore';
import type { AssistantArtifactItem, AssistantArtifactVersion } from '../../types/assistantArtifact';
import AssistantHtmlFrame, { type HtmlMediaPoint, type AssistantHtmlInteractionPayload, type AssistantHtmlRuntimeError } from './AssistantHtmlFrame';
import { CopyTextDialog } from '../../components/common/CopyTextDialog';

function currentVersion(item: AssistantArtifactItem) {
  return item.versions.find((version) => version.id === item.currentVersionId) || item.versions.at(-1) || null;
}

function visibleVersion(item: AssistantArtifactItem, versionId: string | null) {
  return item.versions.find((version) => version.id === versionId) || currentVersion(item);
}

function versionLabel(item: AssistantArtifactItem, version: AssistantArtifactVersion | null) {
  if (!version) return '';
  const index = item.versions.findIndex((entry) => entry.id === version.id);
  if (index < 0) return '';
  const storedTotal = Number.isFinite(item.revision) && (item.revision || 0) > 0 ? Number(item.revision) : 0;
  const maxVersionRevision = Math.max(0, ...item.versions.map((entry) => Number(entry.revision) || 0));
  const total = Math.max(item.versions.length, storedTotal, maxVersionRevision);
  const revision = total > item.versions.length
    ? total - item.versions.length + index + 1
    : (Number.isFinite(version.revision) && (version.revision || 0) > 0 ? version.revision : index + 1);
  return `${revision} / ${total}`;
}

function downloadHtml(item: AssistantArtifactItem, version: AssistantArtifactVersion) {
  const blob = new Blob([version.content], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${item.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'assistant-artifact'}.html`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function AssistantHtmlFullscreenDialog({ artifactId, previewArtifact, onCompose, onSvgSaved, onRegenerateDrawing, regenerating, onClose, onAutosave, onSubmit, onRepair }: {
  artifactId: string | null;
  previewArtifact?: AssistantArtifactItem;
  onRegenerateDrawing?: (artifactId: string, versionId: string) => void;
  regenerating?: boolean;
  onSvgSaved?: (artifactId: string) => void;
  onCompose?: (artifactId: string, request: string) => boolean;
  onClose: () => void;
  onAutosave?: (input: AssistantHtmlInteractionPayload) => void | Promise<void>;
  onSubmit?: (input: AssistantHtmlInteractionPayload) => void | Promise<void>;
  onRepair?: (error: AssistantHtmlRuntimeError) => void | Promise<void>;
}) {
  const storedArtifact = useAssistantArtifactStore((state) => state.items.find((item) => item.id === artifactId && item.kind === 'html' && item.deletedAt == null) || null);
  const artifact = previewArtifact ?? storedArtifact;
  const [versionId, setVersionId] = useState<string | null>(null);
  const { fileActions, fileNotice } = useImageFileActions();
  const [showPrompt, setShowPrompt] = useState(false);
  const [point, setPoint] = useState<HtmlMediaPoint | null>(null);
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const historyMarkerRef = useRef(`assistant-html-fullscreen:${artifactId || 'none'}`);

  // Pin the source while dragging so a concurrent sync cannot apply our indices to another drawing.
  const [draftBase, setDraftBase] = useState<AssistantArtifactVersion | null>(null);
  const version = draftBase || (artifact ? visibleVersion(artifact, versionId) : null);
  const latestVersion = artifact ? currentVersion(artifact) : null;
  const versionIndex = artifact && version ? artifact.versions.findIndex((entry) => entry.id === version.id) : -1;
  const canCompose = Boolean(onCompose && version && version.id === latestVersion?.id);
  const editable = Boolean(draftBase || canCompose);
  const drawing = useMemo(() => editable && version && !previewArtifact
    ? svgDrawing(version.content) : null, [editable, previewArtifact, version]);
  const editorVersion = useMemo(() => version && drawing
    ? { ...version, content: drawing.serialize(new Map(), undefined, true) } : version, [drawing, version]);
  const changes = useRef(new Map<number, number[]>());
  const [saveError, setSaveError] = useState('');
  const onEdit = (edit: SvgEdit) => {
    if (!drawing?.labels[edit.index]) return;
    if (edit.matrix) changes.current.set(edit.index, edit.matrix);
    else changes.current.delete(edit.index);
    setDraftBase(changes.current.size ? version : null);
  };
  const exportVersion = (source: AssistantArtifactVersion) => drawing && changes.current.size
    ? { ...source, content: drawing.serialize(changes.current) } : source;
  const save = useCallback(() => {
    if (!changes.current.size) return true;
    const store = useAssistantArtifactStore.getState();
    const current = store.items.find(item => item.id === artifactId && item.deletedAt == null);
    if (!drawing || !version || !current || current.currentVersionId !== version.id) {
      setSaveError('作品已更新，未覆盖新版本。请先下载当前修改。');
      return false;
    }
    const content = drawing.serialize(changes.current);
    const names = Array.from(changes.current.keys(), index => drawing.labels[index]);
    const [result] = store.commitPatchSet({
      chatId: current.chatId, messageId: version.sourceMessageId,
      patches: [{
        action: 'update', artifactId: current.id, baseVersionId: version.id, kind: 'html',
        versionStage: 'user_revision', htmlRuntime: version.htmlRuntime, language: version.language,
        title: current.title, summary: current.summary, files: version.files, media: version.media, content,
        changeSummary: '已调整 SVG 对象：' + names.slice(0, 5).join('、') + (names.length > 5 ? '等' : ''),
      }],
    });
    if (!result || currentVersion(result)?.content !== content) {
      setSaveError('修改未保存，请先下载当前作品。');
      return false;
    }
    changes.current.clear();
    setDraftBase(null);
    setSaveError('');
    onSvgSaved?.(current.id);
    return true;
  }, [artifactId, drawing, onSvgSaved, version]);

  useEffect(() => {
    if (artifactId && !previewArtifact) void ensureAssistantArtifactStoreHydrated();
  }, [artifactId, previewArtifact]);

  useEffect(() => {
    if (!artifactId || previewArtifact) return undefined;
    const marker = historyMarkerRef.current;
    const currentState = window.history.state;
    const baseState = currentState && typeof currentState === 'object' ? currentState as Record<string, unknown> : {};
    if (baseState.assistantHtmlFullscreen !== marker) {
      window.history.pushState({ ...baseState, assistantHtmlFullscreen: marker }, '', window.location.href);
    }
    const handlePopState = () => { if (save()) onClose(); };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [artifactId, onClose, previewArtifact, save]);

  const requestClose = useCallback(() => {
    if (!save()) return;
    onClose();
    if (window.history.state?.assistantHtmlFullscreen === historyMarkerRef.current) {
      window.history.back();
    }
  }, [onClose, save]);

  const compose = (action: string) => {
    if (!point || !artifact) return;
    const name = point.objectIndex === undefined ? undefined : drawing?.labels[point.objectIndex];
    if (drawing && !name) return;
    const location = name ? `《${artifact.title}》中的 SVG 对象「${name}」` : `《${artifact.title}》中从左 ${Math.round(point.u * 100)}%、从上 ${Math.round(point.v * 100)}% 的位置`;
    if (save() && onCompose?.(artifact.id, action.replace('{位置}', () => location))) requestClose();
  };
  const copySource = async () => {
    if (!version) return;
    const { content } = exportVersion(version);
    if (!(await copyTextToClipboard(content))) setCopyFallback(content);
  };
  const stepVersion = (direction: -1 | 1) => {
    if (!artifact || versionIndex < 0) return;
    // Saving a draft adds a version, so its predecessor is the original drawing.
    const next = draftBase && direction === -1 ? draftBase : artifact.versions[versionIndex + direction];
    if (next && save()) { setPoint(null); setVersionId(!draftBase && next.id === latestVersion?.id ? null : next.id); }
  };

  return (
    <Dialog open={Boolean(artifactId)} onClose={requestClose} fullScreen slotProps={{ paper: { sx: { bgcolor: 'background.default', color: 'text.primary' } } }}>
      {artifact && version?.htmlRuntime ? (
        <>
          <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: { xs: 1, sm: 2 }, py: 0.75, borderBottom: '1px solid', borderColor: 'divider', flexShrink: 0 }}>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{artifact.title}</Typography>
            </Box>
            <Stack direction="row" spacing={0.25} sx={{ alignItems: 'center', flexShrink: 0 }}>
              <IconButton onClick={() => stepVersion(-1)} disabled={!draftBase && versionIndex <= 0} aria-label="上一版本"><NavigateBeforeOutlinedIcon /></IconButton>
              <Typography variant="caption" color="text.secondary" sx={{ minWidth: 48, textAlign: 'center' }}>{versionLabel(artifact, version)}</Typography>
              {draftBase && <Box component="span" role="status" aria-label="已修改，关闭时保存" title="已修改，关闭时保存"
                sx={{ width: 6, height: 6, flexShrink: 0, borderRadius: '50%', bgcolor: 'primary.main' }} />}
              {version.stage === 'autosave' ? <Chip size="small" color="warning" variant="outlined" label="自动保存" sx={{ height: 22 }} /> : null}
              <IconButton onClick={() => stepVersion(1)} disabled={versionIndex < 0 || versionIndex >= artifact.versions.length - 1} aria-label="下一版本"><NavigateNextOutlinedIcon /></IconButton>
              <IconButton onClick={copySource} aria-label="复制 HTML"><ContentCopyOutlinedIcon /></IconButton>
              <IconButton onClick={() => downloadHtml(artifact, exportVersion(version))} aria-label="下载 HTML"><DownloadOutlinedIcon /></IconButton>
              <IconButton onClick={requestClose} aria-label="关闭 HTML 页面"><CloseOutlinedIcon /></IconButton>
            </Stack>
          </DialogTitle>
          {saveError && <Stack direction="row" sx={{ alignItems: 'center', px: 2 }}>
            <Typography color="error" role="alert">{saveError}</Typography>
            <Button onClick={() => { changes.current.clear(); requestClose(); }}>放弃修改</Button>
          </Stack>}
          {regenerating && <LinearProgress aria-label="正在重新生成图片" />}
          <DialogContent inert={regenerating} sx={{ p: 0, bgcolor: 'background.default', display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
            <AssistantHtmlFrame
              artifactId={artifact.id}
              version={editorVersion || version}
              onSvgEdit={drawing ? onEdit : undefined}
              manifest={version.htmlRuntime}
              fillContainer
              onCloseFrame={requestClose}
              onMediaMenu={editable || /<(?:svg|canvas)\b/i.test(version.content) ? setPoint : undefined}
              readOnly={!draftBase && version.id !== latestVersion?.id}
              onAutosave={onAutosave}
              onSubmit={onSubmit}
              onRequestRepair={version.id === latestVersion?.id ? onRepair : undefined}
            />
          </DialogContent>
          {point && <ImageActionMenu position={point} onClose={() => setPoint(null)}
            actions={[
              { label: '查看提示词', run: () => setShowPrompt(true) },
              ...(/<(?:svg|canvas)\b/i.test(version.content)
                ? fileActions(() => point.frame, artifact.title, true) : []),
              ...(onRegenerateDrawing && !regenerating && canCompose && drawingMode(version) ? [{
                label: '重新生成此图', run: () => {
                  if (!save()) return;
                  const saved = useAssistantArtifactStore.getState().items.find(item => item.id === artifact.id);
                  if (saved) onRegenerateDrawing(artifact.id, draftBase ? saved.currentVersionId : version.id);
                },
              }] : []),
              { label: '复制源码', run: () => void copySource() },
              { label: '下载 HTML', run: () => downloadHtml(artifact, exportVersion(version)) },
            ]}
            aiActions={editable && (!drawing || point.objectIndex !== undefined) ? [
              { label: drawing ? '修改对象' : '修改这里', run: () => compose('请修改{位置}，其余保持不变。修改要求：') },
              { label: '详细说明', run: () => compose(drawing ? '请详细说明{位置}。' : '请详细说明{位置}画的内容。') },
              { label: '聊一聊', run: () => compose('关于{位置}，我想聊聊') },
              { label: '继续剧情', run: () => compose('以{位置}的内容为线索，继续剧情。') },
            ] : []}
          />}
          {showPrompt && <ImagePromptDialog promptAttachment={version.drawingPrompt || {}} onClose={() => setShowPrompt(false)} />}
        </>
      ) : null}
      {fileNotice}
      <CopyTextDialog open={Boolean(copyFallback)} label="HTML 内容" value={copyFallback || ''} onClose={() => setCopyFallback(null)} />
    </Dialog>
  );
}
