import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const state = vi.hoisted(() => ({
  userData: "",
  encryptionAvailable: true,
}));

vi.mock("electron", () => ({
  app: { getPath: () => state.userData },
  safeStorage: {
    isEncryptionAvailable: () => state.encryptionAvailable,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, "utf8"),
    decryptString: (value: Buffer) => {
      const text = value.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("cannot decrypt");
      return text.slice(4);
    },
  },
}));

import {
  SecretStoreError,
  deleteSecret,
  getSecret,
  hasSecret,
  setSecret,
} from "../src/main/services/secret-store";

let tempRoot = "";

function secretFile(): string {
  return path.join(tempRoot, "secrets.enc");
}

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-secret-store-"));
  state.userData = tempRoot;
  state.encryptionAvailable = true;
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("secret store", () => {
  it("treats a missing file as an empty store", () => {
    expect(getSecret("missing")).toBeNull();
    expect(hasSecret("missing")).toBe(false);
  });

  it("sets, reads and deletes secrets without leaving temp files", () => {
    setSecret("provider-a", "key-a");
    setSecret("provider-b", "key-b");
    expect(getSecret("provider-a")).toBe("key-a");
    expect(getSecret("provider-b")).toBe("key-b");
    expect(hasSecret("provider-a")).toBe(true);

    deleteSecret("provider-a");
    expect(hasSecret("provider-a")).toBe(false);
    expect(getSecret("provider-b")).toBe("key-b");
    expect(fs.readdirSync(tempRoot).filter((name) => name.endsWith(".tmp"))).toHaveLength(0);
  });

  it("fails closed and preserves the original file when decryption fails", () => {
    const original = Buffer.from("not-decryptable");
    fs.writeFileSync(secretFile(), original);
    expect(() => getSecret("provider-a")).toThrow(SecretStoreError);
    expect(() => hasSecret("provider-a")).toThrow(/无法解密/);
    expect(fs.readFileSync(secretFile())).toEqual(original);
  });

  it("fails closed on malformed JSON or invalid records", () => {
    fs.writeFileSync(secretFile(), Buffer.from("enc:not-json"));
    expect(() => getSecret("provider-a")).toThrow(/内容损坏/);

    fs.writeFileSync(secretFile(), Buffer.from('enc:{"provider-a":""}'));
    expect(() => getSecret("provider-a")).toThrow(/无效记录/);
  });

  it("rejects oversized or non-file secret paths", () => {
    fs.writeFileSync(secretFile(), Buffer.alloc(1024 * 1024 + 1, 1));
    expect(() => getSecret("provider-a")).toThrow(/大小或类型异常/);
  });

  it("refuses to read or write when OS encryption is unavailable", () => {
    state.encryptionAvailable = false;
    expect(() => setSecret("provider-a", "key-a")).toThrow(/系统加密存储不可用/);

    state.encryptionAvailable = true;
    setSecret("provider-a", "key-a");
    state.encryptionAvailable = false;
    expect(() => getSecret("provider-a")).toThrow(/系统加密存储当前不可用/);
  });
});
