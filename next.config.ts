import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Development only. Lets you open the app at both localhost and 127.0.0.1,
  // which hold separate sessions, to try a lender and a borrower side by side.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;
