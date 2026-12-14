import { describe, expect, it, vi } from 'vitest';
import type { HootController, HootSnapshot } from '../../contracts/hootContract';
import {
  ControllerLifecycleGuard,
  createAppController,
  isMockSearch,
} from '../appController';

function createStubController(isMock: boolean): {
  controller: HootController;
  disposeSpy: ReturnType<typeof vi.fn>;
} {
  const disposeSpy = vi.fn();
  const snapshot = { isMock } as HootSnapshot;
  const controller: HootController = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    actions: {} as HootController['actions'],
    dispose: disposeSpy,
  };
  return { controller, disposeSpy };
}

describe('appController', () => {
  it('selects mock mode only when ?mock=1 is present', () => {
    expect(isMockSearch('?mock=1')).toBe(true);
    expect(isMockSearch('?foo=bar&mock=1')).toBe(true);
    expect(isMockSearch('')).toBe(false);
    expect(isMockSearch('?mock=0')).toBe(false);
    expect(isMockSearch('?mock=true')).toBe(false);
  });

  it('creates MockHootAdapter for ?mock=1 and LiveHootAdapter otherwise', () => {
    const live = createStubController(false);
    const mock = createStubController(true);
    const createLive = vi.fn(() => live.controller);
    const createMock = vi.fn(() => mock.controller);

    const mockResult = createAppController('?mock=1', { createLive, createMock });
    expect(mockResult).toBe(mock.controller);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createLive).not.toHaveBeenCalled();

    const liveResult = createAppController('', { createLive, createMock });
    expect(liveResult).toBe(live.controller);
    expect(createLive).toHaveBeenCalledTimes(1);
  });

  it('handles React StrictMode double-mount/unmount without leaving a disposed adapter', () => {
    const guard = new ControllerLifecycleGuard();
    const first = createStubController(false);
    const second = createStubController(false);
    const recreate = vi.fn(() => second.controller);

    const mount1 = guard.ensureActive(first.controller, recreate);
    expect(mount1.recreated).toBe(false);
    expect(mount1.controller).toBe(first.controller);
    expect(recreate).not.toHaveBeenCalled();

    guard.dispose(mount1.controller);
    expect(first.disposeSpy).toHaveBeenCalledTimes(1);
    expect(guard.isDisposed(first.controller)).toBe(true);

    const mount2 = guard.ensureActive(first.controller, recreate);
    expect(mount2.recreated).toBe(true);
    expect(mount2.controller).toBe(second.controller);
    expect(recreate).toHaveBeenCalledTimes(1);
    expect(guard.isDisposed(second.controller)).toBe(false);

    guard.dispose(mount2.controller);
    guard.dispose(mount2.controller);
    expect(second.disposeSpy).toHaveBeenCalledTimes(1);
    expect(guard.isDisposed(second.controller)).toBe(true);
  });
});
