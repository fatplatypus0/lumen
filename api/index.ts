// Vercel entry point: the whole Lumen API runs as one function (see vercel.json).
import app from '../server/app.ts';
import { seedDemoDeckIfEmpty } from '../server/seedDemo.ts';

// First cold start against an empty database: seed the demo deck (no-op afterwards,
// and never blocks or breaks the request path if it fails).
void seedDemoDeckIfEmpty();

export default app;
