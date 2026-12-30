import { useEffect, useState, type ReactNode } from 'react';
import { reportRecoverableError } from '../services/diagnostics';
import { canSwitchIconPack, IconPackContext, loadIconPack, type IconPack, type IconPackName } from './iconPack';

export default function IconPackProvider({ name, children }: { name: IconPackName; children: ReactNode }) {
  const [pack, setPack] = useState<IconPack | null>(null);
  const selected = canSwitchIconPack ? name : 'lucide';
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const next = await loadIconPack(selected);
        if (active) setPack(next);
      } catch (error) {
        if (!active) return;
        reportRecoverableError({ location: 'icons:load', error, userMessage: '图标包加载失败，请检查网络后重试' });
        if (canSwitchIconPack) {
          const fallback = await loadIconPack(selected === 'phosphor' ? 'lucide' : 'phosphor');
          if (active) setPack(fallback);
        }
      }
    }
    void load().catch(error => {
      if (active) reportRecoverableError({ location: 'icons:fallback', error, userMessage: '图标资源暂不可用，请刷新页面' });
    });
    return () => { active = false; };
  }, [selected]);
  return <IconPackContext.Provider value={pack}>{children}</IconPackContext.Provider>;
}
