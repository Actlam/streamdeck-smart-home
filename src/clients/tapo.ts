import { execFileSync } from "node:child_process";
import {
  ECDH,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  pbkdf2Sync,
  randomBytes,
  randomUUID,
  type CipherCCMTypes,
} from "node:crypto";
import { request as httpRequest } from "node:http";
import { networkInterfaces } from "node:os";

const TPLINK_CLOUD_URL = "https://wap.tplinkcloud.com/";

export interface TapoCloudDevice {
  deviceId: string;
  deviceName: string;
  alias: string;
  deviceModel: string;
  deviceType: string;
  deviceMac: string;
  fwVer: string;
  appServerUrl?: string;
  status: number;
}

export interface TapoLocalDeviceInfo {
  device_id: string;
  model: string;
  nickname: string;
  ssid: string;
  ip: string;
  mac: string;
  fw_ver: string;
  device_on: boolean;
  brightness?: number;
  hue?: number;
  saturation?: number;
  color_temp?: number;
  protocol?: "tpap" | "klap";
  [key: string]: unknown;
}

export interface HsvColor {
  hue: number;
  saturation: number;
  value: number;
}

function hashBuf(alg: string, ...chunks: Buffer[]): Buffer {
  return createHash(alg).update(Buffer.concat(chunks)).digest();
}

function hashHex(alg: string, text: string): string {
  return createHash(alg).update(text, "utf8").digest("hex");
}

function hkdfBuf(alg: string, ikm: Buffer, salt: Buffer | string, info: string, len: number): Buffer {
  return Buffer.from(hkdfSync(alg, ikm, salt, info, len));
}

function xorBuf(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = a[i]! ^ b[i]!;
  }
  return out;
}

function decodeBase64IfPossible(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    return "";
  }
  try {
    return Buffer.from(value, "base64").toString("utf8");
  } catch {
    return value;
  }
}

export function kelvinToApproxHsv(kelvin: number): { hue: number; saturation: number } {
  const k = Math.max(2700, Math.min(6500, Math.round(kelvin)));
  if (k <= 4000) {
    // 2700K (Hue 28, Sat 72%) -> 4000K (Hue 32, Sat 35%)
    const t = (k - 2700) / (4000 - 2700);
    return {
      hue: Math.round(28 + (32 - 28) * t),
      saturation: Math.round(72 + (35 - 72) * t),
    };
  }
  if (k <= 5500) {
    // 4000K (Hue 32, Sat 35%) -> 5500K (Hue 36, Sat 8%)
    const t = (k - 4000) / (5500 - 4000);
    return {
      hue: Math.round(32 + (36 - 32) * t),
      saturation: Math.round(35 + (8 - 35) * t),
    };
  }
  // 5500K (Sat 8% warm) -> 6500K (Hue 208, Sat 10% cool daylight)
  const t = (k - 5500) / (6500 - 5500);
  return {
    hue: t < 0.35 ? 36 : 208,
    saturation: Math.round(t < 0.35 ? 8 * (1 - t / 0.35) : 10 * ((t - 0.35) / 0.65)),
  };
}

export function hexToHsv(hex: string): HsvColor {
  const match = /^#?([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex.trim());
  if (!match) {
    throw new Error(`HEX カラー形式が不正です: "${hex}"（例: "#FF8800"）`);
  }

  const r = Number.parseInt(match[1]!, 16) / 255;
  const g = Number.parseInt(match[2]!, 16) / 255;
  const b = Number.parseInt(match[3]!, 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    h = Math.round(h * 60);
    if (h < 0) {
      h += 360;
    }
  }

  const s = max === 0 ? 0 : Math.round((delta / max) * 100);
  const v = Math.round(max * 100);

  return {
    hue: h % 360,
    saturation: s,
    value: Math.max(1, v),
  };
}

