import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AiService } from "../../src/platform/ai/ai.service";
import { ScanService } from "../../src/platform/ai/scan.service";
import type { CatalogService } from "../../src/platform/catalog/public-api";
import {
  closePools,
  createTenant,
  pool,
  type TenantFixture,
} from "../support/db";
import { asUser, closeDatabase } from "../support/engine";

/**
 * Scan to fill: the per-service switch (admins only), and how the AI's answer becomes
 * values: only fields the requester fills, only values that fit the field, and auto-send
 * only when everything read is sure. The AI and the catalog are stubs: no key, no network.
 */
describe("scan to fill", () => {
  let t: TenantFixture;
  const field = (key: string, type: string, extra: object = {}) => ({
    key,
    type,
    label: { en: key },
    required: false,
    readOnly: false,
    config: {},
    ...extra,
  });
  const form = {
    fields: [
      field("supplier", "text", { required: true }),
      field("invoiceDate", "date"),
      field("total", "number", { required: true }),
      field("currency", "select", {
        config: {
          options: [
            { value: "aed", label: { en: "AED" } },
            { value: "sar", label: { en: "SAR" } },
          ],
        },
      }),
      field("employee", "text", { prefill: "displayName" }),
      field("files", "attachment"),
    ],
  };
  const catalog = {
    getVisible: async () => ({ name: "Supplier invoice", form }),
  } as unknown as CatalogService;
  const pdf = Buffer.from("%PDF-1.4 test");
  const admin = { roles: ["studio.admin"] };

  const service = (
    answer: Record<string, unknown>,
    seen?: { schema?: Record<string, unknown> },
  ) => {
    const ai = new AiService();
    ai.status = async () => ({
      provider: "anthropic",
      ready: true,
      available: { anthropic: true, azure_openai: false },
      version: 1,
    });
    ai.json = (async (o: { schema: Record<string, unknown> }) => {
      if (seen) seen.schema = o.schema;
      return answer;
    }) as AiService["json"];
    return new ScanService(ai, catalog);
  };
  const read = (
    value: unknown,
    confidence: number,
    quote: string | null = null,
  ) => ({ value, confidence, quote });

  beforeAll(async () => {
    t = await createTenant("aiscan");
    await pool("app_migrator").query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid, reason) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '30 days'), 'test')`,
      [t.tenantId, t.bob],
    );
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it("is off per service until a tenant-wide admin turns it on", async () => {
    const s = service({});
    await expect(
      asUser(t, t.alice, () => s.scan("invoice", "application/pdf", pdf, "en")),
    ).rejects.toMatchObject({ response: { code: "scan_off" } });
    await expect(
      asUser(t, t.alice, () =>
        s.setSettings("invoice", {
          enabled: true,
          autoSend: false,
          version: 0,
        }),
      ),
    ).rejects.toMatchObject({
      response: { code: "settings_admin_required" },
    });
    const on = await asUser(
      t,
      t.bob,
      () =>
        s.setSettings("invoice", {
          enabled: true,
          autoSend: false,
          version: 0,
        }),
      admin,
    );
    expect(on).toMatchObject({
      enabled: true,
      autoSend: false,
      aiReady: true,
      version: 1,
    });
    await expect(
      asUser(
        t,
        t.bob,
        () =>
          s.setSettings("invoice", {
            enabled: true,
            autoSend: true,
            version: 0,
          }),
        admin,
      ),
    ).rejects.toMatchObject({
      response: { code: "stale_version" },
    });
  });

  it("asks only for fields the requester fills and keeps only values that fit them", async () => {
    const seen: { schema?: Record<string, unknown> } = {};
    const s = service(
      {
        supplier: read(
          "Gulf Fresh Seafood Trading LLC",
          0.98,
          "Gulf Fresh Seafood Trading LLC",
        ),
        invoiceDate: read("03/12/2026", 0.9),
        total: read("19,320.00", 0.97),
        currency: read("usd", 0.8),
      },
      seen,
    );
    const r = await asUser(t, t.alice, () =>
      s.scan("invoice", "application/pdf", pdf, "en"),
    );
    expect(
      Object.keys((seen.schema as { properties: object }).properties),
    ).toEqual(["supplier", "invoiceDate", "total", "currency"]);
    expect(r.asked).toBe(4);
    expect(r.fields).toEqual({
      supplier: {
        value: "Gulf Fresh Seafood Trading LLC",
        confidence: 0.98,
        quote: "Gulf Fresh Seafood Trading LLC",
      },
      total: { value: 19320, confidence: 0.97, quote: null },
    });
    await expect(
      asUser(t, t.alice, () => s.scan("invoice", "text/html", pdf, "en")),
    ).rejects.toMatchObject({ response: { code: "scan_type" } });
  });

  it("sends by itself only when the service allows it and every value read is sure", async () => {
    await asUser(
      t,
      t.bob,
      () =>
        service({}).setSettings("invoice", {
          enabled: true,
          autoSend: true,
          version: 1,
        }),
      admin,
    );
    const sure = await asUser(t, t.alice, () =>
      service({
        supplier: read("Gulf Fresh", 0.97),
        invoiceDate: read(null, 0),
        total: read(19320, 0.95),
        currency: read("aed", 0.93),
      }).scan("invoice", "image/png", pdf, "en"),
    );
    expect(sure.autoSend).toBe(true);
    const unsure = await asUser(t, t.alice, () =>
      service({
        supplier: read("Gulf Fresh", 0.97),
        invoiceDate: read("2027-01-02", 0.61),
        total: read(19320, 0.95),
        currency: read(null, 0),
      }).scan("invoice", "image/png", pdf, "en"),
    );
    expect(unsure.autoSend).toBe(false);
    expect(unsure.fields.invoiceDate).toMatchObject({
      value: "2027-01-02",
      confidence: 0.61,
    });
    const missing = await asUser(t, t.alice, () =>
      service({
        supplier: read("Gulf Fresh", 0.99),
        invoiceDate: read(null, 0),
        total: read(null, 0),
        currency: read(null, 0),
      }).scan("invoice", "image/png", pdf, "en"),
    );
    expect(missing.autoSend).toBe(false);
  });
});
