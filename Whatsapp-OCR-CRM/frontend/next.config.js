/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  images: {
    remotePatterns: [
      {
        protocol: "http",
        hostname: "localhost",
      },
      {
        protocol: "https",
        hostname: "*.amazonaws.com",
      },
    ],
  },
  async rewrites() {
    // Apache proxies /api and /webhooks directly to the backend in production.
    if (process.env.NODE_ENV === "production") {
      return [];
    }
return [
      {
        source: "/api/:path*",
        destination: "http://127.0.0.1:4000/api/:path*",
      },
      {
        source: "/webhooks/:path*",
        destination: "http://127.0.0.1:4000/api/webhooks/:path*",
      },
    ];
  },
};

module.exports = nextConfig;
