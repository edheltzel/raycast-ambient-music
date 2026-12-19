import { LaunchProps, LaunchType, environment, showHUD, updateCommandMetadata } from "@raycast/api";
import { currentStyle, readState, refreshMenuBar, silentBecause, summary, toggle } from "./lib";

export default async function Command(props: LaunchProps<{ launchContext: { refresh?: boolean } }>) {
  if (props.launchContext?.refresh || environment.launchType === LaunchType.Background) {
    await updateCommandMetadata({ subtitle: summary(readState()) });
    return;
  }
  const before = readState();
  const again = Date.now() - before.changed < 1200;
  let state = before;
  if (!again) {
    try {
      state = toggle();
    } catch (e) {
      await showHUD(e instanceof Error ? e.message : String(e));
      return;
    }
  }
  await updateCommandMetadata({ subtitle: summary(state) });
  if (!again) await refreshMenuBar();
  const why = silentBecause(state);
  await showHUD(
    state.playing ? "♪ Playing " + currentStyle(state).label + (why ? ", but " + why : "") : "Music stopped",
  );
}
