import { createApiApp } from '../server/apiApp.ts';

// Vercel Serverless Function entrypoint for all /api/* routes.
// Reuses the exact Express app & anti-ban caching layer used in local/standalone mode.
const app = createApiApp();

export default app;
