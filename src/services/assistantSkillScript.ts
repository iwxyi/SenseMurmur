import wasmLocation from '@jitl/quickjs-wasmfile-release-asyncify/wasm?url';

export async function runAssistantSkillScript(params: {
  path: string;
  source: string;
  input: unknown;
  fetchText: (url: string) => Promise<string>;
  signal?: AbortSignal;
}) {
  const { newQuickJSAsyncWASMModule, newVariant, RELEASE_ASYNC, shouldInterruptAfterDeadline } = await import('quickjs-emscripten');
  let source = params.source;
  if (params.path.endsWith('.ts')) {
    const ts = await import('typescript');
    source = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, isolatedModules: true },
    }).outputText;
  }
  const module = await newQuickJSAsyncWASMModule(typeof window === 'undefined' ? RELEASE_ASYNC : newVariant(RELEASE_ASYNC, {
    wasmLocation,
  }));
  params.signal?.throwIfAborted();
  const vm = module.newContext();
  const deadline = Date.now() + 8_000;
  const interrupted = shouldInterruptAfterDeadline(deadline);
  vm.runtime.setInterruptHandler((runtime) => Boolean(params.signal?.aborted) || interrupted(runtime));
  vm.runtime.setMemoryLimit(32 * 1024 * 1024);
  vm.runtime.setMaxStackSize(512 * 1024);
  let networkCalls = 0;
  try {
    const fetchText = vm.newAsyncifiedFunction('fetchText', async (url) => {
      try {
        if (++networkCalls > 3 || Date.now() > deadline) throw new Error('脚本联网次数或时间已达到上限');
        params.signal?.throwIfAborted();
        const content = await params.fetchText(vm.getString(url));
        return vm.newString(JSON.stringify({ content }));
      } catch (error) {
        return vm.newString(JSON.stringify({ error: error instanceof Error ? error.message : '网络请求失败' }));
      }
    });
    vm.setProp(vm.global, '__fetchText', fetchText);
    fetchText.dispose();
    const input = JSON.stringify(params.input ?? null);
    const result = await vm.evalCodeAsync(`
      const skillInput = JSON.parse(${JSON.stringify(input)});
      const fetchText = (url) => {
        const response = JSON.parse(globalThis.__fetchText(String(url)));
        if (response.error) throw new Error(response.error);
        return response.content;
      };
      let skillOutput;
      ${source}
      JSON.stringify(skillOutput ?? null);
    `, params.path, { type: 'global' });
    if (result.error) {
      const error = vm.dump(result.error) as { message?: string };
      result.error.dispose();
      throw new Error(error.message || '脚本执行失败');
    }
    const output = vm.getString(result.value);
    result.value.dispose();
    params.signal?.throwIfAborted();
    if (output.length > 128_000) throw new Error('脚本输出超过 128 KB');
    return output;
  } finally {
    vm.dispose();
  }
}
