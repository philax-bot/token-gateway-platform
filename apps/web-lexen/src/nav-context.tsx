import { createContext, useContext } from 'react';
import type { Notification } from '@ai-gateway/contracts';
import type { Space } from './nav';

export interface NavigateOptions {
  space?: Space;
  targetId?: string;
  filter?: Record<string, string>;
  returnLabel?: string;
  returnPage?: string;
  returnSpace?: Space;
}

export interface ModelLaunchRequest {
  purposeId: string;
  modelId: string;
  kind?: string;
  token: string;
}

export interface NavContextValue {
  space: Space;
  page: string;
  targetId?: string;
  filter?: Record<string, string>;
  returnTo?: { label: string; page: string; space: Space };
  clearTarget: () => void;
  navigate: (page: string, opts?: Space | NavigateOptions) => void;
  purposeId: string;
  setPurposeId: (id: string) => void;
  multimodalRequest?: ModelLaunchRequest;
  consumeMultimodalRequest: () => void;
  openNotification: (notification: Notification) => void;
  useModel: (purposeId: string, modelId: string) => void;
}

export const NavContext = createContext<NavContextValue>({
  space: 'personal',
  page: 'home',
  clearTarget: () => undefined,
  navigate: () => undefined,
  purposeId: '',
  setPurposeId: () => undefined,
  consumeMultimodalRequest: () => undefined,
  openNotification: () => undefined,
  useModel: () => undefined,
});

export function useNav(): NavContextValue {
  return useContext(NavContext);
}
