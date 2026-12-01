import { mkdir, mkdtemp } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalDatabaseComponent } from "../src/local-database-component.js";
import { InsecureDerivedKeyProvider } from "../src/security/index.js";
import { LocalSecurityComponent } from "../src/security/local-security-component.js";
import {
  enrollAndroidDeviceFromProvision,
  type AndroidNativeCentralDeps,
} from "../src/android/android-commercial-native-composition.js";
import type { ServiceConfig } from "../src/config.js";

const directories: string[] = [];
afterEach(() => {
  for (const value of directories.splice(0)) rmSync(value, { recursive: true, force: true });
});

const binding = {
  tenantId: "018f0000-0000-7000-8000-000000000001",
  companyId: "018f0000-0000-7000-8000-000000000002",
  installationId: "018f0000-0000-7000-8000-000000000003",
  deviceId: "018f0000-0000-7000-8000-000000000004",
};

describe("enrollAndroidDeviceFromProvision", () => {
  it("fail-closes without Android commercial provision / HTTPS Central", async () => {
    const dir = await mkdtemp(join(tmpdir(), "android-enroll-https-"));
    directories.push(dir);
    const dataDir = join(dir, "data");
    const securityDir = join(dir, "security");
    await mkdir(dataDir, { recursive: true });
    await mkdir(securityDir, { recursive: true });
    const database = new LocalDatabaseComponent(dataDir);
    await database.start();
    const keys = new InsecureDerivedKeyProvider(securityDir);
    const security = new LocalSecurityComponent(
      database,
      { installationId: binding.installationId, deviceId: binding.deviceId },
      keys,
      securityDir,
    );
    await security.start();

    const base = {
      data_directory: dataDir,
      installation_id: binding.installationId,
      device_id: binding.deviceId,
      tenant_id: binding.tenantId,
      company_id: binding.companyId,
      branch_id: "018f0000-0000-7000-8000-000000000005",
      service_version: "1.0.0",
      protocol_min: "1.0.0",
      protocol_max: "1.0.0",
    };

    await expect(
      enrollAndroidDeviceFromProvision({
        config: { ...base } as ServiceConfig,
        database,
        security,
        keyProvider: keys,
        securityDirectory: securityDir,
        now: () => new Date(),
      }),
    ).rejects.toThrow("ANDROID_COMMERCIAL_PROVISION_REQUIRED");

    await expect(
      enrollAndroidDeviceFromProvision({
        config: {
          ...base,
          central_base_url: "http://127.0.0.1:8443",
          android_commercial_provision_file: join(dir, "missing.json"),
        } as ServiceConfig,
        database,
        security,
        keyProvider: keys,
        securityDirectory: securityDir,
        now: () => new Date(),
      } satisfies AndroidNativeCentralDeps),
    ).rejects.toThrow();

    await security.stop();
    await database.stop();
  });
});
