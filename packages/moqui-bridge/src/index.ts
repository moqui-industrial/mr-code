export * from "./selfhost.ts";
export * from "./forge.ts";
export * from "./cluster.ts";
export * from "./runDistill.ts";

import { MoquiClusterClient } from "./cluster.ts";
import { MoquiForgeClient } from "./forge.ts";
import { loadSelfHostConfig, type SelfHostConfig } from "./selfhost.ts";

export interface MoquiBridge {
  config: SelfHostConfig;
  forge: MoquiForgeClient;
  cluster: MoquiClusterClient;
}

export async function createMoquiBridge(
  configOrPath?: SelfHostConfig | string,
): Promise<MoquiBridge> {
  const config =
    typeof configOrPath === "object" && configOrPath !== null
      ? configOrPath
      : await loadSelfHostConfig(configOrPath);
  return {
    config,
    forge: new MoquiForgeClient(config.egressUrl),
    cluster: new MoquiClusterClient(config.controlPlaneUrl),
  };
}
