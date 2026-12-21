import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Backend DB driver stack must not be webpack-bundled: bundling ws breaks
  // its optional native bufferutil ("mask is not a function" at runtime).
  serverExternalPackages: ["ws", "@neondatabase/serverless", "https-proxy-agent"],
};

export default nextConfig;
