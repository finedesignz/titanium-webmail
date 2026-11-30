// Records every outbound connection the Node process makes (MP-05-18 smoke test).
//
// Preloaded with NODE_OPTIONS="--require /smoke/egress-log.cjs" and writes one
// line per distinct target to the file named by EGRESS_LOG:
//
//   connect <host>:<port>     a socket the process opened (fetch, http, https and tls all end here)
//   lookup <host>             a DNS lookup of a name (IP literals, e.g. a listen on 0.0.0.0, are not names and are skipped)
//
// scripts/titanium/smoke.sh reads the file after the run and fails when a
// target is not one of its stub servers. Nothing here changes behaviour: every
// hook calls the original and swallows its own errors. Plain CommonJS, no
// dependencies. Never part of a running deployment: the image does not set
// NODE_OPTIONS, only the smoke test does.
'use strict';

const process = require('node:process');
const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns');

const file = process.env.EGRESS_LOG;
if (file) {
  const seen = new Set();

  const note = (line) => {
    if (seen.has(line)) return;
    seen.add(line);
    try {
      fs.appendFileSync(file, `${line}\n`);
    } catch {
      // The log must never take the server down.
    }
  };

  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function connect(...args) {
    try {
      // Node's own callers pass an already normalized [options, cb] array.
      const options = Array.isArray(args[0]) ? args[0][0] : net._normalizeArgs(args)[0];
      if (options && typeof options.path === 'string') {
        // A unix socket or pipe: local by definition, kept out of the host list.
        note(`ipc ${options.path}`);
      } else if (options) {
        note(`connect ${options.host || 'localhost'}:${options.port}`);
      }
    } catch {
      // ignore
    }
    return origConnect.apply(this, args);
  };

  const origLookup = dns.lookup;
  dns.lookup = function lookup(hostname, ...rest) {
    try {
      if (typeof hostname === 'string' && hostname && !net.isIP(hostname)) note(`lookup ${hostname}`);
    } catch {
      // ignore
    }
    return origLookup.call(this, hostname, ...rest);
  };

  if (dns.promises && typeof dns.promises.lookup === 'function') {
    const origPromiseLookup = dns.promises.lookup;
    dns.promises.lookup = function lookup(hostname, ...rest) {
      try {
        if (typeof hostname === 'string' && hostname && !net.isIP(hostname)) note(`lookup ${hostname}`);
      } catch {
        // ignore
      }
      return origPromiseLookup.call(this, hostname, ...rest);
    };
  }
}
