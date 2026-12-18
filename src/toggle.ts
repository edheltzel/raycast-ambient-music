import { showHUD } from "@raycast/api";
import { currentStyle, refreshMenuBar, toggle } from "./lib";

export default async function Command() {
  const state = toggle();
  await refreshMenuBar();
  await showHUD(state.playing ? "Playing " + currentStyle(state).label : "Ambient music stopped");
}
