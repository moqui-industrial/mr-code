import {
  defineSourceControlDriver,
  withOwnServices,
} from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { definition } from "../shared/definition.ts";

import * as SmithyApi from "./SmithyApi.ts";
import * as SmithyCredentials from "./SmithyCredentials.ts";
import * as SmithyPullRequestProvider from "./SmithyPullRequestProvider.ts";
import * as SmithySourceControlProvider from "./SmithySourceControlProvider.ts";

const services = SmithyApi.layer.pipe(Layer.provideMerge(SmithyCredentials.layer));

// Issues are Mantle's (`/rest/s1/mantle/...`), outside the git-scoped key, so none are read here.
const makeInstance = Effect.all({
  sourceControl: SmithySourceControlProvider.make,
  discovery: SmithySourceControlProvider.makeDiscovery,
  pullRequests: SmithyPullRequestProvider.make,
});

export const driver = defineSourceControlDriver({
  kind: definition.kind,
  definition,
  make: withOwnServices(makeInstance, services),
});
