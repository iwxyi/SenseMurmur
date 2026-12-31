import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateImage, type AiMediaTask } from './aiClient';
import { api, ApiError } from './api';
import * as upload from '../utils/avatarUpload';
import { describeSheetFailure, sheetFailureMessage } from './characterSheet';

const config = { provider: 'official-ace', apiKey: '', baseUrl: '/api/ai', model: 'nano-banana-2.1' };
const options = { prompt: 'studio portrait', aspectRatio: '3:4', imageSize: '2K',
  aiUsage: { type: 'character_visual_identity', label: '角色设定卡生成' } } as const;
const task = (status: AiMediaTask['status'], result: unknown = null): AiMediaTask => ({
  task_id: 'original', status, model: config.model, result, chargedAmount: null, reservedAmount: 1, createdAt: 1, updatedAt: 1,
});
function download() {
  vi.spyOn(upload, 'readDataUrl').mockResolvedValue('data:image/png;base64,AQID');
  return vi.spyOn(api, 'downloadAiMediaTaskContent').mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('ACE character image tasks', () => {
  it('waits beyond the synchronous deadline without repeating a paid submission', async () => {
    vi.useFakeTimers();
    const submit = vi.spyOn(api, 'generateAiMedia').mockResolvedValue(task('running'));
    const start = Date.now();
    const poll = vi.spyOn(api, 'getAiMediaTask').mockImplementation(async () => task(Date.now() - start > 300_000 ? 'succeeded' : 'running'));
    const content = download();
    const result = generateImage(config, options);
    await vi.advanceTimersByTimeAsync(320_000);
    expect(await result).toEqual([{ dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' }]);
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0]).toMatchObject({ provider: 'official-acedata', async: true, model: config.model, action: 'generate',
      aspect_ratio: '3:4', resolution: '2K', count: 1, metadata: { aiUsage: options.aiUsage } });
    expect(poll).toHaveBeenCalledWith('original');
    expect(content).toHaveBeenCalledWith('original', 'image');
  });

  it('recovers an edit by the same key after a gateway timeout', async () => {
    const submit = vi.spyOn(api, 'generateAiMedia').mockRejectedValue(new ApiError('gateway', { status: 504 }));
    const lookup = vi.spyOn(api, 'getAiMediaTaskByRequestKey').mockResolvedValue(task('running'));
    vi.spyOn(api, 'getAiMediaTask').mockResolvedValue(task('succeeded'));
    const content = download();
    const url = 'data:image/png;base64,AQID';
    await generateImage({ ...config, provider: 'official-acedata' }, { ...options, referenceImages: [{ url }],
      aiUsage: { ...options.aiUsage, label: '角色形象图生成' } });
    const input = submit.mock.calls[0][0];
    expect(input).toMatchObject({ action: 'edit', image_urls: [url], client_request_key: expect.any(String) });
    expect(lookup).toHaveBeenCalledWith(input.client_request_key);
    expect(content).toHaveBeenCalledWith('original', 'image');
    expect(submit).toHaveBeenCalledOnce();
  });

  it('does not fall back to a second generation when the original cannot be confirmed', async () => {
    const submit = vi.spyOn(api, 'generateAiMedia').mockRejectedValue(new TypeError('offline'));
    vi.spyOn(api, 'getAiMediaTaskByRequestKey').mockRejectedValue(new ApiError('missing', { status: 404 }));
    await expect(generateImage(config, options)).rejects.toThrow('避免重复扣费');
    expect(submit).toHaveBeenCalledOnce();
  });

  it('identifies a gateway timeout after 65 seconds when recovery also fails', async () => {
    vi.useFakeTimers();
    const submit = vi.spyOn(api, 'generateAiMedia').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 65_000));
      throw new ApiError('gateway', { status: 504 });
    });
    vi.spyOn(api, 'getAiMediaTaskByRequestKey').mockRejectedValue(new ApiError('missing', { status: 404 }));
    const result = expect(generateImage(config, options)).rejects.toMatchObject({
      status: 504, message: expect.stringContaining('提交图片后未能找回原任务，网关返回超时，已等待65秒'),
    });
    await vi.advanceTimersByTimeAsync(65_000);
    await result;
    expect(submit).toHaveBeenCalledOnce();
  });

  it('separates failed downloads from failed generation', async () => {
    const submit = vi.spyOn(api, 'generateAiMedia').mockResolvedValue(task('succeeded'));
    vi.spyOn(api, 'downloadAiMediaTaskContent').mockRejectedValue(new ApiError('gateway', { status: 504 }));
    await expect(generateImage(config, options)).rejects.toThrow('图片已生成，但下载或读取失败');
    expect(submit).toHaveBeenCalledOnce();
  });

  it('reports safe failure details without exposing task data', async () => {
    vi.spyOn(api, 'generateAiMedia').mockResolvedValue(task('failed', { error: '上游返回 HTTP 403，错误码 used_up，private' }));
    const failure = await generateImage(config, options).catch((error: unknown) => describeSheetFailure('generate', error));
    expect(failure).toMatchObject({ step: 'generate', status: 403 });
    if (!Array.isArray(failure)) expect(sheetFailureMessage(failure, true)).toBe('设定卡生成失败，图片供应商账户余额不足。 (HTTP 403)');
  });

  it.each([
    ['错误码 bad_request，仅 nano-banana-3 支持图层和背景参数', '当前图片模型不支持图层或背景参数。'],
    ['上游返回 HTTP 400，错误码 content_policy_violation', '图片服务未通过内容审核，请调整描述。 (HTTP 400)'],
    ['错误码 bad_request，参数 aspect_ratio', '图片服务拒绝了所选画幅比例。'],
    ['错误码 bad_request，private', '图片服务拒绝了请求，未说明具体原因。'],
  ])('shows only confirmed reasons for rejected sheets (%s)', async (error, expected) => {
    const submit = vi.spyOn(api, 'generateAiMedia').mockResolvedValue(task('failed', { error }));
    const result = await generateImage(config, options).catch((failure: unknown) =>
      sheetFailureMessage(describeSheetFailure('generate', failure), true));
    expect(result).toBe('设定卡生成失败，' + expected);
    expect(submit).toHaveBeenCalledOnce();
  });

  it('stops polling on cancellation and never downloads a late result', async () => {
    const controller = new AbortController();
    vi.spyOn(api, 'generateAiMedia').mockResolvedValue(task('running'));
    vi.spyOn(api, 'getAiMediaTask').mockImplementation(async () => { controller.abort(); return task('succeeded'); });
    const content = download();
    await expect(generateImage(config, { ...options, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(content).not.toHaveBeenCalled();
  });
});
