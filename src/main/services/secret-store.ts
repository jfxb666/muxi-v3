import { safeStorage, app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const SECRET_FILE = "secrets.enc";
const MAX_SECRET_FILE_BYTES = 1024 * 1024;
type SecretMap = Record<string, string>;

export class SecretStoreError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SecretStoreError";
  }
}

function secretsPath(): string {
  return path.join(app.getPath("userData"), SECRET_FILE);
}

function validateSecretMap(value: unknown): SecretMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SecretStoreError("密钥存储文件结构无效");
  }
  const result: SecretMap = Object.create(null) as SecretMap;
  for (const [providerId, apiKey] of Object.entries(value)) {
    if (!providerId.trim() || typeof apiKey !== "string" || !apiKey.trim()) {
      throw new SecretStoreError("密钥存储文件包含无效记录");
    }
    result[providerId] = apiKey;
  }
  return result;
}

function loadSecrets(): SecretMap {
  const file = secretsPath();
  if (!fs.existsSync(file)) return {};
  let encrypted: Buffer;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SECRET_FILE_BYTES) {
      throw new SecretStoreError("密钥存储文件大小或类型异常；原文件已保留");
    }
    encrypted = fs.readFileSync(file);
  } catch (error) {
    if (error instanceof SecretStoreError) throw error;
    throw new SecretStoreError("无法读取密钥存储文件；原文件已保留", { cause: error });
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new SecretStoreError("系统加密存储当前不可用，无法安全读取已有 API Key；请勿覆盖密钥文件");
  }
  let decrypted: string;
  try {
    decrypted = safeStorage.decryptString(encrypted);
  } catch (error) {
    throw new SecretStoreError("API Key 加密文件无法解密；原文件已保留，请检查当前系统用户和加密环境", { cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decrypted);
  } catch (error) {
    throw new SecretStoreError("API Key 加密文件内容损坏，无法解析；原文件已保留", { cause: error });
  }
  return validateSecretMap(parsed);
}

function saveSecrets(secrets: SecretMap): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new SecretStoreError("系统加密存储不可用，无法保存 API Key");
  }
  const file = secretsPath();
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true });
  const encrypted = safeStorage.encryptString(JSON.stringify(secrets));
  const tempFile = path.join(directory, `.secrets.enc.${process.pid}.${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(tempFile, "wx", 0o600);
    fs.writeFileSync(fd, encrypted);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempFile, file);
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* best-effort cleanup */ }
    }
    try { fs.unlinkSync(tempFile); } catch { /* temp file may not exist */ }
    throw new SecretStoreError("API Key 加密文件写入失败；原密钥文件已尽可能保留", { cause: error });
  }
}

export function setSecret(providerId: string, apiKey: string): void {
  if (!providerId.trim() || !apiKey.trim()) throw new SecretStoreError("Provider ID 和 API Key 不能为空");
  const secrets = loadSecrets();
  secrets[providerId] = apiKey;
  saveSecrets(secrets);
}

export function getSecret(providerId: string): string | null {
  return loadSecrets()[providerId] ?? null;
}

export function deleteSecret(providerId: string): void {
  const secrets = loadSecrets();
  if (!Object.prototype.hasOwnProperty.call(secrets, providerId)) return;
  delete secrets[providerId];
  saveSecrets(secrets);
}

export function hasSecret(providerId: string): boolean {
  return Object.prototype.hasOwnProperty.call(loadSecrets(), providerId);
}
