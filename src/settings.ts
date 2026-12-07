/**
 * Effective install settings. The platform offers no install-settings reader to an extension yet, so the spec default
 * applies and no value is read from a request or delivery body.
 * Defaults: the default feature flags.
 */
export type ZoomInfoSettings = {
  readonly cacheTtlHours: number;
  readonly auditEventsEnabled: boolean;
  readonly auditApiCallsEnabled: boolean;
  readonly enableIntentSignals: boolean;
};

export const SPEC_DEFAULT_SETTINGS: ZoomInfoSettings = {
  cacheTtlHours: 24,
  auditEventsEnabled: false,
  auditApiCallsEnabled: false,
  enableIntentSignals: false,
};

export function effectiveSettings(over: Partial<ZoomInfoSettings> = {}): ZoomInfoSettings {
  return { ...SPEC_DEFAULT_SETTINGS, ...over };
}
