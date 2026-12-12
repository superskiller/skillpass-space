import { getActiveUiLang, translatePair } from "../i18n/I18nContext";

interface ZkBackupEnvelope {
  format: "skillpass-zk-backup-v1";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  cipher: "AES-256-GCM";
  created_at: string;
  salt_b64: string;
  iv_b64: string;
  ct_b64: string;
}

const PBKDF2_ITERATIONS = 250_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "WebCrypto (crypto.subtle) nem érhető el ebben a környezetben.",
        "WebCrypto (crypto.subtle) is unavailable in this environment."
      )
    );
  }
  const encoder = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const saltBuf = new Uint8Array(salt).buffer;
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBuf,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptJsonWithPassphrase(
  payload: unknown,
  passphrase: string
): Promise<string> {
  const cleanPass = passphrase.trim();
  if (cleanPass.length < 6) {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "Adj meg legalább 6 karakteres jelszót a Zero-Knowledge titkosításhoz.",
        "Enter a passphrase of at least 6 characters for Zero-Knowledge encryption."
      )
    );
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(cleanPass, salt);
  const plainBytes = new TextEncoder().encode(JSON.stringify(payload));
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plainBytes
  );

  const envelope: ZkBackupEnvelope = {
    format: "skillpass-zk-backup-v1",
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    cipher: "AES-256-GCM",
    created_at: new Date().toISOString(),
    salt_b64: bytesToBase64(salt),
    iv_b64: bytesToBase64(iv),
    ct_b64: bytesToBase64(new Uint8Array(encryptedBuf)),
  };
  return JSON.stringify(envelope, null, 2);
}

export async function decryptJsonWithPassphrase<T>(
  rawText: string,
  passphrase: string
): Promise<T> {
  const cleanPass = passphrase.trim();
  if (!cleanPass) {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "Add meg a visszafejtési jelszót.",
        "Enter the decryption passphrase."
      )
    );
  }

  let env: Partial<ZkBackupEnvelope>;
  try {
    env = JSON.parse(rawText) as Partial<ZkBackupEnvelope>;
  } catch {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "Érvénytelen JSON mentési fájl.",
        "Invalid JSON backup file."
      )
    );
  }

  if (
    env.format !== "skillpass-zk-backup-v1" ||
    env.cipher !== "AES-256-GCM" ||
    !env.salt_b64 ||
    !env.iv_b64 ||
    !env.ct_b64
  ) {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "Nem felismert SkillPass Zero-Knowledge mentési formátum.",
        "Unrecognized SkillPass Zero-Knowledge backup format."
      )
    );
  }

  try {
    const salt = base64ToBytes(env.salt_b64);
    const iv = base64ToBytes(env.iv_b64);
    const ct = base64ToBytes(env.ct_b64);
    const key = await deriveAesKey(cleanPass, salt);
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(iv) },
      key,
      new Uint8Array(ct)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
  } catch {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "Sikertelen visszafejtés — ellenőrizd a jelszót.",
        "Decryption failed — check your passphrase."
      )
    );
  }
}