export async function listTapoCloudDevices(
  email: string,
  password: string,
): Promise<TapoCloudDevice[]> {
  const loginRes = await fetch(TPLINK_CLOUD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      method: "login",
      params: {
        appType: "Tapo_Android",
        cloudUserName: email.trim(),
        cloudPassword: password,
        terminalUUID: randomUUID(),
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const loginJson = (await loginRes.json()) as {
    error_code: number;
    msg?: string;
    result?: { token: string; appServerUrl?: string };
  };

  if (loginJson.error_code !== 0 || !loginJson.result?.token) {
    throw new Error(
      `TP-Link Cloud ログイン失敗 (error_code=${loginJson.error_code}): ${loginJson.msg ?? "認証情報を確認してください"}`,
    );
  }

  const serverUrl = loginJson.result.appServerUrl || TPLINK_CLOUD_URL;
  const listUrl = new URL(serverUrl);
  listUrl.searchParams.set("token", loginJson.result.token);

  const listRes = await fetch(listUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: "getDeviceList" }),
    signal: AbortSignal.timeout(10_000),
  });

  const listJson = (await listRes.json()) as {
    error_code: number;
    msg?: string;
    result?: { deviceList: Array<Record<string, unknown>> };
  };

  if (listJson.error_code !== 0 || !listJson.result) {
    throw new Error(
      `TP-Link デバイス一覧取得失敗 (error_code=${listJson.error_code}): ${listJson.msg ?? "不明なエラー"}`,
    );
  }

  return listJson.result.deviceList.map((raw) => {
    const rawAlias = String(raw.alias ?? "");
    const decodedAlias =
      /^[A-Za-z0-9+/=]+$/.test(rawAlias) && rawAlias.length % 4 === 0
        ? decodeBase64IfPossible(rawAlias) || rawAlias
        : rawAlias;

    return {
      deviceId: String(raw.deviceId ?? ""),
      deviceName: String(raw.deviceName ?? ""),
      alias: decodedAlias,
      deviceModel: String(raw.deviceModel ?? ""),
      deviceType: String(raw.deviceType ?? ""),
      deviceMac: String(raw.deviceMac ?? ""),
      fwVer: String(raw.fwVer ?? ""),
      appServerUrl: typeof raw.appServerUrl === "string" ? raw.appServerUrl : undefined,
      status: Number(raw.status ?? 0),
    };
  });
}

// ============================================================================
// Low-level HTTP/1.1 POST for Tapo embedded web server (SHIP 2.0)
// ============================================================================
interface RawHttpResponse {
  status: number;
  setCookies: string[];
  body: Buffer;
}

