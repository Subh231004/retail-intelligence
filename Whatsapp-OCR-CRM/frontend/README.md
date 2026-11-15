# Retail OS — Frontend

Next.js 14 (App Router) dashboard for the Retail OS multi-tenant CRM.

## Scripts

```bash
npm install
npm run dev     # http://localhost:3000
npm run build   # production build
npm start       # serve the build on port 3000
```

## Structure

```
app/
  (auth)/         login, signup, verify-email, forgot/reset password
  (dashboard)/    crm, enquiries, inbox, inventory, quotations, saved-quotations,
                  galleries, automation, whatsapp-logs, settings, billing
  (super-admin)/  tenant provisioning, plans, quotas, platform analytics
  kiosk/          public tenant kiosk view
components/       UI system (shadcn-style) and feature components
lib/              api client, auth, socket, subscription, branding, formatting
```

## API access

In development, `next.config.js` rewrites `/api/*` and `/webhooks/*` to the Express
backend on `http://127.0.0.1:4000`, so the browser only talks to the frontend origin.
In production those paths are proxied by Nginx/Apache instead.

Socket.IO connects to `NEXT_PUBLIC_SOCKET_URL` (defaults to `http://localhost:4000`).

See the [project README](../README.md) for setup, environment variables and deployment.
