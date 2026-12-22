import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The generated API client is a workspace package shipped as TypeScript source.
  transpilePackages: ["@fss/api-client"],
};

export default nextConfig;
