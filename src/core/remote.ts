export interface RemoteStatus {
  portalUrl: string; deviceId: string | null; deviceName: string; pairCode: string | null;
  expiresAt: number | null; paired: boolean; owner: string | null; lastSync: number | null; error: string | null;
}
