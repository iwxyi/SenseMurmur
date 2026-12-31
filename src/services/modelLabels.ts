import type { AIModelType } from '../types/settings';

export function modelLabels(zh: boolean): Record<AIModelType, string> {
  return {
    text: zh ? '文本' : 'Text',
    image: zh ? '图片' : 'Image',
    video: zh ? '视频' : 'Video',
    embedding: zh ? '向量' : 'Embedding',
    tts: zh ? '语音合成' : 'Speech synthesis',
    stt: zh ? '语音识别' : 'Speech recognition',
    videoUnderstanding: zh ? '视频理解' : 'Video understanding',
    call: zh ? '通话' : 'Call',
    audio: zh ? '音乐' : 'Music',
    document: zh ? '文档' : 'Document',
  };
}
