import { register } from 'tsx/esm/api';

process.env.NODE_ENV = 'production';
register();

import('./server.ts').catch((err) => {
  console.error('Failed to start Sober Trade server:', err);
  process.exit(1);
});
