import type { Access, Scope } from "../sources"

/**
 * Account API v1. Monetary values use major currency units. Counts are unscaled.
 * Neutral model for a provider account as visible to one API key.
 * Every field is optional: providers fill what their API exposes, and the UI
 * omits what is absent instead of inventing values.
 */
export interface ProviderAccountUsageWindow {
  start: string
  end: string
}

export interface ProviderAccountQuotaWindow {
  label: string
  used?: number
  limit?: number
  percent?: number
  unit?: string
  remaining?: number
  resets?: string
  expiresText?: string
  status?: "exhausted" | "disabled" | "not-started"
}

export type ProviderAccountSection = "balance" | "quota" | "usage" | "access" | "offers"
export type ProviderAccountSectionStatus = "success" | "unavailable"

export type ProviderAccountSectionErrorCode =
  | "restricted_key_not_allowed"
  | "shared_key_not_allowed"
  | "rate_limit_exceeded"
  | "internal_error"
  | "malformed_response"
  | "session_rejected"
  | "summary_unavailable"

export interface ProviderAccountSectionError {
  section: ProviderAccountSection
  status: number
  code?: ProviderAccountSectionErrorCode
  message: string
}

export interface ProviderAccount {
  plan?: string
  periodEndsAt?: string
  note?: string
  currency?: string
  available?: number | string
  balance?: number | string
  reserved?: number | string
  windows?: ProviderAccountQuotaWindow[]
  requests?: number
  inputTokens?: number
  outputTokens?: number
  catalogValue?: number
  charge?: number
  models?: { name: string; requests: number; share: number }[]
  accessibleModels?: string[]
  offers?: {
    name: string
    state: "unavailable" | "claimable" | "joined" | "automatic"
    endsAt: string
    daily?: { limit: number; remaining: number; resets: string; staleAt: string }
    models: string[]
    percent?: number
  }[]
  usageScope?: "visible-to-key" | "organization"
  usageWindow?: ProviderAccountUsageWindow
}

export interface ProviderAccountResult {
  sourceCapturedAt?: string
  sourceScope?: "account" | "organization"
  account: ProviderAccount
  sections: Record<Exclude<ProviderAccountSection, "access" | "offers">, ProviderAccountSectionStatus> &
    Partial<Record<"access" | "offers", ProviderAccountSectionStatus>>
  sectionErrors: ProviderAccountSectionError[]
  partial: boolean
}

export type AccountResponse = ProviderAccountResult & {
  provenance: Partial<Record<ProviderAccountSection, { access: Access | "snapshot"; scope: Scope; capturedAt: string }>>
}
