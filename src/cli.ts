import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { NatureRemoClient } from "./clients/nature-remo.ts";
import { SwitchBotClient, type SwitchBotAcMode } from "./clients/switchbot.ts";
import { TapoLocalClient, listTapoCloudDevices } from "./clients/tapo.ts";
import { smartHome } from "./controller.ts";

function printHelp(): void {
  console.log(`streamdeck-smart-home 疎通確認 CLI

使い方:
  npm run check
    設定済みの全サービスに読み取り専用で接続し、デバイス一覧と現在の状態を表示します（実機は動きません）。

  npm run cli -- autofill
    .env に入力されたトークンを使ってデバイス一覧を取得し、照明・エアコンの deviceId 等を .env に自動記入します。

  # 照明プリセット一括適用 (presets.json の定義を照明3台へ送信)
  npm run cli -- preset <work|relax|movie|night|off>

  # SwitchBot (シーリングライト W2612230 / RGBIC フロアライト / 赤外線リモコン)
  npm run cli -- switchbot list
  npm run cli -- switchbot status <deviceId|ceiling|floor>
  npm run cli -- switchbot on <deviceId|ceiling|floor>
  npm run cli -- switchbot off <deviceId|ceiling|floor>
  npm run cli -- switchbot brightness <deviceId|ceiling|floor> <1-100>
  npm run cli -- switchbot temp <deviceId|ceiling|floor> <2700-6500>
  npm run cli -- switchbot color <deviceId|ceiling|floor> <#RRGGBB|R:G:B>
  npm run cli -- switchbot ac <deviceId> <auto|cool|dry|fan|heat> <temp> [on|off]

  # TP-Link Tapo (Tapo L900-5)
  npm run cli -- tapo list
  npm run cli -- tapo info [ip]
  npm run cli -- tapo on [ip]
  npm run cli -- tapo off [ip]
  npm run cli -- tapo brightness <1-100> [ip]
  npm run cli -- tapo color <#RRGGBB> [brightness(1-100)] [ip]

  # Nature Remo (エアコン)
  npm run cli -- remo list
  npm run cli -- remo ac <cool|warm|dry|blow|auto> <temp> [applianceId]
  npm run cli -- remo ac-off [applianceId]
`);
}

function resolveSwitchBotDeviceId(target: string | undefined): string {
  if (!target) {
    throw new Error("対象の deviceId（または ceiling / floor）を指定してください。");
  }
  if (target === "ceiling") {
    const id = process.env.SWITCHBOT_CEILING_LIGHT_ID?.trim();
    if (!id) {
      throw new Error(
        ".env に SWITCHBOT_CEILING_LIGHT_ID が未設定です。先に `npm run check` で deviceId を確認してください。",
      );
    }
    return id;
  }
  if (target === "floor") {
    const id = process.env.SWITCHBOT_FLOOR_LAMP_ID?.trim();
    if (!id) {
      throw new Error(
        ".env に SWITCHBOT_FLOOR_LAMP_ID が未設定です。先に `npm run check` で deviceId を確認してください。",
      );
    }
    return id;
  }
  return target;
}

function getSwitchBotClient(): SwitchBotClient {
  const token = process.env.SWITCHBOT_TOKEN?.trim() ?? "";
  const secret = process.env.SWITCHBOT_SECRET?.trim() ?? "";
  if (!token || !secret) {
    throw new Error(
      ".env に SWITCHBOT_TOKEN と SWITCHBOT_SECRET を設定してください（手順は .env.example を参照）。",
    );
  }
  return new SwitchBotClient({ token, secret });
}

function getTapoCredentials(ipArg?: string): { email: string; password: string; ip: string } {
  const email = process.env.TAPO_EMAIL?.trim() ?? "";
  const password = process.env.TAPO_PASSWORD ?? "";
  const ip = (ipArg ?? process.env.TAPO_DEVICE_IP ?? "").trim();
  if (!email || !password) {
    throw new Error(".env に TAPO_EMAIL と TAPO_PASSWORD を設定してください。");
  }
  return { email, password, ip };
}

