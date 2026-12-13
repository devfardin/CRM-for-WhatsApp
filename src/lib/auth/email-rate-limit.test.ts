import { describe, expect, it } from "vitest";
import { isEmailRateLimitError } from "./email-rate-limit";

describe("isEmailRateLimitError", () => {
  it("detects Supabase's over_email_send_rate_limit code", () => {
    expect(
      isEmailRateLimitError({ code: "over_email_send_rate_limit", status: 429, message: "x" })
    ).toBe(true);
  });

  it("detects a bare 429 response", () => {
    expect(isEmailRateLimitError({ status: 429, message: "slow down" })).toBe(true);
  });

  it("detects the raw 'email rate limit exceeded' message", () => {
    expect(isEmailRateLimitError({ message: "email rate limit exceeded" })).toBe(true);
  });

  it("ignores unrelated errors and empty input", () => {
    expect(isEmailRateLimitError({ code: "email_exists", status: 422, message: "User already registered" })).toBe(false);
    expect(isEmailRateLimitError(null)).toBe(false);
    expect(isEmailRateLimitError(undefined)).toBe(false);
  });
});
