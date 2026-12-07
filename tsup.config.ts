import { defineConfig } from "tsup";

export default defineConfig({
  entry: { "bin/cli": "src/bin/cli.ts" },
  outDir: "dist",
  format: ["esm"],
  target: "node20",
  platform: "node",
  splitting: false,
  sourcemap: true,
  clean: true,
  dts: false,
  // sharp and playwright-core ship native binaries; never bundle them.
  external: ["sharp", "playwright-core"],
  banner: {
    js: "#!/usr/bin/env node",
  },
});
