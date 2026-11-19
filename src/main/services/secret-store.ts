import { safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { app } from "electron";

const SECRET_FILE = "secrets.enc";

function secretsPath(): string {
  return path.join(app.getPath("userData"), SECRET_FILE);
}

type SecretMap = Record<string, string>;

function loadSecrets(): SecretMap {
  const file = secretsPath();
  if (!fs.existsSync(file)) return {};
  try {
    const decrypted = safeStorage.decryptString(fs.readFileSync(file));
    return JSON.parse(decrypted) as SecretMap;
  } catch {
    return {};
  }
}

function saveSecrets(secrets: SecretMap): void {
  const file = secretsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("系统加密存储不可用，无法保存 API Key");
  }
  fs.writeFileSync(file, safeStorage.encryptString(JSON.stringify(secrets)));
}

export function setSecret(providerId: string, apiKey: string): void {
  const secrets = loadSecrets();
  secrets[providerId] = apiKey;
  saveSecrets(secrets);
}

export function getSecret(providerId: string): string | null {
  return loadSecrets()[providerId] ?? null;
}

export function deleteSecret(providerId: string): void {
  const secrets = loadSecrets();
  delete secrets[providerId];
  saveSecrets(secrets);
}

export function hasSecret(providerId: string): boolean {
  return providerId in loadSecrets();
}
