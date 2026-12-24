import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ExportEncryptedBackupResultDto,
  ImportEncryptedBackupResultDto,
} from "../../shared/duanju-ipc";
import {
  decryptStoreSecret,
  encryptStoreSecret,
  listAllStoreKvEntries,
  listAssetBankEntries,
  setStoreKv,
} from "./app-store";

const BACKUP_MAGIC = "MUXI_BACKUP_V1";

interface BackupEntry {
  key: string;
  value: string;
  isSecret: boolean;
}

interface BackupPlainPayload {
  magic: string;
  version: number;
  exportedAt: string;
  entries: BackupEntry[];
}

interface BackupFileEnvelope {
  magic: string;
  kdf: "scrypt";
  cipher: "aes-256-gcm";
  saltB64: string;
  ivB64: string;
  tagB64: string;
  dataB64: string;
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
}

function countProvidersFromKv(entries: BackupEntry[]): number {
  const regEntry = entries.find((e) => e.key === "ai_registry_providers_v2");
  if (!regEntry) return 0;
  try {
    const parsed = JSON.parse(regEntry.value);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

/**
 * 导出 AES-256-GCM 口令加密换机迁移包（.muxi-backup）：
 * 将本机 Windows DPAPI 密钥解密后通过用户口令高强度加密封装，
 * 包含全部 AI 中转站/Key、模型路由、通用设置、片尾路径、命名模板与资产库。
 */
export function exportEncryptedBackup(options: {
  passphrase: string;
  filePath: string;
}): ExportEncryptedBackupResultDto {
  const pass = options.passphrase.trim();
  if (pass.length < 4) {
    throw new Error("加密口令至少需要 4 位字符");
  }

  const rawRows = listAllStoreKvEntries();
  const entries: BackupEntry[] = rawRows.map((row) => {
    const isSecret = row.value.startsWith("dpapi:") || row.value.startsWith("b64:");
    return {
      key: row.key,
      value: isSecret ? decryptStoreSecret(row.value) : row.value,
      isSecret,
    };
  });

  const payload: BackupPlainPayload = {
    magic: BACKUP_MAGIC,
    version: 1,
    exportedAt: new Date().toISOString(),
    entries,
  };

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(pass, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  const envelope: BackupFileEnvelope = {
    magic: BACKUP_MAGIC,
    kdf: "scrypt",
    cipher: "aes-256-gcm",
    saltB64: salt.toString("base64"),
    ivB64: iv.toString("base64"),
    tagB64: tag.toString("base64"),
    dataB64: encrypted.toString("base64"),
  };

  const outPath = path.resolve(options.filePath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const serialized = JSON.stringify(envelope, null, 2);
  fs.writeFileSync(outPath, serialized, "utf8");

  return {
    filePath: outPath,
    providerCount: countProvidersFromKv(entries),
    assetCount: listAssetBankEntries().length,
    kvCount: entries.length,
    sizeBytes: Buffer.byteLength(serialized, "utf8"),
  };
}

/**
 * 导入 AES-256-GCM 换机迁移包，解密后使用新电脑本机 Windows DPAPI 重新加密落盘。
 */
export function importEncryptedBackup(options: {
  passphrase: string;
  filePath: string;
}): ImportEncryptedBackupResultDto {
  const pass = options.passphrase.trim();
  if (pass.length < 4) {
    throw new Error("请输入至少 4 位的迁移解密口令");
  }
  const inPath = path.resolve(options.filePath);
  if (!fs.existsSync(inPath)) {
    throw new Error("找不到指定的迁移备份文件");
  }

  let envelope: BackupFileEnvelope;
  try {
    envelope = JSON.parse(fs.readFileSync(inPath, "utf8")) as BackupFileEnvelope;
  } catch {
    throw new Error("迁移备份文件格式无效，不是合法的 .muxi-backup 文件");
  }

  if (envelope?.magic !== BACKUP_MAGIC || envelope.cipher !== "aes-256-gcm") {
    throw new Error("不支持的迁移备份文件版本或格式");
  }

  let plainJson = "";
  try {
    const salt = Buffer.from(envelope.saltB64, "base64");
    const iv = Buffer.from(envelope.ivB64, "base64");
    const tag = Buffer.from(envelope.tagB64, "base64");
    const data = Buffer.from(envelope.dataB64, "base64");
    const key = deriveKey(pass, salt);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    plainJson = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("迁移口令不正确或备份文件已损坏（解密校验失败）");
  }

  const payload = JSON.parse(plainJson) as BackupPlainPayload;
  if (!payload || payload.magic !== BACKUP_MAGIC || !Array.isArray(payload.entries)) {
    throw new Error("迁移备份内容结构异常");
  }

  for (const entry of payload.entries) {
    if (!entry?.key || typeof entry.value !== "string") continue;
    const storedVal = entry.isSecret ? encryptStoreSecret(entry.value) : entry.value;
    setStoreKv(entry.key, storedVal);
  }

  return {
    providerCount: countProvidersFromKv(payload.entries),
    assetCount: listAssetBankEntries().length,
    kvCount: payload.entries.length,
    settingsRestored: true,
  };
}
