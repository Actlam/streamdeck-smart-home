import streamDeck from "@elgato/streamdeck";
import { AirconDialAction } from "./actions/aircon-dial.ts";
import { AirconKeyAction } from "./actions/aircon-key.ts";
import { Co2MonitorAction } from "./actions/co2-monitor.ts";
import { LightDialAction } from "./actions/light-dial.ts";
import { LightPresetAction } from "./actions/light-preset.ts";
import { PresetDialAction } from "./actions/preset-dial.ts";
import { RoomMacroAction } from "./actions/room-macro.ts";
import { initializeGlobalSettingsAndUi } from "./global-ui.ts";

streamDeck.logger.setLevel("info");

process.on("unhandledRejection", (reason) => {
  streamDeck.logger.warn(
    `Ignored unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
  );
});

streamDeck.actions.registerAction(new LightPresetAction());
streamDeck.actions.registerAction(new PresetDialAction());
streamDeck.actions.registerAction(new LightDialAction());
streamDeck.actions.registerAction(new AirconDialAction());
streamDeck.actions.registerAction(new AirconKeyAction());
streamDeck.actions.registerAction(new Co2MonitorAction());
streamDeck.actions.registerAction(new RoomMacroAction());

await streamDeck.connect();
await initializeGlobalSettingsAndUi();
