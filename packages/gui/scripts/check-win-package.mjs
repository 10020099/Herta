/** Keep both independent packaged-resource gates on every Windows build. */
import { join } from "node:path";
import { checkWindowsRoomPackage } from "./check-win-room-package.mjs";
import { checkWindowsTtsPackage } from "./check-win-tts-package.mjs";

export default async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;
  const resources = join(context.appOutDir, "resources");
  checkWindowsTtsPackage(resources);
  await checkWindowsRoomPackage(resources);
}