function getNatureRemoClient(): NatureRemoClient {
  const token = process.env.NATURE_REMO_TOKEN?.trim() ?? "";
  if (!token) {
    throw new Error(".env に NATURE_REMO_TOKEN を設定してください。");
  }
  return new NatureRemoClient(token);
}

async function resolveNatureRemoAcId(
  client: NatureRemoClient,
  explicitId?: string,
): Promise<string> {
  const candidate = (explicitId ?? process.env.NATURE_REMO_AC_APPLIANCE_ID ?? "").trim();
  if (candidate) {
    return candidate;
  }
  const appliances = await client.listAppliances();
  const ac = appliances.find((a) => a.type === "AC");
  if (!ac) {
    throw new Error("Nature Remo 上に type=AC のエアコン登録が見つかりませんでした。");
  }
  return ac.id;
}

function normalizeMacHex(mac: string): string | null {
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

function lookupIpFromArpCache(targetMac: string): string | null {
  const normalizedTarget = normalizeMacHex(targetMac);
  if (!normalizedTarget) {
    return null;
  }
  try {
    const out = execFileSync("arp", ["-a"], { encoding: "utf8", timeout: 3_000 });
    for (const line of out.split(/\r?\n/)) {
      const ipMatch = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(line);
      const macMatch = /([0-9a-fA-F]{1,2}(?:[:-][0-9a-fA-F]{1,2}){5})/.exec(line);
      if (ipMatch && macMatch && normalizeMacHex(macMatch[1]) === normalizedTarget) {
        return ipMatch[1];
      }
    }
  } catch {
    // ignore if arp command unavailable
  }
  return null;
}

function updateEnvFileValues(envPath: string, updates: Record<string, string>): string[] {
  if (!existsSync(envPath)) {
    return [];
  }
  let content = readFileSync(envPath, "utf8");
  const appliedKeys: string[] = [];

  for (const [key, value] of Object.entries(updates)) {
    if (!value) {
      continue;
    }
    const lineRegex = new RegExp(`^(${key}=)(.*)$`, "m");
    const match = lineRegex.exec(content);
    if (match) {
      if (match[2].trim().length === 0) {
        content = content.replace(lineRegex, `$1${value}`);
        appliedKeys.push(key);
      }
    } else {
      content = `${content.trimEnd()}\n${key}=${value}\n`;
      appliedKeys.push(key);
    }
  }

  if (appliedKeys.length > 0) {
    writeFileSync(envPath, content, "utf8");
  }
  return appliedKeys;
}

async function runAutofill(): Promise<void> {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) {
    throw new Error(".env が見つかりません。先に .env を作成してください。");
  }

  const updates: Record<string, string> = {};

  const sbToken = process.env.SWITCHBOT_TOKEN?.trim();
  const sbSecret = process.env.SWITCHBOT_SECRET?.trim();
  if (sbToken && sbSecret) {
    const sb = new SwitchBotClient({ token: sbToken, secret: sbSecret });
    const { deviceList, infraredRemoteList } = await sb.listDevices();

    const ceiling = deviceList.find((d) => /ceiling/i.test(d.deviceType) || /シーリング/.test(d.deviceName));
    if (ceiling) {
      updates.SWITCHBOT_CEILING_LIGHT_ID = ceiling.deviceId;
      console.log(`✓ シーリングライトを検出: ${ceiling.deviceName} (${ceiling.deviceId})`);
    }

    const floor = deviceList.find(
      (d) => /floor|strip|rgbic/i.test(d.deviceType) || /フロア/.test(d.deviceName),
    );
    if (floor) {
      updates.SWITCHBOT_FLOOR_LAMP_ID = floor.deviceId;
      console.log(`✓ フロアライトを検出: ${floor.deviceName} (${floor.deviceId})`);
    }

    const co2 = deviceList.find(
      (d) => /co2|meter/i.test(d.deviceType) || /CO2/i.test(d.deviceName),
    );
    if (co2) {
      updates.SWITCHBOT_CO2_DEVICE_ID = co2.deviceId;
      console.log(`✓ CO2センサーを検出: ${co2.deviceName} (${co2.deviceId})`);
    }

    const irAc = infraredRemoteList.find((r) => /air/i.test(r.remoteType));
    if (irAc) {
      updates.SWITCHBOT_AC_DEVICE_ID = irAc.deviceId;
      console.log(`✓ SwitchBot 赤外線エアコンを検出: ${irAc.deviceName} (${irAc.deviceId})`);
    }
  }

  const tapoEmail = process.env.TAPO_EMAIL?.trim();
  const tapoPassword = process.env.TAPO_PASSWORD;
  if (tapoEmail && tapoPassword && !process.env.TAPO_DEVICE_IP?.trim()) {
    const devices = await listTapoCloudDevices(tapoEmail, tapoPassword);
    const l900 = devices.find((d) => /L900|L920|L930/i.test(d.deviceModel)) ?? devices[0];
    if (l900) {
      const ip = lookupIpFromArpCache(l900.deviceMac);
      if (ip) {
        updates.TAPO_DEVICE_IP = ip;
        console.log(`✓ LAN キャッシュから Tapo (${l900.deviceModel}) の IP を検出: ${ip}`);
      } else {
        console.log(
          `ℹ Tapo (${l900.alias || l900.deviceModel}, MAC: ${l900.deviceMac}) がクラウドで見つかりました。IP は Tapo アプリの「デバイス情報」で確認してください。`,
        );
      }
    }
  }

  const remoToken = process.env.NATURE_REMO_TOKEN?.trim();
  if (remoToken) {
    const remo = new NatureRemoClient(remoToken);
    const appliances = await remo.listAppliances();
    const ac = appliances.find((a) => a.type === "AC");
    if (ac) {
      updates.NATURE_REMO_AC_APPLIANCE_ID = ac.id;
      console.log(`✓ Nature Remo エアコンを検出: ${ac.nickname} (${ac.id})`);
    }
  }

  const applied = updateEnvFileValues(envPath, updates);
  if (applied.length > 0) {
    console.log(`\n.env に自動記入しました: ${applied.join(", ")}`);
  } else {
    console.log("\n新規に自動記入する空欄項目はありませんでした。");
  }
}

