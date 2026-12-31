// Typed contract shared by src/worker.ts and src/panel.tsx.
import type { RewardSnapshot, UsageSnapshot } from './core/types';

export interface PanelState {
  loaded: boolean;
  snapshot: UsageSnapshot | null;
  rewards: RewardSnapshot | null;
  credentialStored: boolean;
  diagnostics: string;
  officialUsageUrl: string;
  mode: string;
  credentialSource: string;
  scanDays: number;
}

export interface CredentialsInput {
  uid: string;
  accessToken: string;
  refreshToken?: string;
}

export {}

declare module 'orca' {
  interface PluginRequests {
    'usage.get': { output: PanelState }
    'usage.refresh': { output: PanelState }
    'usage.clearCache': { output: PanelState }
    'usage.setCredentials': { input: CredentialsInput; output: PanelState }
    'usage.clearCredentials': { output: PanelState }
    'usage.runRewardsNow': { output: PanelState }
    'usage.showDiagnostics': { output: { diagnostics: string } }
  }
  interface PluginPanelEvents {
    'usage.changed': PanelState
  }
}
