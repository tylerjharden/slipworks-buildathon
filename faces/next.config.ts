import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  transpilePackages: ["@slipworks/contracts"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "x-content-type-options", value: "nosniff" },
          { key: "referrer-policy", value: "no-referrer" },
          { key: "x-frame-options", value: "DENY" },
        ],
      },
    ]
  },
}

export default nextConfig