async function runCheck(): Promise<void> {
  const envPath = resolve(process.cwd(), ".env");
  console.log("=== 設定ファイル確認 ===");
  if (!existsSync(envPath)) {
    console.log("⚠ .env がまだ作成されていません。");
    console.log("  まずは `cp .env.example .env` を実行し、分かる範囲の認証情報を記入してください。\n");
  } else {
    console.log(`✓ .env を読み込みました (${envPath})\n`);
  }

  // 1. SwitchBot
  console.log("=== 1. SwitchBot ===");
  const sbToken = process.env.SWITCHBOT_TOKEN?.trim();
  const sbSecret = process.env.SWITCHBOT_SECRET?.trim();
  if (!sbToken || !sbSecret) {
    console.log("  [未設定] SWITCHBOT_TOKEN / SWITCHBOT_SECRET が未入力のためスキップしました。\n");
  } else {
    try {
      const sb = new SwitchBotClient({ token: sbToken, secret: sbSecret });
      const { deviceList, infraredRemoteList } = await sb.listDevices();
      console.log(`  ✓ 接続成功: 物理デバイス ${deviceList.length} 件 / 赤外線リモコン ${infraredRemoteList.length} 件`);
      for (const dev of deviceList) {
        console.log(`    - [${dev.deviceType}] ${dev.deviceName} (deviceId: ${dev.deviceId})`);
      }
      if (infraredRemoteList.length > 0) {
        console.log("  [赤外線リモコン登録機器]");
        for (const ir of infraredRemoteList) {
          const acNote = ir.remoteType.toLowerCase().includes("air")
            ? " ★SwitchBot経由でエアコン操作可能!"
            : "";
          console.log(`    - [${ir.remoteType}] ${ir.deviceName} (deviceId: ${ir.deviceId})${acNote}`);
        }
      }
      console.log("");
    } catch (error) {
      console.error(`  ✗ エラー: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }

  // 2. TP-Link Tapo
  console.log("=== 2. TP-Link Tapo (L900-5) ===");
  const tapoEmail = process.env.TAPO_EMAIL?.trim();
  const tapoPassword = process.env.TAPO_PASSWORD;
  const tapoIp = process.env.TAPO_DEVICE_IP?.trim();
  if (!tapoEmail || !tapoPassword) {
    console.log("  [未設定] TAPO_EMAIL / TAPO_PASSWORD が未入力のためスキップしました。\n");
  } else {
    try {
      const devices = await listTapoCloudDevices(tapoEmail, tapoPassword);
      console.log(`  ✓ TP-Link Cloud 接続成功: 登録デバイス ${devices.length} 件`);
      for (const dev of devices) {
        console.log(
          `    - [${dev.deviceModel}] ${dev.alias || dev.deviceName} (MAC: ${dev.deviceMac}, FW: ${dev.fwVer})`,
        );
      }
    } catch (error) {
      console.error(
        `  ✗ TP-Link Cloud 一覧取得エラー: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!tapoIp) {
      console.log(
        "  [案内] TAPO_DEVICE_IP が未設定です。Tapo アプリ → L900-5 → 右上歯車 →「デバイス情報」の IP アドレスを設定するとローカル疎通確認ができます。\n",
      );
    } else {
      try {
        const local = await TapoLocalClient.connect(tapoIp, tapoEmail, tapoPassword);
        const info = await local.getDeviceInfo();
        console.log(
          `  ✓ ローカル接続成功 (${tapoIp}, protocol=${info.protocol ?? "auto"}): ${info.nickname} [${info.model}] 電源=${info.device_on ? "ON" : "OFF"} 明るさ=${info.brightness ?? "-"}% (Hue=${info.hue ?? "-"}, Sat=${info.saturation ?? "-"})\n`,
        );
      } catch (error) {
        console.error(
          `  ✗ ローカル KLAP 接続エラー: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    }
  }

  // 3. Nature Remo
  console.log("=== 3. Nature Remo (エアコン) ===");
  const remoToken = process.env.NATURE_REMO_TOKEN?.trim();
  if (!remoToken) {
    console.log(
      "  [未設定] NATURE_REMO_TOKEN が未入力のためスキップしました（リモコン機種が判明してから設定すればOKです）。\n",
    );
  } else {
    try {
      const remo = new NatureRemoClient(remoToken);
      const [devices, appliances] = await Promise.all([
        remo.listDevices(),
        remo.listAppliances(),
      ]);
      console.log(`  ✓ 接続成功: Remo 本体 ${devices.length} 台 / 登録家電 ${appliances.length} 件`);
      for (const d of devices) {
        const onlineLabel =
          d.online === false
            ? ` ⚠オフライン(最終通信: ${d.newest_events?.te?.created_at?.slice(0, 10) ?? "不明"})`
            : " (オンライン)";
        const temp = d.newest_events?.te ? ` / 最終室温: ${d.newest_events.te.val}℃` : "";
        console.log(`    - 本体: ${d.name} [${d.firmware_version}]${onlineLabel}${temp}`);
      }
      for (const a of appliances) {
        const acState = a.settings
          ? ` 現在設定: mode=${a.settings.mode}, temp=${a.settings.temp}℃, button="${a.settings.button}"`
          : "";
        console.log(`    - 家電 [${a.type}] ${a.nickname} (applianceId: ${a.id})${acState}`);
      }
      console.log("");
    } catch (error) {
      console.error(`  ✗ エラー: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
}

async function handleSwitchBot(args: string[]): Promise<void> {
  const [action, target, value1, value2, value3] = args;
  const client = getSwitchBotClient();

  switch (action) {
    case "list": {
      const { deviceList, infraredRemoteList } = await client.listDevices();
      console.log("物理デバイス:");
      console.table(
        deviceList.map((d) => ({
          deviceName: d.deviceName,
          deviceType: d.deviceType,
          deviceId: d.deviceId,
        })),
      );
      if (infraredRemoteList.length > 0) {
        console.log("赤外線リモコン登録機器:");
        console.table(
          infraredRemoteList.map((r) => ({
            deviceName: r.deviceName,
            remoteType: r.remoteType,
            deviceId: r.deviceId,
          })),
        );
      }
      return;
    }
    case "status": {
      const id = resolveSwitchBotDeviceId(target);
      const status = await client.getDeviceStatus(id);
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    case "on": {
      const id = resolveSwitchBotDeviceId(target);
      await client.turnOn(id);
      console.log(`✓ SwitchBot (${id}) を ON にしました。`);
      return;
    }
    case "off": {
      const id = resolveSwitchBotDeviceId(target);
      await client.turnOff(id);
      console.log(`✓ SwitchBot (${id}) を OFF にしました。`);
      return;
    }
    case "brightness": {
      const id = resolveSwitchBotDeviceId(target);
      const level = Number(value1);
      await client.setBrightness(id, level);
      console.log(`✓ SwitchBot (${id}) の明るさを ${Math.round(level)}% に設定しました。`);
      return;
    }
    case "temp": {
      const id = resolveSwitchBotDeviceId(target);
      const kelvin = Number(value1);
      await client.setColorTemperature(id, kelvin);
      console.log(`✓ SwitchBot (${id}) の色温度を ${Math.round(kelvin)}K に設定しました。`);
      return;
    }
    case "color": {
      const id = resolveSwitchBotDeviceId(target);
      if (!value1) {
        throw new Error("色（例: #FF8800 または 255:136:0）を指定してください。");
      }
      await client.setColor(id, value1);
      console.log(`✓ SwitchBot (${id}) のカラーを ${value1} に設定しました。`);
      return;
    }
    case "ac": {
      const id = resolveSwitchBotDeviceId(target);
      const mode = value1 as SwitchBotAcMode;
      if (!["auto", "cool", "dry", "fan", "heat"].includes(mode)) {
        throw new Error("モードは auto / cool / dry / fan / heat のいずれかを指定してください。");
      }
      const temp = Number(value2);
      if (!Number.isFinite(temp)) {
        throw new Error("温度（例: 25）を指定してください。");
      }
      const power = value3 === "off" ? "off" : "on";
      await client.setInfraredAirConditioner(id, { temperature: temp, mode, power });
      console.log(
        `✓ SwitchBot 赤外線エアコン (${id}) に mode=${mode}, temp=${Math.round(temp)}℃, power=${power} を送信しました。`,
      );
      return;
    }
    default:
      throw new Error(`未対応の switchbot サブコマンドです: ${action ?? "(未指定)"}`);
  }
}

async function handleTapo(args: string[]): Promise<void> {
  const [action, arg1, arg2, arg3] = args;

  if (action === "list") {
    const { email, password } = getTapoCredentials();
    const devices = await listTapoCloudDevices(email, password);
    console.table(
      devices.map((d) => ({
        name: d.alias || d.deviceName,
        model: d.deviceModel,
        mac: d.deviceMac,
        fw: d.fwVer,
      })),
    );
    return;
  }

  switch (action) {
    case "info": {
      const { email, password, ip } = getTapoCredentials(arg1);
      const client = await TapoLocalClient.connect(ip, email, password);
      const info = await client.getDeviceInfo();
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    case "on": {
      const { email, password, ip } = getTapoCredentials(arg1);
      const client = await TapoLocalClient.connect(ip, email, password);
      await client.turnOn();
      console.log(`✓ Tapo (${ip}) を ON にしました。`);
      return;
    }
    case "off": {
      const { email, password, ip } = getTapoCredentials(arg1);
      const client = await TapoLocalClient.connect(ip, email, password);
      await client.turnOff();
      console.log(`✓ Tapo (${ip}) を OFF にしました。`);
      return;
    }
    case "brightness": {
      const level = Number(arg1);
      const { email, password, ip } = getTapoCredentials(arg2);
      const client = await TapoLocalClient.connect(ip, email, password);
      await client.setBrightness(level);
      console.log(`✓ Tapo (${ip}) の明るさを ${Math.round(level)}% に設定しました。`);
      return;
    }
    case "color": {
      if (!arg1) {
        throw new Error('HEX カラー（例: "#FF8800"）を指定してください。');
      }
      const hasBrightness = arg2 !== undefined && /^\d{1,3}$/.test(arg2);
      const brightness = hasBrightness ? Number(arg2) : undefined;
      const ipOverride = hasBrightness ? arg3 : arg2;
      const { email, password, ip } = getTapoCredentials(ipOverride);
      const client = await TapoLocalClient.connect(ip, email, password);
      const applied = await client.setColorHex(arg1, brightness);
      console.log(
        `✓ Tapo (${ip}) のカラーを ${arg1} (Hue=${applied.hue}, Sat=${applied.saturation}%, Brightness=${applied.value}%) に設定しました。`,
      );
      return;
    }
    default:
      throw new Error(`未対応の tapo サブコマンドです: ${action ?? "(未指定)"}`);
  }
}

async function handleRemo(args: string[]): Promise<void> {
  const [action, arg1, arg2, arg3] = args;
  const client = getNatureRemoClient();

  switch (action) {
    case "list": {
      const [devices, appliances] = await Promise.all([
        client.listDevices(),
        client.listAppliances(),
      ]);
      console.log("Remo 本体:");
      console.table(
        devices.map((d) => ({
          name: d.name,
          id: d.id,
          fw: d.firmware_version,
          roomTemp: d.newest_events?.te?.val ?? "-",
        })),
      );
      console.log("登録家電:");
      for (const a of appliances) {
        console.log(`- [${a.type}] ${a.nickname} (applianceId: ${a.id})`);
        if (a.settings) {
          console.log(
            `    現在設定: mode=${a.settings.mode}, temp=${a.settings.temp}, vol=${a.settings.vol}, button="${a.settings.button}"`,
          );
        }
        if (a.aircon?.range?.modes) {
          const modes = Object.entries(a.aircon.range.modes)
            .map(([m, r]) => `${m}(${r.temp[0] ?? "?"}〜${r.temp[r.temp.length - 1] ?? "?"}℃)`)
            .join(", ");
          console.log(`    対応モード: ${modes}`);
        }
      }
      return;
    }
    case "ac": {
      const mode = arg1;
      const temp = arg2;
      if (!mode || !temp) {
        throw new Error("モード (cool/warm/dry/blow/auto) と温度（例: 25）を指定してください。");
      }
      const applianceId = await resolveNatureRemoAcId(client, arg3);
      const updated = await client.updateAirconSettings(applianceId, {
        operation_mode: mode,
        temperature: temp,
        button: "",
      });
      console.log(
        `✓ Nature Remo エアコン (${applianceId}) を mode=${updated.mode}, temp=${updated.temp}℃ に設定しました。`,
      );
      return;
    }
    case "ac-off": {
      const applianceId = await resolveNatureRemoAcId(client, arg1);
      await client.turnOffAircon(applianceId);
      console.log(`✓ Nature Remo エアコン (${applianceId}) を OFF にしました。`);
      return;
    }
    default:
      throw new Error(`未対応の remo サブコマンドです: ${action ?? "(未指定)"}`);
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);

  if (!command || command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  switch (command) {
    case "check":
      await runCheck();
      return;
    case "autofill":
      await runAutofill();
      return;
    case "preset": {
      const presetId = rest[0] || "work";
      const summary = await smartHome.applyLightPreset(presetId);
      console.log(`✓ プリセット "${presetId}" を適用しました:`, JSON.stringify(summary));
      return;
    }
    case "switchbot":
      await handleSwitchBot(rest);
      return;
    case "tapo":
      await handleTapo(rest);
      return;
    case "remo":
      await handleRemo(rest);
      return;
    default:
      printHelp();
      throw new Error(`不明なコマンドです: ${command}`);
  }
}

main().catch((error) => {
  console.error(`\nエラー: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
