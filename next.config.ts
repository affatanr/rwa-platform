import type { NextConfig } from "next";
const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  experimental: { cpus: 2, useTypeScriptCli: false },
};
export default config;
