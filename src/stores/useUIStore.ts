import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { CLIENT_STORE_SCHEMA_VERSION, migrateUiStoreState } from './storeMigrations';
import { scopedStorageKey } from '../constants/brand';

export type RightPanelTab = 'files' | 'session' | 'members' | 'narrative' | 'chapters' | 'clues' | 'roles' | 'world' | 'developer' | 'activities' | 'actions';

interface UIStore {
  sidebarOpen: boolean;
  rightPanelOpen: boolean;
  rightPanelGestureOffset: number | null;
  rightPanelGestureDragging: boolean;
  godModeActive: boolean;
  topicGuideOpen: boolean;
  speakAsCharacterId: string | null;
  rightPanelTab: RightPanelTab;
  chatReadingPositions: Record<string, { messageId: string; offsetTop: number; pinned: boolean; updatedAt: number; sourceTimestamp?: number }>;

  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleRightPanel: () => void;
  setRightPanelOpen: (open: boolean) => void;
  setRightPanelGestureOffset: (offset: number | null) => void;
  setRightPanelGestureDragging: (dragging: boolean) => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  setChatReadingPosition: (chatId: string, position: { messageId: string; offsetTop: number; pinned: boolean; sourceTimestamp?: number }) => void;
  setGodModeActive: (active: boolean) => void;
  setTopicGuideOpen: (open: boolean) => void;
  setSpeakAsCharacter: (id: string | null) => void;
}

export const useUIStore = create<UIStore>()(
  persist(
    (set) => ({
      sidebarOpen: false,
      rightPanelOpen: false,
      rightPanelGestureOffset: null,
      rightPanelGestureDragging: false,
      godModeActive: false,
      topicGuideOpen: false,
      speakAsCharacterId: null,
      rightPanelTab: 'members',
      chatReadingPositions: {},

      toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
      setSidebarOpen: (open) => set({ sidebarOpen: open }),
      toggleRightPanel: () => set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),
      setRightPanelOpen: (open) => set({ rightPanelOpen: open }),
      setRightPanelGestureOffset: (offset) => set({ rightPanelGestureOffset: offset }),
      setRightPanelGestureDragging: (dragging) => set({ rightPanelGestureDragging: dragging }),
      setRightPanelTab: (tab) => set({ rightPanelTab: tab }),
      setChatReadingPosition: (chatId, position) => set((state) => ({
        chatReadingPositions: {
          ...state.chatReadingPositions,
          [chatId]: { ...position, updatedAt: Date.now() },
        },
      })),
      setGodModeActive: (active) => set({ godModeActive: active }),
      setTopicGuideOpen: (open) => set({ topicGuideOpen: open }),
      setSpeakAsCharacter: (id) => set({ speakAsCharacterId: id }),
    }),
    {
      name: scopedStorageKey('ui'),
      version: CLIENT_STORE_SCHEMA_VERSION,
      migrate: (persistedState) => migrateUiStoreState(persistedState as Partial<UIStore>) as UIStore,
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...(persistedState as Partial<UIStore>),
        rightPanelOpen: false,
        rightPanelGestureOffset: null,
        rightPanelGestureDragging: false,
      }),
      partialize: (state) => ({
        sidebarOpen: state.sidebarOpen,
        rightPanelTab: state.rightPanelTab,
        chatReadingPositions: state.chatReadingPositions,
      }),
    }
  )
);

export default useUIStore;
