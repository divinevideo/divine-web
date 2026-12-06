// ABOUTME: Stub for fastly:secret-store virtual module used in vitest.
// ABOUTME: Tests that need secrets must call vi.mock('fastly:secret-store', ...) themselves.

export class SecretStore {
  constructor(_name) {}
  async get(_key) { return null; }
}
