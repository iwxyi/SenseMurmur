// Share the exact preload promise across turns. Only module code is cached here.
export function lazyModule<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => pending ??= load().catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
}

export const replyModules = {
  flow: lazyModule(() => import('./directUserReplyFlow')),
  lease: lazyModule(() => import('./chatExecutionLease')),
  orchestrator: lazyModule(() => import('./aiMessageOrchestrator')),
  engine: lazyModule(() => import('./chatEngine')),
  registry: lazyModule(() => import('./sessionEngineRegistry')),
  situation: lazyModule(() => import('./avatarCallSituation')),
  audio: lazyModule(() => import('./avatarCallAudio')),
  scene: lazyModule(() => import('./avatarCallScene')),
  documents: lazyModule(() => import('./conversationResources')),
};
