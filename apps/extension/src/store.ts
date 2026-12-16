import { create } from "zustand";
import type { LinkedInProfileData } from "@limo/types";

export interface LinkedInState extends LinkedInProfileData {
  enriching: boolean;
}

// O que a aba ativa está mostrando, para a aba "Nesta página".
export type PageContext =
  | { kind: "none" }
  | { kind: "linkedin-person"; vanity: string }
  | { kind: "linkedin-company"; name: string; url: string }
  | { kind: "limo-company"; key: string }
  | { kind: "site"; domain: string; title: string };

export type Tab = "page" | "search";

interface User { id: string; name: string; email: string; role: string }

interface AppStore {
  accessToken: string | null;
  user: User | null;
  tab: Tab;
  page: PageContext;
  linkedInData: LinkedInState | null;

  setAuth: (token: string, user: User | null) => void;
  logout: () => void;
  setTab: (tab: Tab) => void;
  setPage: (page: PageContext) => void;
  setLinkedInData: (data: LinkedInState | null) => void;
}

export const useStore = create<AppStore>((set) => ({
  accessToken: null,
  user: null,
  tab: "page",
  page: { kind: "none" },
  linkedInData: null,

  setAuth: (accessToken, user) => {
    chrome.storage.local.set({ accessToken });
    set({ accessToken, user });
  },
  logout: () => {
    chrome.storage.local.remove(["accessToken", "refreshToken", "user"]);
    set({ accessToken: null, user: null });
  },
  setTab: (tab) => set({ tab }),
  setPage: (page) => set({ page }),
  setLinkedInData: (linkedInData) => set({ linkedInData }),
}));
