// Entrypoint: node main.ts speaks agent-fun/bars-replay/v1 on stdin/stdout via the vendored kit shim.
import { runBars } from './vendor/makefun-bars.ts';
import { createStrategy, DEFAULTS } from './strategy.ts';

// All tunable settings live in DEFAULTS in strategy.ts; change them there, not here.
await runBars(createStrategy(DEFAULTS));
