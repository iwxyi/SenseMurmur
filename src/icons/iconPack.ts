import { createContext, type ReactElement } from 'react';

export type IconName = keyof typeof import('./icon-lucide').icons;
export type IconPackName = import('../types/settings').ChatAppearanceSettings['iconPack'];
export interface IconPack {
  viewBox: string;
  icons: Record<IconName, ReactElement>;
}

export const IconPackContext = createContext<IconPack | null>(null);

// Offline installers package the entire dist directory, including lazy chunks.
export const canSwitchIconPack = import.meta.env.BASE_URL !== './';

// Keep separate loader functions so Vite generates a preload list per pack.
const loadLucide = () => import('./icon-lucide');
const loadPhosphor = () => import('./icon-phosphor');

export function loadIconPack(name: IconPackName): Promise<IconPack> {
  return canSwitchIconPack && name === 'phosphor' ? loadPhosphor() : loadLucide();
}
