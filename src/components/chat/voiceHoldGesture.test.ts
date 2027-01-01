import { expect, it } from 'vitest';
import { voiceAction } from './voiceHoldGesture';

it('keeps small movements in the send zone and allows returning from either arc', () => {
  expect(voiceAction(-6, -10)).toBe('send');
  expect(voiceAction(-74, -31)).toBe('cancel');
  expect(voiceAction(0, 0)).toBe('send');
  expect(voiceAction(80, -30)).toBe('draft');
  expect(voiceAction(8, 2)).toBe('send');
});

it('splits the upper half at the finger and keeps a straight upward release editable', () => {
  expect(voiceAction(-1, -96)).toBe('cancel');
  expect(voiceAction(0, -96)).toBe('draft');
  expect(voiceAction(70, -96)).toBe('draft');
});

it('selects by a short diagonal movement relative to the press, without reaching the arc', () => {
  expect(voiceAction(-29, -17)).toBe('cancel');
  expect(voiceAction(29, -17)).toBe('draft');
  expect(voiceAction(30, -5)).toBe('send');
});

it('keeps the selected action through midpoint jitter and small release movements', () => {
  expect(voiceAction(6, -39, 'cancel')).toBe('cancel');
  expect(voiceAction(-9, -60, 'draft')).toBe('draft');
  expect(voiceAction(-22, -14, 'cancel')).toBe('cancel');
  expect(voiceAction(31, -10, 'draft')).toBe('draft');
});

it('changes sides deliberately and only re-arms send near the origin', () => {
  expect(voiceAction(18, -42, 'cancel')).toBe('draft');
  expect(voiceAction(-20, -32, 'draft')).toBe('cancel');
  expect(voiceAction(7, -9, 'cancel')).toBe('send');
  expect(voiceAction(-6, 6, 'draft')).toBe('send');
});
