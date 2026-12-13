import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { cookieOptions } from '../src/auth/tokens.js';

test('uses the exact configured MongoDB database name', () => {
  const original = {
    MONGODB_URI: process.env.MONGODB_URI,
    MONGODB_DB_NAME: process.env.MONGODB_DB_NAME,
    JWT_SECRET: process.env.JWT_SECRET,
  };

  try {
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/chatterbox';
    process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-config';
    delete process.env.MONGODB_DB_NAME;
    assert.equal(loadConfig().mongoDbName, 'Chatterbox');

    process.env.MONGODB_DB_NAME = 'AConfiguredDatabase';
    assert.equal(loadConfig().mongoDbName, 'AConfiguredDatabase');
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('production cookies support a separately hosted frontend', () => {
  const options = cookieOptions({ isProduction: true });
  assert.equal(options.sameSite, 'none');
  assert.equal(options.secure, true);
  assert.equal(options.httpOnly, true);
});
