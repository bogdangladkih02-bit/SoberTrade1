import dns from 'node:dns';
import net from 'node:net';
import { register } from 'tsx/esm/api';

dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

process.env.NODE_ENV = 'production';
register();

import('./server.ts').catch((err) => {
  console.error('Failed to start Sober Trade server:', err);
  process.exit(1);
});
