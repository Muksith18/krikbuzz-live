import type { Bus } from './bus';
import type { Config } from './config';
import type { Db } from './db';
import type { Hub } from './realtime/hub';
import type { Simulator } from './sim/simulator';
import type { TokenService } from './auth/tokens';
import type { AiGateway } from './ai/gateway';

/** Everything a route handler needs, created once in buildApp(). */
export interface AppContext {
  config: Config;
  db: Db;
  bus: Bus;
  hub: Hub;
  tokens: TokenService;
  sims: Map<string, Simulator>;
  ai: AiGateway;
  startedAt: number;
}
