export type VoiceAction = 'send' | 'cancel' | 'draft';

export function voiceAction(dx: number, dy: number, previous: VoiceAction = 'send'): VoiceAction {
  if (previous !== 'send') {
    // 松手前的小幅回弹不应重新选中发送，跨过中线一段距离才切换左右。
    if (Math.hypot(dx, dy) <= 15) return 'send';
    if (dy > -12 || Math.abs(dx) < 14) return previous;
  } else if (dy > -32 && !(dy <= -16 && Math.abs(dx) >= 28)) {
    return 'send';
  }
  return dx < 0 ? 'cancel' : 'draft';
}
