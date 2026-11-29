import pkg from "../package.json" with { type: "json" };
import v2 from "./host/plugin.js";

export const id =
  typeof pkg.name === "string" && pkg.name.trim() ? pkg.name.trim() : "opencode-mem";

export default {
  ...v2,
  id,
};
