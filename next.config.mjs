/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  experimental: { cpus: 2 },
  redirects: async () => [
    {
      source: "/downloads/invexiqs-wms-android-preview.apk",
      destination: "https://invexiqs.com/install#android",
      permanent: false,
    },
  ],
  headers: async () => [
    {
      source: "/((?!shopify$).*)",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-DNS-Prefetch-Control", value: "on" },
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains; preload",
        },
        {
          key: "Permissions-Policy",
          value:
            "camera=(self), microphone=(), geolocation=(self), interest-cohort=()",
        },
        {
          key: "Content-Security-Policy",
          value: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-eval' 'unsafe-inline' https://js.stripe.com",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' https://fonts.gstatic.com",
            "img-src 'self' data: blob: https:",
            "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.stripe.com https://hooks.zapier.com https://*.sentry.io https://api.web3forms.com",
            "frame-src https://js.stripe.com https://hooks.stripe.com https://*.myshopify.com https://admin.shopify.com",
            "frame-ancestors 'self' https://*.myshopify.com https://admin.shopify.com",
            "worker-src 'self' blob:",
          ].join("; "),
        },
      ],
    },
    {
      source: "/shopify",
      headers: [
        {
          key: "Content-Security-Policy",
          value:
            "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.shopify.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://cdn.shopify.com https://admin.shopify.com; frame-ancestors https://*.myshopify.com https://admin.shopify.com",
        },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Cache-Control", value: "no-store" },
      ],
    },
  ],
};
export default nextConfig;
