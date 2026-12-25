import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { browserApiUrl } from './runtimeEnv';

describe('browserApiUrl', () => {
  it('calls the API on the host that served the page', () => {
    assert.equal(
      browserApiUrl('https://plan.example:8443/api', 'https://flightdeck.example'),
      'https://flightdeck.example/api',
    );
    assert.equal(
      browserApiUrl('https://flightdeck.example/api', 'https://plan.example:8443'),
      'https://plan.example:8443/api',
    );
  });

  it('keeps a bare API origin, which local Develop serves on its own port', () => {
    assert.equal(
      browserApiUrl('http://localhost:3000', 'http://localhost:3001'),
      'http://localhost:3000',
    );
  });

  it('keeps the configured URL when the page is already on that host', () => {
    assert.equal(
      browserApiUrl('https://flightdeck.example/api', 'https://flightdeck.example'),
      'https://flightdeck.example/api',
    );
  });
});