function localTapoPost(
  ip: string,
  path: string,
  body: Buffer,
  options?: { json?: boolean; cookie?: string; timeoutMs?: number },
): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {
      "Content-Type": options?.json ? "application/json" : "application/octet-stream",
      "Content-Length": body.length,
      Connection: "close",
    };
    if (options?.cookie) {
      headers.Cookie = options.cookie;
    }

    const req = httpRequest(
      {
        host: ip,
        port: 80,
        path,
        method: "POST",
        headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const rawSetCookie = res.headers["set-cookie"];
          const setCookies = Array.isArray(rawSetCookie)
            ? rawSetCookie
            : typeof rawSetCookie === "string"
              ? [rawSetCookie]
              : [];
          resolve({
            status: res.statusCode ?? 0,
            setCookies,
            body: Buffer.concat(chunks),
          });
        });
      },
    );

    const timeoutMs = options?.timeoutMs ?? 6_000;
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out (${timeoutMs}ms)`));
    });
    req.on("error", reject);
    req.end(body);
  });
}

interface TapoTransport {
  readonly protocol: "tpap" | "klap";
  send(method: string, params?: Record<string, unknown>): Promise<{ error_code: number; result?: unknown }>;
}

// ============================================================================
// 1. TPAP Transport (SPAKE2+ over P-256 + AEAD, works without Third-Party toggle)
//    Ported from MIT-licensed tapo-lan / raymondlo84/tapo-tpap-client
// ============================================================================
interface EcPoint {
  x: bigint;
  y: bigint;
}

const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_G: EcPoint = {
  x: 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
  y: 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n,
};

function mod(a: bigint, m: bigint = P256_P): bigint {
  return ((a % m) + m) % m;
}

function modInv(a: bigint): bigint {
  let r0 = mod(a);
  let r1 = P256_P;
  let s0 = 1n;
  let s1 = 0n;
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return mod(s0);
}

function ecAdd(p: EcPoint | null, q: EcPoint | null): EcPoint | null {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x && mod(p.y + q.y) === 0n) return null;
  const lambda =
    p.x === q.x
      ? mod((3n * p.x * p.x - 3n) * modInv(2n * p.y))
      : mod((q.y - p.y) * modInv(q.x - p.x));
  const x = mod(lambda * lambda - p.x - q.x);
  return { x, y: mod(lambda * (p.x - x) - p.y) };
}

function ecMul(k: bigint, p: EcPoint): EcPoint {
  let r: EcPoint | null = null;
  let cur: EcPoint | null = p;
  let scalar = mod(k, P256_ORDER);
  for (; scalar > 0n; scalar >>= 1n, cur = ecAdd(cur, cur)) {
    if (scalar & 1n) {
      r = ecAdd(r, cur);
    }
  }
  if (!r) {
    throw new Error("TPAP EC point at infinity");
  }
  return r;
}

function ecNeg(p: EcPoint): EcPoint {
  return { x: p.x, y: mod(-p.y) };
}

function bufToBigInt(b: Buffer): bigint {
  return BigInt("0x" + (b.toString("hex") || "0"));
}

function bigIntToBuf(n: bigint, len: number): Buffer {
  return Buffer.from(n.toString(16).padStart(len * 2, "0"), "hex");
}

function decodePoint(buf: Buffer): EcPoint {
  const uncompressed = ECDH.convertKey(buf, "prime256v1", undefined, undefined, "uncompressed") as Buffer;
  return {
    x: bufToBigInt(uncompressed.subarray(1, 33)),
    y: bufToBigInt(uncompressed.subarray(33, 65)),
  };
}

function encodePoint(p: EcPoint): Buffer {
  return Buffer.concat([Buffer.from([4]), bigIntToBuf(p.x, 32), bigIntToBuf(p.y, 32)]);
}

const SPAKE_M = decodePoint(
  Buffer.from("02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f", "hex"),
);
const SPAKE_N = decodePoint(
  Buffer.from("03d8bbd6c639c62937b04d997f38c3770719c629d7014d49a24b4f98baa1292b49", "hex"),
);

function lenPrefix8(b: Buffer): Buffer {
  const h = Buffer.alloc(8);
  h.writeBigUInt64LE(BigInt(b.length));
  return Buffer.concat([h, b]);
}

function encodeW(w: bigint): Buffer {
  const h = w.toString(16);
  const u = Buffer.from(h.length % 2 ? "0" + h : h, "hex");
  return u.length % 2 && (u[0]! & 0x80) ? Buffer.concat([Buffer.from([0]), u]) : u;
}

function aesCmac(key: Buffer, msg: Buffer): Buffer {
  const alg = `aes-${key.length * 8}-ecb`;
  const encBlock = (b: Buffer): Buffer => {
    const c = createCipheriv(alg, key, null);
    c.setAutoPadding(false);
    return Buffer.concat([c.update(b), c.final()]);
  };
  const dbl = (b: Buffer): Buffer => {
    const o = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) {
      o[i] = ((b[i]! << 1) | (i < 15 ? b[i + 1]! >> 7 : 0)) & 0xff;
    }
    if (b[0]! & 0x80) {
      o[15]! ^= 0x87;
    }
    return o;
  };
  const k1 = dbl(encBlock(Buffer.alloc(16)));
  const k2 = dbl(k1);
  const n = Math.max(1, Math.ceil(msg.length / 16));
  const full = msg.length > 0 && msg.length % 16 === 0;
  const last = Buffer.alloc(16);
  msg.copy(last, 0, (n - 1) * 16);
  if (!full) {
    last[msg.length - (n - 1) * 16] = 0x80;
  }
  let x: Buffer = Buffer.alloc(16);
  for (let i = 0; i < n - 1; i++) {
    x = encBlock(xorBuf(x, msg.subarray(i * 16, i * 16 + 16)));
  }
  return encBlock(xorBuf(x, xorBuf(last, full ? k1 : k2)));
}

const TPAP_CIPHERS: Record<string, { node: CipherCCMTypes; tag: string; keyLen: number }> = {
  aes_128_ccm: { node: "aes-128-ccm", tag: "aes128", keyLen: 16 },
  aes_256_ccm: { node: "aes-256-ccm", tag: "aes256", keyLen: 32 },
  chacha20_poly1305: { node: "chacha20-poly1305" as CipherCCMTypes, tag: "chacha20", keyLen: 32 },
};

interface TpapDiscoverInfo {
  mac?: string;
  tpap_preferred?: boolean;
  tpap?: { pake?: number[] };
}

function buildTpapCredential(
  extra: { type?: string; params?: Record<string, unknown> } | undefined,
  user: string,
  pw: string,
  mac12: string,
): string {
  if (!extra || Object.keys(extra).length === 0) {
    return user ? `${user}/${pw}` : pw;
  }
  const t = String(extra.type ?? "").toLowerCase();
  const p = extra.params ?? {};
  if (t === "password_shadow") {
    const pid = Number(p.passwd_id ?? 0);
    if (pid === 2) return hashHex("sha1", pw);
    if (pid === 3 && user && mac12.length === 12) {
      const colonMac = (mac12.match(/../g) ?? []).join(":").toUpperCase();
      return hashHex("sha1", `${hashHex("md5", user)}_${colonMac}`);
    }
    return pw;
  }
  if (t === "password_sha_with_salt") {
    const name = Number(p.sha_name ?? -1) === 0 ? "admin" : "user";
    try {
      const salt = Buffer.from(String(p.sha_salt ?? ""), "base64").toString("utf8");
      return hashHex("sha256", `${name}${salt}${pw}`);
    } catch {
      return pw;
    }
  }
  return user ? `${user}/${pw}` : pw;
}

export function normalizeMac12(mac: string | undefined): string | null {
  if (!mac) return null;
  const parts = mac
    .trim()
    .split(/[:-]/)
    .filter((p) => p.length > 0);
  if (parts.length === 6 && parts.every((p) => /^[0-9a-fA-F]{1,2}$/.test(p))) {
    return parts.map((p) => p.padStart(2, "0").toLowerCase()).join("");
  }
  const compact = mac.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  return compact.length === 12 ? compact : null;
}

function findIpInArpTable(targetMac12: string): string | null {
  try {
    const out = execFileSync("arp", ["-a"], { encoding: "utf8", timeout: 3_000 });
    for (const line of out.split(/\r?\n/)) {
      const ipMatch = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(line);
      const macMatch = /([0-9a-fA-F]{1,2}(?:[:-][0-9a-fA-F]{1,2}){5})/.exec(line);
      if (ipMatch && macMatch && normalizeMac12(macMatch[1]) === targetMac12) {
        return ipMatch[1]!;
      }
    }
  } catch {
    // ignore if arp unavailable
  }
  return null;
}

function getLocalSubnetPrefixes(): string[] {
  const prefixes = new Set<string>();
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family !== "IPv4" || net.internal) continue;
      if (
        net.address.startsWith("192.168.") ||
        net.address.startsWith("10.") ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(net.address)
      ) {
        const parts = net.address.split(".");
        if (parts.length === 4) {
          prefixes.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
        }
      }
    }
  }
  return [...prefixes];
}

async function discoverTpap(ip: string, timeoutMs = 3_000): Promise<TpapDiscoverInfo | null> {
  try {
    const body = Buffer.from(
      JSON.stringify({ method: "login", params: { sub_method: "discover" } }),
      "utf8",
    );
    const res = await localTapoPost(ip, "/", body, { json: true, timeoutMs });
    if (res.status !== 200) return null;
    const parsed = JSON.parse(res.body.toString("utf8")) as {
      error_code?: number;
      result?: TpapDiscoverInfo;
    };
    return parsed.error_code ? null : (parsed.result ?? null);
  } catch {
    return null;
  }
}

export async function resolveTapoIpOnLocalNetwork(
  targetMac?: string,
): Promise<{ ip: string; mac?: string } | null> {
  const targetMac12 = normalizeMac12(targetMac);
  if (targetMac12) {
    const arpIp = findIpInArpTable(targetMac12);
    if (arpIp) {
      return { ip: arpIp, mac: targetMac12.toUpperCase() };
    }
  }

  for (const prefix of getLocalSubnetPrefixes()) {
    const candidates: string[] = [];
    for (let host = 2; host <= 254; host++) {
      candidates.push(`${prefix}.${host}`);
    }

    const batchSize = 32;
    for (let i = 0; i < candidates.length; i += batchSize) {
      const slice = candidates.slice(i, i + batchSize);
      const results = await Promise.all(
        slice.map(async (ip) => {
          const info = await discoverTpap(ip, 650);
          return info ? { ip, mac12: normalizeMac12(info.mac) } : null;
        }),
      );
      for (const hit of results) {
        if (!hit) continue;
        if (!targetMac12 || hit.mac12 === targetMac12) {
          return {
            ip: hit.ip,
            mac: (hit.mac12 ?? targetMac12 ?? "").toUpperCase() || undefined,
          };
        }
      }
    }
  }

  return null;
}

class TpapTransport implements TapoTransport {
  readonly protocol = "tpap" as const;
  private readonly ip: string;
  private readonly cipherNode: CipherCCMTypes;
  private readonly key: Buffer;
  private readonly nonce: Buffer;
  private readonly session: string;
  private seq: number;

  private constructor(params: {
    ip: string;
    cipherNode: CipherCCMTypes;
    key: Buffer;
    nonce: Buffer;
    session: string;
    seq: number;
  }) {
    this.ip = params.ip;
    this.cipherNode = params.cipherNode;
    this.key = params.key;
    this.nonce = params.nonce;
    this.session = params.session;
    this.seq = params.seq;
  }

  private static async loginCall(
    ip: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const body = Buffer.from(JSON.stringify({ method: "login", params }), "utf8");
    const res = await localTapoPost(ip, "/", body, { json: true, timeoutMs: 10_000 });
    if (res.status !== 200) {
      throw new Error(`TPAP ${String(params.sub_method)}: HTTP ${res.status}`);
    }
    const parsed = JSON.parse(res.body.toString("utf8")) as {
      error_code?: number;
      result?: Record<string, unknown>;
    };
    if (parsed.error_code) {
      throw new Error(`TPAP ${String(params.sub_method)}: error_code=${parsed.error_code}`);
    }
    return parsed.result ?? {};
  }

  static async connect(
    ip: string,
    email: string,
    password: string,
    info: TpapDiscoverInfo | null,
  ): Promise<TpapTransport> {
    const mac = String(info?.mac ?? "").replace(/[-:]/g, "");
    const pake = info?.tpap?.pake ?? [];
    const ptype = pake.includes(0)
      ? "default_userpw"
      : pake.includes(3) && !pake.includes(2)
        ? "shared_token"
        : "userpw";

    const ur = randomBytes(32);
    const reg = await TpapTransport.loginCall(ip, {
      sub_method: "pake_register",
      username: hashHex("md5", "admin"),
      user_random: ur.toString("base64"),
      cipher_suites: [1],
      encryption: ["aes_128_ccm", "chacha20_poly1305", "aes_256_ccm"],
      passcode_type: ptype,
      stok: null,
    });

    const suite = Number(reg.cipher_suites ?? 2);
    const iterations = Number(reg.iterations ?? 10_000);
    const cipherId = String(reg.encryption ?? "aes_128_ccm").toLowerCase().replace(/-/g, "_");
    const cipherSpec = TPAP_CIPHERS[cipherId];
    if (!cipherSpec) {
      throw new Error(`未対応の TPAP 暗号スイートです: ${cipherId}`);
    }

    const hashAlg = [2, 4, 5, 7, 9].includes(suite) ? "sha512" : "sha256";
    const useCmac = suite === 8 || suite === 9;
    const digestLen = hashAlg === "sha512" ? 64 : 32;
    const macLen = useCmac ? 16 : 32;

    const cred = buildTpapCredential(
      reg.extra_crypt as { type?: string; params?: Record<string, unknown> } | undefined,
      email,
      password,
      mac,
    );
    const ab = pbkdf2Sync(
      Buffer.from(cred, "utf8"),
      Buffer.from(String(reg.dev_salt ?? ""), "base64"),
      iterations,
      80,
      "sha256",
    );
    const w = mod(bufToBigInt(ab.subarray(0, 40)), P256_ORDER);
    const h = mod(bufToBigInt(ab.subarray(40)), P256_ORDER);
    const x = (bufToBigInt(randomBytes(32)) % (P256_ORDER - 1n)) + 1n;

    const L = ecAdd(ecMul(x, P256_G), ecMul(w, SPAKE_M));
    if (!L) {
      throw new Error("TPAP SPAKE2+ 鍵生成エラー");
    }
    const R = decodePoint(Buffer.from(String(reg.dev_share ?? ""), "base64"));
    const Rp = ecAdd(R, ecNeg(ecMul(w, SPAKE_N)));
    if (!Rp) {
      throw new Error("TPAP SPAKE2+ 共有点エラー");
    }

    const Lenc = encodePoint(L);
    const Renc = encodePoint(R);
    const ctx = hashBuf(
      hashAlg,
      Buffer.from("PAKE V1", "utf8"),
      ur,
      Buffer.from(String(reg.dev_random ?? ""), "base64"),
    );
    const T = hashBuf(
      hashAlg,
      ...[
        ctx,
        Buffer.alloc(0),
        Buffer.alloc(0),
        encodePoint(SPAKE_M),
        encodePoint(SPAKE_N),
        Lenc,
        Renc,
        encodePoint(ecMul(x, Rp)),
        encodePoint(ecMul(h, Rp)),
        encodeW(w),
      ].map(lenPrefix8),
    );

    const conf = hkdfBuf(hashAlg, T, Buffer.alloc(macLen * 2), "ConfirmationKeys", macLen * 2);
    const shared = hkdfBuf(hashAlg, T, Buffer.alloc(digestLen), "SharedKey", digestLen);
    const macFn = (k: Buffer, d: Buffer): Buffer =>
      useCmac ? aesCmac(k, d) : createHmac(hashAlg, k).update(d).digest();

    const shareRes = await TpapTransport.loginCall(ip, {
      sub_method: "pake_share",
      user_share: Lenc.toString("base64"),
      user_confirm: macFn(conf.subarray(0, macLen), Renc).toString("base64"),
    });

    const expectedDevConfirm = macFn(conf.subarray(macLen), Lenc).toString("base64").toLowerCase();
    if (String(shareRes.dev_confirm ?? "").toLowerCase() !== expectedDevConfirm) {
      throw new Error("TPAP 認証エラー: TAPO_EMAIL または TAPO_PASSWORD が一致しません。");
    }

    const session = String(shareRes.sessionId ?? shareRes.stok ?? "");
    const seq = Number(shareRes.start_seq ?? 1);
    const key = hkdfBuf(
      hashAlg,
      shared,
      `tp-kdf-salt-${cipherSpec.tag}-key`,
      `tp-kdf-info-${cipherSpec.tag}-key`,
      cipherSpec.keyLen,
    );
    const nonce = hkdfBuf(
      hashAlg,
      shared,
      `tp-kdf-salt-${cipherSpec.tag}-iv`,
      `tp-kdf-info-${cipherSpec.tag}-iv`,
      12,
    );

    return new TpapTransport({
      ip,
      cipherNode: cipherSpec.node,
      key,
      nonce,
      session,
      seq,
    });
  }

  private aeadEncrypt(seq: number, plain: Buffer): Buffer {
    const iv = Buffer.from(this.nonce);
    iv.writeUInt32BE(seq >>> 0, 8);
    const cipher = createCipheriv(this.cipherNode, this.key, iv, {
      authTagLength: 16,
    } as never);
    return Buffer.concat([
      cipher.update(plain),
      cipher.final(),
      (cipher as unknown as { getAuthTag(): Buffer }).getAuthTag(),
    ]);
  }

  private aeadDecrypt(seq: number, data: Buffer): Buffer {
    const iv = Buffer.from(this.nonce);
    iv.writeUInt32BE(seq >>> 0, 8);
    const ciphertext = data.subarray(0, -16);
    const tag = data.subarray(-16);
    const decipher = createDecipheriv(this.cipherNode, this.key, iv, {
      authTagLength: 16,
    } as never);
    (decipher as unknown as { setAuthTag(t: Buffer): void }).setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  async send(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<{ error_code: number; result?: unknown }> {
    const seqBuf = Buffer.alloc(4);
    seqBuf.writeUInt32BE(this.seq >>> 0, 0);
    const payload = Buffer.from(JSON.stringify({ method, params: params ?? {} }), "utf8");
    const encrypted = this.aeadEncrypt(this.seq, payload);

    const res = await localTapoPost(
      this.ip,
      `/stok=${this.session}/ds`,
      Buffer.concat([seqBuf, encrypted]),
      { timeoutMs: 8_000 },
    );

    if (res.status !== 200 || res.body.length < 20) {
      throw new Error(`TPAP session HTTP ${res.status}`);
    }

    const respSeq = res.body.readUInt32BE(0);
    const plain = this.aeadDecrypt(respSeq, res.body.subarray(4));
    this.seq += 1;
    return JSON.parse(plain.toString("utf8")) as { error_code: number; result?: unknown };
  }
}

// ============================================================================
// 2. KLAP Transport (Legacy / Third-Party Compatibility ON)
// ============================================================================
class KlapTransport implements TapoTransport {
  readonly protocol = "klap" as const;
  private readonly ip: string;
  private readonly sessionCookie: string;
  private readonly key: Buffer;
  private readonly ivPrefix: Buffer;
  private readonly sig: Buffer;
  private seq: number;

  private constructor(params: {
    ip: string;
    sessionCookie: string;
    localSeed: Buffer;
    remoteSeed: Buffer;
    authHash: Buffer;
  }) {
    this.ip = params.ip;
    this.sessionCookie = params.sessionCookie;
    const seedMaterial = Buffer.concat([params.localSeed, params.remoteSeed, params.authHash]);
    this.key = hashBuf("sha256", Buffer.from("lsk", "utf8"), seedMaterial).subarray(0, 16);
    const ivFull = hashBuf("sha256", Buffer.from("iv", "utf8"), seedMaterial);
    this.ivPrefix = ivFull.subarray(0, 12);
    this.seq = ivFull.subarray(28, 32).readInt32BE(0);
    this.sig = hashBuf("sha256", Buffer.from("ldk", "utf8"), seedMaterial).subarray(0, 28);
  }

  static async connect(ip: string, email: string, password: string): Promise<KlapTransport> {
    const localSeed = randomBytes(16);
    const h1 = await localTapoPost(ip, "/app/handshake1", localSeed);
    if (h1.status < 200 || h1.status >= 300) {
      throw new Error(`KLAP handshake1 HTTP ${h1.status}`);
    }
    const sessionCookie = (h1.setCookies[0] ?? "").split(";")[0]?.trim() ?? "";
    if (!sessionCookie || h1.body.length < 48) {
      throw new Error("KLAP handshake1 invalid response");
    }

    const remoteSeed = h1.body.subarray(0, 16);
    const serverHash = h1.body.subarray(16, 48);

    const sha1Str = (s: string): Buffer => createHash("sha1").update(s, "utf8").digest();
    const md5Str = (s: string): Buffer => createHash("md5").update(s, "utf8").digest();
    const candidates = [
      hashBuf("sha256", sha1Str(email), sha1Str(password)),
      hashBuf("sha256", sha1Str(email.toLowerCase()), sha1Str(password)),
      createHash("md5").update(Buffer.concat([md5Str(email), md5Str(password)])).digest(),
    ];

    const matched = candidates.find((c) =>
      hashBuf("sha256", localSeed, remoteSeed, c).equals(serverHash),
    );
    if (!matched) {
      throw new Error("KLAP 認証エラー: メールアドレスまたはパスワードが一致しません。");
    }

    const h2Payload = hashBuf("sha256", remoteSeed, localSeed, matched);
    const h2 = await localTapoPost(ip, "/app/handshake2", h2Payload, { cookie: sessionCookie });
    if (h2.status < 200 || h2.status >= 300) {
      throw new Error(`KLAP handshake2 HTTP ${h2.status}`);
    }

    return new KlapTransport({
      ip,
      sessionCookie,
      localSeed,
      remoteSeed,
      authHash: matched,
    });
  }

  async send(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<{ error_code: number; result?: unknown }> {
    this.seq = (this.seq + 1) | 0;
    const seqBuf = Buffer.alloc(4);
    seqBuf.writeInt32BE(this.seq, 0);
    const iv = Buffer.concat([this.ivPrefix, seqBuf]);

    const cipher = createCipheriv("aes-128-cbc", this.key, iv);
    const payloadJson = JSON.stringify({
      method,
      ...(params ? { params } : {}),
      requestTimeMils: Date.now(),
    });
    const ciphertext = Buffer.concat([cipher.update(payloadJson, "utf8"), cipher.final()]);
    const signature = hashBuf("sha256", this.sig, seqBuf, ciphertext);

    const res = await localTapoPost(
      this.ip,
      `/app/request?seq=${this.seq}`,
      Buffer.concat([signature, ciphertext]),
      { cookie: this.sessionCookie },
    );
    if (res.status !== 200 || res.body.length <= 32) {
      throw new Error(`KLAP session HTTP ${res.status}`);
    }

    const decipher = createDecipheriv("aes-128-cbc", this.key, iv);
    const plain = Buffer.concat([decipher.update(res.body.subarray(32)), decipher.final()]);
    return JSON.parse(plain.toString("utf8")) as { error_code: number; result?: unknown };
  }
}

// ============================================================================
// Unified TapoLocalClient with Session Caching & Auto Re-login
// ============================================================================
const SESSION_EXPIRED_CODES = new Set([-1012, -1301, 9999, 1002, 1003]);
const clientCache = new Map<string, TapoLocalClient>();
let lastResolvedTapoIp = "";

export interface TapoConnectOptions {
  mac?: string;
  onIpResolved?: (resolvedIp: string, resolvedMac?: string) => void;
}

function isNetworkUnreachableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /timed out|EHOSTUNREACH|ECONNREFUSED|ENETUNREACH|ECONNRESET|Invalid IP/i.test(msg);
}

export class TapoLocalClient {
  private readonly ip: string;
  private readonly email: string;
  private readonly password: string;
  private transport: TapoTransport | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(ip: string, email: string, password: string) {
    this.ip = ip;
    this.email = email;
    this.password = password;
  }

  private static async connectDirect(
    ip: string,
    email: string,
    password: string,
  ): Promise<TapoLocalClient> {
    const cacheKey = `${ip}|${email}`;
    let client = clientCache.get(cacheKey);
    if (!client) {
      client = new TapoLocalClient(ip, email, password);
      clientCache.set(cacheKey, client);
    }
    await client.ensureConnected();
    return client;
  }

  static async connect(
    ip: string,
    email: string,
    password: string,
    options?: TapoConnectOptions,
  ): Promise<TapoLocalClient> {
    const cleanEmail = email.trim();
    const candidateIp = (lastResolvedTapoIp || ip || "").trim();
    if (!cleanEmail || !password) {
      throw new Error("TAPO_EMAIL と TAPO_PASSWORD が必要です。");
    }

    if (candidateIp) {
      try {
        return await TapoLocalClient.connectDirect(candidateIp, cleanEmail, password);
      } catch (err) {
        if (!isNetworkUnreachableError(err)) {
          throw err;
        }
        // IP 変更の可能性があるためキャッシュを破棄して自動探索へフォールバック
        clientCache.delete(`${candidateIp}|${cleanEmail}`);
        lastResolvedTapoIp = "";
      }
    }

    let targetMac = options?.mac?.trim() || "";
    if (!targetMac) {
      try {
        const cloudDevs = await listTapoCloudDevices(cleanEmail, password);
        const strip =
          cloudDevs.find((d) => /L900|L920|L930/i.test(d.deviceModel)) ?? cloudDevs[0];
        if (strip?.deviceMac) {
          targetMac = strip.deviceMac;
        }
      } catch {
        // continue with MAC-less discovery on local subnet
      }
    }

    const discovered = await resolveTapoIpOnLocalNetwork(targetMac || undefined);
    if (!discovered) {
      throw new Error(
        `Tapo デバイス (${candidateIp || "IP未設定"}) が同じ LAN 内で見つかりませんでした。電源と Wi-Fi 接続を確認してください。`,
      );
    }

    const connected = await TapoLocalClient.connectDirect(discovered.ip, cleanEmail, password);
    lastResolvedTapoIp = discovered.ip;
    options?.onIpResolved?.(discovered.ip, discovered.mac ?? (targetMac || undefined));
    return connected;
  }

  private async establishTransport(): Promise<TapoTransport> {
    const info = await discoverTpap(this.ip);
    if (info?.tpap_preferred) {
      return TpapTransport.connect(this.ip, this.email, this.password, info);
    }

    try {
      return await KlapTransport.connect(this.ip, this.email, this.password);
    } catch {
      return TpapTransport.connect(this.ip, this.email, this.password, info);
    }
  }

  private async ensureConnected(): Promise<void> {
    if (!this.transport) {
      this.transport = await this.establishTransport();
    }
  }

  private request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const run = async (): Promise<T> => {
      if (!this.transport) {
        this.transport = await this.establishTransport();
      }

      let res: { error_code: number; result?: unknown };
      try {
        res = await this.transport.send(method, params);
        if (SESSION_EXPIRED_CODES.has(res.error_code)) {
          throw new Error(`Session expired (${res.error_code})`);
        }
      } catch {
        // セッション切れ時は1回だけ自動再ハンドシェイクしてリトライ
        this.transport = await this.establishTransport();
        res = await this.transport.send(method, params);
      }

      if (res.error_code !== 0) {
        throw new Error(`Tapo デバイスエラー (${method}: error_code=${res.error_code})`);
      }

      return res.result as T;
    };

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async getDeviceInfo(): Promise<TapoLocalDeviceInfo> {
    const raw = await this.request<TapoLocalDeviceInfo>("get_device_info");
    return {
      ...raw,
      nickname: decodeBase64IfPossible(raw.nickname) || String(raw.nickname ?? ""),
      ssid: decodeBase64IfPossible(raw.ssid) || String(raw.ssid ?? ""),
      protocol: this.transport?.protocol,
    };
  }

  async turnOn(): Promise<void> {
    await this.request("set_device_info", { device_on: true });
  }

  async turnOff(): Promise<void> {
    await this.request("set_device_info", { device_on: false });
  }

  async setBrightness(brightness: number): Promise<void> {
    if (!Number.isFinite(brightness) || brightness < 1 || brightness > 100) {
      throw new Error(`明るさは 1〜100 の範囲で指定してください（指定値: ${brightness}）`);
    }
    await this.request("set_device_info", {
      device_on: true,
      brightness: Math.round(brightness),
    });
  }

  async setColorHsv(options: {
    hue: number;
    saturation: number;
    brightness?: number;
  }): Promise<void> {
    const hue = ((Math.round(options.hue) % 360) + 360) % 360;
    const saturation = Math.max(0, Math.min(100, Math.round(options.saturation)));
    const params: Record<string, unknown> = {
      device_on: true,
      hue,
      saturation,
      color_temp: 0,
    };
    if (options.brightness !== undefined) {
      if (!Number.isFinite(options.brightness) || options.brightness < 1 || options.brightness > 100) {
        throw new Error(`明るさは 1〜100 の範囲で指定してください（指定値: ${options.brightness}）`);
      }
      params.brightness = Math.round(options.brightness);
    }
    await this.request("set_device_info", params);
  }

  async setColorHex(hex: string, overrideBrightness?: number): Promise<HsvColor> {
    const hsv = hexToHsv(hex);
    const brightness = overrideBrightness ?? hsv.value;
    await this.setColorHsv({
      hue: hsv.hue,
      saturation: hsv.saturation,
      brightness,
    });
    return { ...hsv, value: brightness };
  }

  async setColorTemperatureApprox(kelvin: number, brightness?: number): Promise<void> {
    const approx = kelvinToApproxHsv(kelvin);
    await this.setColorHsv({
      hue: approx.hue,
      saturation: approx.saturation,
      brightness,
    });
  }
}
