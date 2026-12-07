import { describe, expect, test } from "bun:test";
import {
  validateContactInput,
  validateCompanyInput,
  validateDomain,
  contactCacheKey,
  companyCacheKey,
} from "../src/validate.ts";
import { ZoomInfoExtensionError, ZOOMINFO_ERROR_CODE } from "../src/errors.ts";

describe("validateContactInput", () => {
  test("accepts firstName + lastName + company", () => {
    const result = validateContactInput({ firstName: "Alex", lastName: "Chen", company: "Acme Corp" });
    expect(result.firstName).toBe("Alex");
    expect(result.company).toBe("Acme Corp");
  });

  test("accepts email-only input", () => {
    const result = validateContactInput({ email: "ALEX@ACME.COM" });
    expect(result.email).toBe("alex@acme.com");
  });

  test("normalises email to lowercase", () => {
    const result = validateContactInput({ email: "USER@Example.COM" });
    expect(result.email).toBe("user@example.com");
  });

  test("trims names", () => {
    const result = validateContactInput({ firstName: "  Alex  ", lastName: "  Chen  ", company: "Acme" });
    expect(result.firstName).toBe("Alex");
    expect(result.lastName).toBe("Chen");
  });

  test("throws MISSING_REQUIRED_FIELD for empty input", () => {
    let err: ZoomInfoExtensionError | null = null;
    try { validateContactInput({}); } catch (e) { err = e as ZoomInfoExtensionError; }
    expect(err?.code).toBe(ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD);
  });

  test("throws MISSING_REQUIRED_FIELD for name without company", () => {
    let err: ZoomInfoExtensionError | null = null;
    try { validateContactInput({ firstName: "Alex", lastName: "Chen" }); } catch (e) { err = e as ZoomInfoExtensionError; }
    expect(err?.code).toBe(ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD);
  });
});

describe("validateCompanyInput", () => {
  test("accepts domain-only", () => {
    const result = validateCompanyInput({ domain: "WWW.ACME.COM" });
    expect(result.domain).toBe("acme.com");
  });

  test("accepts name-only", () => {
    const result = validateCompanyInput({ name: "Acme Corp" });
    expect(result.name).toBe("Acme Corp");
  });

  test("strips www from domain", () => {
    const result = validateCompanyInput({ domain: "www.acme.com" });
    expect(result.domain).toBe("acme.com");
  });

  test("throws MISSING_REQUIRED_FIELD for empty input", () => {
    let err: ZoomInfoExtensionError | null = null;
    try { validateCompanyInput({}); } catch (e) { err = e as ZoomInfoExtensionError; }
    expect(err?.code).toBe(ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD);
  });

  test("throws MISSING_REQUIRED_FIELD for invalid domain format", () => {
    let err: ZoomInfoExtensionError | null = null;
    try { validateCompanyInput({ domain: "not a domain!" }); } catch (e) { err = e as ZoomInfoExtensionError; }
    expect(err?.code).toBe(ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD);
  });
});

describe("validateDomain", () => {
  test("normalises valid domain", () => {
    expect(validateDomain("WWW.ACME.COM")).toBe("acme.com");
    expect(validateDomain("acme.com")).toBe("acme.com");
  });

  test("throws for invalid domain", () => {
    let err: ZoomInfoExtensionError | null = null;
    try { validateDomain("not a domain!"); } catch (e) { err = e as ZoomInfoExtensionError; }
    expect(err?.code).toBe(ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD);
  });
});

describe("contactCacheKey", () => {
  test("uses email key when email present", () => {
    expect(contactCacheKey({ email: "user@acme.com" })).toBe("contact:e:user@acme.com");
  });

  test("uses name+company key when no email", () => {
    const key = contactCacheKey({ firstName: "Alex", lastName: "Chen", company: "Acme" });
    expect(key).toMatch(/^contact:n:/);
    expect(key).toContain("alex");
    expect(key).toContain("chen");
    expect(key).toContain("acme");
  });

  test("is case-insensitive for name+company", () => {
    const k1 = contactCacheKey({ firstName: "ALEX", lastName: "CHEN", company: "ACME" });
    const k2 = contactCacheKey({ firstName: "alex", lastName: "chen", company: "acme" });
    expect(k1).toBe(k2);
  });
});

describe("companyCacheKey", () => {
  test("uses domain key when domain present", () => {
    expect(companyCacheKey({ domain: "acme.com" })).toBe("company:d:acme.com");
  });

  test("uses name key when no domain", () => {
    const key = companyCacheKey({ name: "Acme Corp" });
    expect(key).toBe("company:n:acme corp");
  });
});

describe("error codes", () => {
  test("ZOOMINFO_ENRICHMENT_* prefix on all error codes", () => {
    for (const code of Object.values(ZOOMINFO_ERROR_CODE)) {
      expect(code).toMatch(/^ZOOMINFO_ENRICHMENT_/);
    }
  });

  test("ZoomInfoExtensionError carries correct httpStatus", () => {
    const err = new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.RECORD_NOT_FOUND, "test");
    expect(err.httpStatus).toBe(404);
  });

  test("OAUTH_INVALID maps to 403", () => {
    const err = new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.OAUTH_INVALID, "test");
    expect(err.httpStatus).toBe(403);
  });

  test("CREDIT_EXHAUSTED maps to 429", () => {
    const err = new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.CREDIT_EXHAUSTED, "test");
    expect(err.httpStatus).toBe(429);
  });
});
