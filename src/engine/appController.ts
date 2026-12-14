import type { HootController } from '../contracts/hootContract';
import { MockHootAdapter } from '../contracts/mockAdapter';
import { LiveHootAdapter } from './liveAdapter';

export interface AppControllerFactories {
  createLive?: () => HootController;
  createMock?: () => HootController;
}

export function isMockSearch(search: string): boolean {
  return new URLSearchParams(search).get('mock') === '1';
}

export function createAppController(
  search: string,
  factories: AppControllerFactories = {},
): HootController {
  if (isMockSearch(search)) {
    return factories.createMock ? factories.createMock() : new MockHootAdapter();
  }
  return factories.createLive ? factories.createLive() : new LiveHootAdapter();
}

export class ControllerLifecycleGuard {
  private readonly disposed = new WeakSet<HootController>();

  isDisposed(controller: HootController): boolean {
    return this.disposed.has(controller);
  }

  ensureActive(
    current: HootController,
    recreate: () => HootController,
  ): { controller: HootController; recreated: boolean } {
    if (!this.disposed.has(current)) {
      return { controller: current, recreated: false };
    }
    return { controller: recreate(), recreated: true };
  }

  dispose(controller: HootController): void {
    if (this.disposed.has(controller)) return;
    this.disposed.add(controller);
    controller.dispose();
  }
}
